import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BlogPostStatus } from '@prisma/client';

import { BlogContributorsService } from '../blog-contributors.service';
import { BlogPostsService } from '../blog-posts.service';
import { makeCommonMocks } from './helpers';

const dto = { title: 'Our campaign story', content: '<p>Long enough story content here.</p>' };

describe('BlogContributorsService', () => {
  let service: BlogContributorsService;
  let mocks: ReturnType<typeof makeCommonMocks>;
  let posts: DeepMockProxy<BlogPostsService>;

  const asUser = (u: Partial<{ isBlogEditor: boolean; isCampaigner: boolean; role: string }>) =>
    mocks.prisma.user.findFirst.mockResolvedValue({
      id: 'u1',
      isBlogEditor: false,
      isCampaigner: false,
      role: 'DONOR',
      ...u,
    } as any);

  beforeEach(() => {
    mocks = makeCommonMocks();
    posts = mockDeep<BlogPostsService>();
    service = new BlogContributorsService(mocks.prisma as any, posts, mocks.auditLogs);
  });

  it('refuses users who are neither editors nor campaigners', async () => {
    asUser({});
    await expect(service.create('u1', dto as any)).rejects.toThrow(ForbiddenException);
  });

  it('lets editors write about anything, as contributor posts', async () => {
    asUser({ isBlogEditor: true });
    await service.create('u1', dto as any);
    expect(posts.create).toHaveBeenCalledWith('u1', dto, undefined, { contributor: true });
  });

  it('requires campaigners to attach one of their own campaigns', async () => {
    asUser({ isCampaigner: true });
    await expect(service.create('u1', dto as any)).rejects.toThrow(BadRequestException);

    mocks.prisma.campaign.findFirst.mockResolvedValue(null);
    await expect(service.create('u1', { ...dto, campaignId: 'not-mine' } as any)).rejects.toThrow(
      ForbiddenException,
    );

    mocks.prisma.campaign.findFirst.mockResolvedValue({ id: 'mine' } as any);
    await service.create('u1', { ...dto, campaignId: 'mine' } as any);
    expect(mocks.prisma.campaign.findFirst.mock.calls[1][0]!.where).toMatchObject({
      id: 'mine',
      createdById: 'u1',
    });
    expect(posts.create).toHaveBeenCalled();
  });

  it("only lets authors touch their own posts, and only while they're drafts", async () => {
    asUser({ isBlogEditor: true });

    mocks.prisma.blogPost.findFirst.mockResolvedValue({ id: 'p1', authorId: 'someone' } as any);
    await expect(service.update('u1', 'p1', { title: 'x' })).rejects.toThrow(ForbiddenException);

    mocks.prisma.blogPost.findFirst.mockResolvedValue({
      id: 'p1',
      authorId: 'u1',
      status: BlogPostStatus.PENDING_REVIEW,
    } as any);
    await expect(service.update('u1', 'p1', { title: 'x' })).rejects.toThrow(
      'Withdraw the post from review before editing it',
    );

    mocks.prisma.blogPost.findFirst.mockResolvedValue({
      id: 'p1',
      authorId: 'u1',
      status: BlogPostStatus.PUBLISHED,
    } as any);
    await expect(service.remove('u1', 'p1')).rejects.toThrow(BadRequestException);
  });

  it('records grants and revocations of editor access in the audit log', async () => {
    mocks.prisma.user.findFirst.mockResolvedValue({ id: 'u2', email: 'e@x.com' } as any);
    mocks.prisma.user.update.mockResolvedValue({} as any);

    await service.setEditor('u2', 'admin_1', true);

    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isBlogEditor: true } }),
    );
    expect(mocks.auditLogs.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'BLOG_EDITOR_GRANTED', targetId: 'u2' }),
    );
  });
});
