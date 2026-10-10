import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { Queue } from 'bullmq';
import { BlogSubscriberStatus } from '@prisma/client';

import { BlogNewsletterService } from '../blog-newsletter.service';
import { makeCommonMocks, makeConfig } from './helpers';

describe('BlogNewsletterService', () => {
  let service: BlogNewsletterService;
  let mocks: ReturnType<typeof makeCommonMocks>;

  beforeEach(() => {
    mocks = makeCommonMocks();
    service = new BlogNewsletterService(
      mocks.prisma as any,
      mocks.notifications,
      makeConfig(),
      mockDeep<Queue>(),
    );
  });

  describe('subscribe', () => {
    it('creates a pending subscriber and sends a confirmation link (double opt-in)', async () => {
      mocks.prisma.blogSubscriber.findUnique.mockResolvedValue(null);

      const res = await service.subscribe('  Reader@Example.com ');

      const upsert = mocks.prisma.blogSubscriber.upsert.mock.calls[0][0];
      expect(upsert.where).toEqual({ email: 'reader@example.com' });
      expect(upsert.create.status).toBe(BlogSubscriberStatus.PENDING);
      const email = mocks.notifications.enqueueEmail.mock.calls[0][0];
      expect(email.type).toBe('BLOG_NEWSLETTER_CONFIRM');
      expect(email.payload.confirmUrl).toBe(
        `https://infaq.ng/blog/newsletter/confirm?token=${upsert.create.token}`,
      );
      expect(res.message).toMatch(/confirmation/);
    });

    it('gives the same answer for an already-active address and sends nothing', async () => {
      mocks.prisma.blogSubscriber.findUnique.mockResolvedValue({
        status: BlogSubscriberStatus.ACTIVE,
      } as any);

      const res = await service.subscribe('reader@example.com');

      expect(mocks.notifications.enqueueEmail).not.toHaveBeenCalled();
      expect(mocks.prisma.blogSubscriber.upsert).not.toHaveBeenCalled();
      expect(res.message).toMatch(/confirmation/);
    });

    it('rotates the token when an unsubscribed address re-subscribes', async () => {
      mocks.prisma.blogSubscriber.findUnique.mockResolvedValue({
        status: BlogSubscriberStatus.UNSUBSCRIBED,
        token: 'old-token',
        userId: null,
      } as any);

      await service.subscribe('reader@example.com');

      expect(mocks.prisma.blogSubscriber.upsert.mock.calls[0][0].update.token).not.toBe(
        'old-token',
      );
    });
  });

  it('confirm activates pending subscribers; unknown tokens fail quietly', async () => {
    mocks.prisma.blogSubscriber.findUnique.mockResolvedValueOnce({
      id: 's1',
      status: BlogSubscriberStatus.PENDING,
    } as any);
    expect(await service.confirm('t')).toEqual({ confirmed: true });
    expect(mocks.prisma.blogSubscriber.update.mock.calls[0][0].data.status).toBe(
      BlogSubscriberStatus.ACTIVE,
    );

    mocks.prisma.blogSubscriber.findUnique.mockResolvedValueOnce(null);
    expect(await service.confirm('nope')).toEqual({ confirmed: false });
  });

  describe('dispatchDuePosts', () => {
    const post = { id: 'p1', slug: 'hello', title: 'Hello', excerpt: 'Ex', coverImageUrl: null };

    it('claims each due post once and emails active subscribers with unsubscribe links', async () => {
      mocks.prisma.blogPost.findMany.mockResolvedValue([post] as any);
      mocks.prisma.blogPost.updateMany.mockResolvedValue({ count: 1 });
      mocks.prisma.blogSubscriber.findMany.mockResolvedValueOnce([
        { id: 's1', email: 'a@x.com', token: 'tok-a' },
      ] as any);

      expect(await service.dispatchDuePosts()).toBe(1);

      expect(mocks.prisma.blogPost.updateMany.mock.calls[0][0].where).toEqual({
        id: 'p1',
        newsletterSentAt: null,
      });
      const [job] = mocks.notifications.enqueueEmailBatch.mock.calls[0][0];
      expect(job).toMatchObject({
        type: 'BLOG_NEW_POST',
        to: 'a@x.com',
        payload: {
          postUrl: 'https://infaq.ng/blog/hello',
          unsubscribeUrl: 'https://infaq.ng/blog/newsletter/unsubscribe?token=tok-a',
        },
      });
    });

    it('skips posts another worker already claimed', async () => {
      mocks.prisma.blogPost.findMany.mockResolvedValue([post] as any);
      mocks.prisma.blogPost.updateMany.mockResolvedValue({ count: 0 });

      expect(await service.dispatchDuePosts()).toBe(0);
      expect(mocks.notifications.enqueueEmailBatch).not.toHaveBeenCalled();
    });

    it('only considers recent, opted-in, unsent posts', async () => {
      mocks.prisma.blogPost.findMany.mockResolvedValue([]);
      const now = new Date('2026-10-09T12:00:00Z');

      await service.dispatchDuePosts(now);

      const where = mocks.prisma.blogPost.findMany.mock.calls[0][0]!.where as any;
      expect(where).toMatchObject({ sendNewsletter: true, newsletterSentAt: null });
      expect(where.publishedAt.gte).toEqual(new Date('2026-10-02T12:00:00Z'));
    });
  });
});
