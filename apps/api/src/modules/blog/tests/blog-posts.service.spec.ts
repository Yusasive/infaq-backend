import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BlogPostStatus, CampaignStatus } from '@prisma/client';

import { BlogPostsService } from '../blog-posts.service';
import { BlogViewsService } from '../blog-views.service';
import { BlogNewsletterService } from '../blog-newsletter.service';
import { signPreviewToken } from '../blog.util';
import { CLOUD_PREFIX, makeCommonMocks, makeConfig } from './helpers';

const ADMIN_ID = 'admin_1';
const PREVIEW_SECRET = 'blog-preview:test-jwt-secret';

describe('BlogPostsService', () => {
  let service: BlogPostsService;
  let mocks: ReturnType<typeof makeCommonMocks>;
  let views: DeepMockProxy<BlogViewsService>;
  let newsletter: DeepMockProxy<BlogNewsletterService>;

  beforeEach(() => {
    mocks = makeCommonMocks();
    views = mockDeep<BlogViewsService>();
    views.recordView.mockResolvedValue(true);
    newsletter = mockDeep<BlogNewsletterService>();
    service = new BlogPostsService(
      mocks.prisma as any,
      mocks.auditLogs,
      makeConfig(),
      mocks.cache,
      views,
      newsletter,
      mocks.notifications,
    );
  });

  describe('create', () => {
    const dto = {
      title: 'Ramadan <b>Impact</b> Report',
      content: '<p>Hello</p><script>alert(1)</script><p>world, this is the body.</p>',
      tags: ['Ramadan', 'ramadan', 'Impact Report'],
    };

    beforeEach(() => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue(null);
      mocks.prisma.blogPost.create.mockResolvedValue({ id: 'post_1' } as any);
    });

    it('sanitizes input, derives slug/excerpt/reading time, dedupes tags, seeds revision 1', async () => {
      await service.create(ADMIN_ID, dto as any);

      const data = mocks.prisma.blogPost.create.mock.calls[0][0].data as any;
      expect(data.title).toBe('Ramadan Impact Report');
      expect(data.slug).toBe('ramadan-impact-report');
      expect(data.content).not.toContain('<script>');
      expect(data.excerpt).toBe('Helloworld, this is the body.');
      expect(data.readingTimeMinutes).toBe(1);
      expect(data.tags.connectOrCreate.map((t: any) => t.where.slug)).toEqual([
        'ramadan',
        'impact-report',
      ]);
      expect(data.revisions.create).toMatchObject({ version: 1, editedById: ADMIN_ID });
    });

    it('treats slugs that other posts redirect from as taken', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce({ id: 'other' } as any)
        .mockResolvedValueOnce(null);

      await service.create(ADMIN_ID, dto as any);

      const firstCheck = mocks.prisma.blogPost.findFirst.mock.calls[0][0]!.where as any;
      expect(firstCheck.OR).toEqual([
        { slug: 'ramadan-impact-report' },
        { previousSlugs: { has: 'ramadan-impact-report' } },
      ]);
      expect((mocks.prisma.blogPost.create.mock.calls[0][0].data as any).slug).toBe(
        'ramadan-impact-report-2',
      );
    });

    it('rejects an explicit slug that is already in use', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue({ id: 'other' } as any);
      await expect(service.create(ADMIN_ID, { ...dto, slug: 'taken' } as any)).rejects.toThrow(
        ConflictException,
      );
    });

    it('forces contributor posts to be unfeatured', async () => {
      await service.create('editor_1', { ...dto, isFeatured: true } as any, undefined, {
        contributor: true,
      });
      expect((mocks.prisma.blogPost.create.mock.calls[0][0].data as any).isFeatured).toBe(false);
    });

    it('rejects images not hosted on our Cloudinary account', async () => {
      await expect(
        service.create(ADMIN_ID, {
          ...dto,
          content: '<p>Hi there friends</p><img src="https://tracker.example/pixel.gif">',
        } as any),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.create(ADMIN_ID, { ...dto, coverImageUrl: 'https://evil.example/a.jpg' } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('accepts images from our Cloudinary account', async () => {
      await service.create(ADMIN_ID, {
        ...dto,
        coverImageUrl: `${CLOUD_PREFIX}image/upload/blog/images/a.jpg`,
        content: `<p>Hello there</p><img src="${CLOUD_PREFIX}image/upload/blog/images/b.jpg">`,
      } as any);
      expect(mocks.prisma.blogPost.create).toHaveBeenCalled();
    });
  });

  describe('update', () => {
    const published = {
      id: 'post_1',
      slug: 'old-slug',
      previousSlugs: ['older-slug'],
      status: BlogPostStatus.PUBLISHED,
      title: 'Title',
      excerpt: 'Body text here',
      content: '<p>Body text here</p>',
    };

    beforeEach(() => {
      mocks.prisma.blogPost.update.mockResolvedValue({ ...published, title: 'New' } as any);
      mocks.prisma.blogPostRevision.findFirst.mockResolvedValue({ version: 3 } as any);
      mocks.prisma.blogPostRevision.create.mockResolvedValue({} as any);
    });

    it('keeps a renamed published post reachable at its old slug', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce(published as any) // findActive
        .mockResolvedValueOnce(null); // slug availability

      await service.update('post_1', ADMIN_ID, { slug: 'new-slug' });

      const data = mocks.prisma.blogPost.update.mock.calls[0][0].data as any;
      expect(data.slug).toBe('new-slug');
      expect(data.previousSlugs).toEqual(['older-slug', 'old-slug']);
      expect(mocks.cache.invalidate).toHaveBeenCalled();
    });

    it('drops a slug from previousSlugs when renaming back to it', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce(published as any)
        .mockResolvedValueOnce(null);

      await service.update('post_1', ADMIN_ID, { slug: 'older-slug' });

      const data = mocks.prisma.blogPost.update.mock.calls[0][0].data as any;
      expect(data.previousSlugs).toEqual(['old-slug']);
    });

    it('does not keep redirects for renamed drafts', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce({
          ...published,
          status: BlogPostStatus.DRAFT,
          previousSlugs: [],
        } as any)
        .mockResolvedValueOnce(null);

      await service.update('post_1', ADMIN_ID, { slug: 'new-slug' });

      expect((mocks.prisma.blogPost.update.mock.calls[0][0].data as any).previousSlugs).toEqual([]);
    });

    it('records a revision when title/excerpt/content change, not for metadata edits', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue(published as any);

      await service.update('post_1', ADMIN_ID, { isFeatured: true });
      expect(mocks.prisma.blogPostRevision.create).not.toHaveBeenCalled();

      await service.update('post_1', ADMIN_ID, { title: 'New' });
      expect(mocks.prisma.blogPostRevision.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ postId: 'post_1', version: 4, editedById: ADMIN_ID }),
      });
    });

    it('prunes revisions beyond the newest 50', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue(published as any);
      mocks.prisma.blogPostRevision.findFirst.mockResolvedValue({ version: 60 } as any);

      await service.update('post_1', ADMIN_ID, { title: 'New' });

      expect(mocks.prisma.blogPostRevision.deleteMany).toHaveBeenCalledWith({
        where: { postId: 'post_1', version: { lte: 11 } },
      });
    });

    it('ignores isFeatured / sendNewsletter from contributors', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue(published as any);

      await service.update(
        'post_1',
        'editor_1',
        { isFeatured: true, sendNewsletter: false },
        undefined,
        { contributor: true },
      );

      const data = mocks.prisma.blogPost.update.mock.calls[0][0].data as any;
      expect(data.isFeatured).toBeUndefined();
      expect(data.sendNewsletter).toBeUndefined();
    });
  });

  describe('publish', () => {
    beforeEach(() => {
      mocks.prisma.blogPost.update.mockResolvedValue({} as any);
    });

    it('publishes now, invalidates the cache and triggers the newsletter', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue({
        id: 'post_1',
        title: 'T',
        authorId: ADMIN_ID,
        status: BlogPostStatus.DRAFT,
      } as any);

      await service.publish('post_1', ADMIN_ID, {});

      const data = mocks.prisma.blogPost.update.mock.calls[0][0].data as any;
      expect(data.status).toBe(BlogPostStatus.PUBLISHED);
      expect(data.publishedAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(mocks.cache.invalidate).toHaveBeenCalled();
      expect(newsletter.triggerDispatch).toHaveBeenCalled();
    });

    it('does not trigger the newsletter for a scheduled post', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue({
        id: 'post_1',
        title: 'T',
        authorId: ADMIN_ID,
        status: BlogPostStatus.DRAFT,
      } as any);

      await service.publish('post_1', ADMIN_ID, {
        publishedAt: new Date(Date.now() + 86_400_000).toISOString(),
      });

      expect(newsletter.triggerDispatch).not.toHaveBeenCalled();
    });

    it('records the reviewer and notifies the contributor when approving a submission', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue({
        id: 'post_1',
        slug: 's',
        title: 'Guest story',
        authorId: 'campaigner_1',
        status: BlogPostStatus.PENDING_REVIEW,
      } as any);

      await service.publish('post_1', ADMIN_ID, {});

      expect(mocks.prisma.blogPost.update.mock.calls[0][0].data).toMatchObject({
        reviewedById: ADMIN_ID,
        reviewNote: null,
      });
      expect(mocks.notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'campaigner_1', type: 'BLOG_POST_REVIEWED' }),
      );
    });

    it('refuses to re-publish an already published post without a new date', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue({
        id: 'post_1',
        status: BlogPostStatus.PUBLISHED,
      } as any);
      await expect(service.publish('post_1', ADMIN_ID, {})).rejects.toThrow(BadRequestException);
    });
  });

  describe('review workflow', () => {
    it('only sends PENDING_REVIEW posts back, with the note, to the author', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue({
        id: 'post_1',
        title: 'T',
        authorId: 'editor_1',
        status: BlogPostStatus.PENDING_REVIEW,
      } as any);
      mocks.prisma.blogPost.update.mockResolvedValue({} as any);

      await service.requestChanges('post_1', ADMIN_ID, 'Please add <b>sources</b>');

      expect(mocks.prisma.blogPost.update.mock.calls[0][0].data).toMatchObject({
        status: BlogPostStatus.DRAFT,
        reviewNote: 'Please add sources',
      });
      expect(mocks.notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'editor_1' }),
      );

      mocks.prisma.blogPost.findFirst.mockResolvedValue({
        id: 'post_1',
        status: BlogPostStatus.DRAFT,
      } as any);
      await expect(service.requestChanges('post_1', ADMIN_ID, 'again')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('getPublishedBySlug', () => {
    const basePost = {
      id: 'post_1',
      slug: 'hello',
      previousSlugs: ['old-hello'],
      previewTokenVersion: 2,
      reviewNote: 'internal',
      seriesId: null,
      series: null,
      publishedAt: new Date('2026-10-01'),
      _count: { comments: 2 },
    };

    it('only queries posts that are published and whose publish date has passed', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue(null);

      await expect(service.getPublishedBySlug('hello')).rejects.toThrow(NotFoundException);

      const where = mocks.prisma.blogPost.findFirst.mock.calls[0][0]!.where as any;
      expect(where.status).toBe(BlogPostStatus.PUBLISHED);
      expect(where.publishedAt.lte).toBeInstanceOf(Date);
      expect(where.deletedAt).toBeNull();
    });

    it('resolves an old slug and reports it so the client can redirect', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...basePost, campaign: null } as any)
        .mockResolvedValue(null);

      const post = await service.getPublishedBySlug('old-hello');

      expect(mocks.prisma.blogPost.findFirst.mock.calls[1][0]!.where).toMatchObject({
        previousSlugs: { has: 'old-hello' },
      });
      expect(post.slug).toBe('hello');
      expect(post.redirectFrom).toBe('old-hello');
    });

    it('never leaks internal workflow fields', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce({ ...basePost, campaign: null } as any)
        .mockResolvedValue(null);

      const post = (await service.getPublishedBySlug('hello')) as Record<string, unknown>;

      for (const field of ['previousSlugs', 'previewTokenVersion', 'reviewNote']) {
        expect(post).not.toHaveProperty(field);
      }
      expect(post.redirectFrom).toBeNull();
    });

    it('records a view (outside the cache) when client info is supplied', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce({ ...basePost, campaign: null } as any)
        .mockResolvedValue(null);
      const client = { ipAddress: '1.2.3.4', userAgent: 'Mozilla/5.0' };

      await service.getPublishedBySlug('hello', client);

      expect(views.recordView).toHaveBeenCalledWith('post_1', client);
    });

    it('hides the campaign CTA unless live, and tags a live one with the referral source', async () => {
      mocks.prisma.blogPost.findFirst
        .mockResolvedValueOnce({
          ...basePost,
          campaign: { id: 'c1', status: CampaignStatus.PAUSED, deletedAt: null },
        } as any)
        .mockResolvedValue(null);
      expect((await service.getPublishedBySlug('hello')).campaign).toBeNull();

      mocks.prisma.blogPost.findFirst
        .mockReset()
        .mockResolvedValueOnce({
          ...basePost,
          campaign: {
            id: 'c1',
            slug: 'ab3k9',
            title: 'Food packs',
            tagline: 't',
            coverImages: [],
            status: CampaignStatus.LIVE,
            deletedAt: null,
          },
        } as any)
        .mockResolvedValue(null);

      expect((await service.getPublishedBySlug('hello')).campaign).toEqual({
        id: 'c1',
        slug: 'ab3k9',
        title: 'Food packs',
        tagline: 't',
        coverImages: [],
        referralSource: 'blog-post_1',
      });
    });
  });

  describe('search', () => {
    it('ranks via full-text search and paginates the filtered, ranked matches', async () => {
      mocks.prisma.$queryRaw.mockResolvedValue([{ id: 'b' }, { id: 'a' }, { id: 'c' }] as any);
      mocks.prisma.blogPost.findMany.mockResolvedValue([
        { id: 'a' },
        { id: 'b' },
        { id: 'c' },
      ] as any);

      const result = await service.listPublished({ search: 'zakat', page: 1, limit: 2 });

      expect(result.data.map((p) => p.id)).toEqual(['b', 'a']);
      expect(result.meta.total).toBe(3);
      expect(mocks.prisma.$queryRaw).toHaveBeenCalled();
    });
  });

  describe('preview links', () => {
    it('falls back to JWT_SECRET when BLOG_PREVIEW_SECRET is blank', async () => {
      const blankSecret = new BlogPostsService(
        mocks.prisma as any,
        mocks.auditLogs,
        makeConfig({ BLOG_PREVIEW_SECRET: '' }),
        mocks.cache,
        views,
        newsletter,
        mocks.notifications,
      );
      const exp = Math.floor(Date.now() / 1000) + 60;
      mocks.prisma.blogPost.findFirst.mockResolvedValue({
        id: 'post_1',
        previewTokenVersion: 0,
      } as any);

      // A token signed with the empty-key secret must NOT be accepted.
      await expect(
        blankSecret.getPreview(signPreviewToken('post_1', 0, exp, 'blog-preview:')),
      ).rejects.toThrow(NotFoundException);
      await expect(
        blankSecret.getPreview(signPreviewToken('post_1', 0, exp, PREVIEW_SECRET)),
      ).resolves.toMatchObject({ id: 'post_1' });
    });

    const draft = { id: 'post_1', title: 'Draft', previewTokenVersion: 2, status: 'DRAFT' };

    it('issues a link that resolves the draft until it expires', async () => {
      mocks.prisma.blogPost.findFirst.mockResolvedValue(draft as any);

      const { token, url } = await service.createPreviewLink('post_1', ADMIN_ID, 24);
      expect(url).toBe(`https://infaq.ng/blog/preview/${token}`);

      const preview = await service.getPreview(token);
      expect(preview).toMatchObject({ id: 'post_1', isPreview: true });
    });

    it('rejects tokens issued before the links were revoked', async () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const stale = signPreviewToken('post_1', 1, exp, PREVIEW_SECRET);
      mocks.prisma.blogPost.findFirst.mockResolvedValue(draft as any);

      await expect(service.getPreview(stale)).rejects.toThrow(NotFoundException);
    });

    it('rejects expired and tampered tokens', async () => {
      const expired = signPreviewToken(
        'post_1',
        2,
        Math.floor(Date.now() / 1000) - 1,
        PREVIEW_SECRET,
      );
      await expect(service.getPreview(expired)).rejects.toThrow(NotFoundException);

      const valid = signPreviewToken(
        'post_1',
        2,
        Math.floor(Date.now() / 1000) + 60,
        PREVIEW_SECRET,
      );
      await expect(service.getPreview(valid.replace('post_1', 'post_2'))).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  it('soft-deletes a post and frees its slug and redirect slugs', async () => {
    mocks.prisma.blogPost.findFirst.mockResolvedValue({
      id: 'post_1',
      slug: 'hello',
      title: 'Hello',
      status: BlogPostStatus.DRAFT,
    } as any);
    mocks.prisma.blogPost.update.mockResolvedValue({} as any);

    await service.remove('post_1', ADMIN_ID);

    const data = mocks.prisma.blogPost.update.mock.calls[0][0].data as any;
    expect(data.deletedAt).toBeInstanceOf(Date);
    expect(data.slug).toBe('hello--deleted-post_1');
    expect(data.previousSlugs).toEqual([]);
  });
});
