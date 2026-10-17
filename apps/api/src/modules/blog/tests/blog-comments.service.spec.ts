import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BlogCommentStatus } from '@prisma/client';
import { UserRole } from '@infaq/types';

import { BlogCommentsService } from '../blog-comments.service';
import { RedisService } from '../../../common/services/redis.service';
import { makeCommonMocks, makeConfig } from './helpers';

const donor = { sub: 'user_1', role: UserRole.DONOR } as any;
const admin = { sub: 'admin_1', role: UserRole.ADMIN } as any;
const openPost = { id: 'post_1', slug: 'hello', title: 'Hello', allowComments: true };
const OLD_ACCOUNT = { createdAt: new Date(Date.now() - 365 * 86_400_000) };
const NEW_ACCOUNT = { createdAt: new Date() };

describe('BlogCommentsService', () => {
  let service: BlogCommentsService;
  let mocks: ReturnType<typeof makeCommonMocks>;
  let redis: DeepMockProxy<RedisService>;
  let redisSet: ReturnType<typeof mockDeep<{ set: (...a: unknown[]) => Promise<string | null> }>>;

  beforeEach(() => {
    mocks = makeCommonMocks();
    redis = mockDeep<RedisService>();
    redisSet = mockDeep<{ set: (...a: unknown[]) => Promise<string | null> }>();
    redisSet.set.mockResolvedValue('OK');
    redis.getClient.mockReturnValue(redisSet as any);

    mocks.prisma.blogPost.findFirst.mockResolvedValue(openPost as any);
    mocks.prisma.blogComment.create.mockImplementation(
      (args: any) => ({ id: 'cm_1', ...args.data }) as any,
    );
    mocks.prisma.blogComment.count.mockResolvedValue(0);
    mocks.prisma.user.findUnique.mockResolvedValue(OLD_ACCOUNT as any);
    mocks.prisma.user.findMany.mockResolvedValue([{ email: 'admin@infaq.ng' }] as any);

    service = new BlogCommentsService(
      mocks.prisma as any,
      mocks.auditLogs,
      redis,
      mocks.notifications,
      mocks.cache,
      makeConfig({ BLOG_COMMENT_BLOCKLIST: 'scamcoin' }),
    );
  });

  const createdData = () => mocks.prisma.blogComment.create.mock.calls[0][0].data as any;

  it('holds a first-time reader comment and strips markup', async () => {
    await service.create(donor, 'hello', { body: 'Great <img src=x onerror=alert(1)>post' });

    expect(createdData()).toMatchObject({
      status: BlogCommentStatus.PENDING,
      body: 'Great post',
      flaggedReason: null,
    });
  });

  it('auto-approves comments from admins', async () => {
    await service.create(admin, 'hello', { body: 'Thanks everyone' });
    expect(createdData()).toMatchObject({
      status: BlogCommentStatus.APPROVED,
      moderatedById: 'admin_1',
    });
  });

  describe('spam protection', () => {
    it('silently drops honeypot submissions', async () => {
      const result = await service.create(donor, 'hello', {
        body: 'Buy now',
        website: 'http://spam.example',
      });

      expect(result.status).toBe(BlogCommentStatus.PENDING);
      expect(mocks.prisma.blogComment.create).not.toHaveBeenCalled();
      expect(mocks.prisma.blogPost.findFirst).not.toHaveBeenCalled();
    });

    it('refuses links from new accounts', async () => {
      mocks.prisma.user.findUnique.mockResolvedValue(NEW_ACCOUNT as any);
      await expect(
        service.create(donor, 'hello', { body: 'see https://example.com for more' }),
      ).rejects.toThrow(BadRequestException);
    });

    it('holds and flags links from established accounts', async () => {
      await service.create(donor, 'hello', { body: 'see example.com for more' });
      expect(createdData()).toMatchObject({
        status: BlogCommentStatus.PENDING,
        flaggedReason: 'Contains a link',
      });
    });

    it('flags blocklisted terms, including ones added via config', async () => {
      await service.create(donor, 'hello', { body: 'Join scamcoin today' });
      expect(createdData().flaggedReason).toBe('Blocked term: "scamcoin"');
    });

    it('does not match blocklisted terms inside other words', async () => {
      await service.create(donor, 'hello', { body: 'Very xxxlarge thanks' });
      expect(createdData().flaggedReason).toBeNull();
    });

    it('auto-approves trusted commenters, unless they have a rejection', async () => {
      mocks.prisma.blogComment.count.mockResolvedValueOnce(3).mockResolvedValueOnce(0);
      await service.create(donor, 'hello', { body: 'MashaAllah' });
      expect(createdData().status).toBe(BlogCommentStatus.APPROVED);
      expect(mocks.cache.invalidate).toHaveBeenCalled();

      mocks.prisma.blogComment.create.mockClear();
      mocks.prisma.blogComment.count.mockResolvedValueOnce(5).mockResolvedValueOnce(1);
      await service.create(donor, 'hello', { body: 'MashaAllah' });
      expect(createdData().status).toBe(BlogCommentStatus.PENDING);
    });
  });

  describe('moderation alerts', () => {
    it('emails admins when a comment is held, at most once per hour', async () => {
      await service.create(donor, 'hello', { body: 'Hello there' });

      expect(redisSet.set).toHaveBeenCalledWith(
        'blog:comment-moderation-alert',
        '1',
        'EX',
        3600,
        'NX',
      );
      expect(mocks.notifications.enqueueEmailBatch).toHaveBeenCalledWith([
        expect.objectContaining({
          type: 'BLOG_COMMENTS_AWAITING_MODERATION',
          to: 'admin@infaq.ng',
        }),
      ]);

      mocks.notifications.enqueueEmailBatch.mockClear();
      redisSet.set.mockResolvedValue(null);
      await service.create(donor, 'hello', { body: 'Hello again' });
      expect(mocks.notifications.enqueueEmailBatch).not.toHaveBeenCalled();
    });
  });

  it('rejects comments when they are closed on the post', async () => {
    mocks.prisma.blogPost.findFirst.mockResolvedValue({ ...openPost, allowComments: false } as any);
    await expect(service.create(donor, 'hello', { body: 'Hi there' })).rejects.toThrow(
      BadRequestException,
    );
  });

  it('only allows replies to approved top-level comments on the same post', async () => {
    mocks.prisma.blogComment.findUnique.mockResolvedValueOnce({
      postId: 'post_1',
      parentId: 'cm_root',
      status: BlogCommentStatus.APPROVED,
    } as any);
    await expect(
      service.create(donor, 'hello', { body: 'Nested', parentId: 'cm_reply' }),
    ).rejects.toThrow('Replies can only be made to top-level comments');

    mocks.prisma.blogComment.findUnique.mockResolvedValueOnce({
      postId: 'other_post',
      parentId: null,
      status: BlogCommentStatus.APPROVED,
    } as any);
    await expect(
      service.create(donor, 'hello', { body: 'Wrong post', parentId: 'cm_x' }),
    ).rejects.toThrow('Parent comment not found');
  });

  it('notifies the author and the parent commenter when a reply is approved', async () => {
    mocks.prisma.blogComment.findUnique.mockResolvedValue({
      id: 'cm_2',
      authorId: 'user_2',
      postId: 'post_1',
      status: BlogCommentStatus.PENDING,
      post: { slug: 'hello', title: 'Hello' },
      parent: { authorId: 'user_1' },
    } as any);
    mocks.prisma.blogComment.update.mockResolvedValue({} as any);

    await service.moderate('cm_2', 'admin_1', { status: BlogCommentStatus.APPROVED });

    const notified = mocks.notifications.createNotification.mock.calls.map((c) => [
      c[0].userId,
      c[0].type,
    ]);
    expect(notified).toEqual([
      ['user_2', 'BLOG_COMMENT_APPROVED'],
      ['user_1', 'BLOG_COMMENT_REPLY'],
    ]);
  });

  it("forbids deleting someone else's comment unless admin", async () => {
    mocks.prisma.blogComment.findUnique.mockResolvedValue({
      id: 'cm_1',
      authorId: 'someone_else',
      postId: 'post_1',
      status: BlogCommentStatus.APPROVED,
      post: { title: 'Hello' },
    } as any);

    await expect(service.remove('cm_1', donor)).rejects.toThrow(ForbiddenException);
    await expect(service.remove('cm_1', admin)).resolves.toEqual({ id: 'cm_1', deleted: true });
  });

  it('refuses to moderate a comment back to PENDING', async () => {
    await expect(
      service.moderate('cm_1', 'admin_1', { status: BlogCommentStatus.PENDING }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('BlogCommentsService config', () => {
  it('treats blank or invalid numeric settings as unset', async () => {
    const mocks = makeCommonMocks();
    const redis = mockDeep<RedisService>();
    const service = new BlogCommentsService(
      mocks.prisma as any,
      mocks.auditLogs,
      redis,
      mocks.notifications,
      mocks.cache,
      makeConfig({ BLOG_NEW_ACCOUNT_LINK_DAYS: '', BLOG_TRUSTED_COMMENTER_THRESHOLD: 'abc' }),
    );
    expect((service as any).newAccountLinkDays).toBe(7);
    expect((service as any).trustedThreshold).toBe(3);
  });
});
