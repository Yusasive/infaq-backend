import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { randomBytes } from 'crypto';
import { BlogPostStatus, BlogSubscriberStatus, Prisma } from '@prisma/client';
import { EmailJob, EmailJobType } from '@infaq/types';

import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { NotificationsService } from '../notifications/notifications.service';
import { QUEUE_NAMES } from '../queue/queue.constants';
import { AdminSubscriberQueryDto } from './dto/blog-engagement.dto';

export const NEWSLETTER_DISPATCH_JOB = 'newsletter-dispatch';
const SEND_BATCH_SIZE = 500;
// Never email posts that went live long ago (e.g. a backlog the flag was flipped on for).
const MAX_POST_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const GENERIC_SUBSCRIBE_MESSAGE =
  'If this address is not already subscribed, a confirmation email is on its way.';

@Injectable()
export class BlogNewsletterService {
  private readonly logger = new Logger(BlogNewsletterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    @InjectQueue(QUEUE_NAMES.BLOG) private readonly blogQueue: Queue,
  ) {}

  private get appUrl(): string {
    return this.config.get<string>('APP_URL', 'https://infaq.ng');
  }

  // ── Public: double opt-in subscription ────────────────────────────────────

  // The response is identical whether or not the address is already on the list, so the
  // endpoint can't be used to discover who subscribes.
  async subscribe(rawEmail: string, userId?: string) {
    const email = rawEmail.trim().toLowerCase();
    const existing = await this.prisma.blogSubscriber.findUnique({ where: { email } });

    if (existing?.status === BlogSubscriberStatus.ACTIVE) {
      return { message: GENERIC_SUBSCRIBE_MESSAGE };
    }

    const token = existing?.status === BlogSubscriberStatus.PENDING ? existing.token : newToken();
    const linkUserId = userId && !existing?.userId ? await this.linkableUserId(userId) : undefined;

    await this.prisma.blogSubscriber.upsert({
      where: { email },
      create: { email, token, status: BlogSubscriberStatus.PENDING, userId: linkUserId },
      update: {
        token,
        status: BlogSubscriberStatus.PENDING,
        unsubscribedAt: null,
        ...(linkUserId && { userId: linkUserId }),
      },
    });

    await this.notifications.enqueueEmail({
      type: EmailJobType.BLOG_NEWSLETTER_CONFIRM,
      to: email,
      payload: { confirmUrl: `${this.appUrl}/blog/newsletter/confirm?token=${token}` },
    });

    return { message: GENERIC_SUBSCRIBE_MESSAGE };
  }

  async confirm(token: string) {
    const subscriber = await this.prisma.blogSubscriber.findUnique({ where: { token } });
    if (!subscriber || subscriber.status === BlogSubscriberStatus.UNSUBSCRIBED) {
      return { confirmed: false };
    }
    if (subscriber.status === BlogSubscriberStatus.PENDING) {
      await this.prisma.blogSubscriber.update({
        where: { id: subscriber.id },
        data: { status: BlogSubscriberStatus.ACTIVE, confirmedAt: new Date() },
      });
    }
    return { confirmed: true };
  }

  async unsubscribe(token: string) {
    const subscriber = await this.prisma.blogSubscriber.findUnique({ where: { token } });
    if (subscriber && subscriber.status !== BlogSubscriberStatus.UNSUBSCRIBED) {
      await this.prisma.blogSubscriber.update({
        where: { id: subscriber.id },
        data: { status: BlogSubscriberStatus.UNSUBSCRIBED, unsubscribedAt: new Date() },
      });
    }
    // Always succeed — an unsubscribe link should never show an error page.
    return { unsubscribed: true };
  }

  // ── Admin ─────────────────────────────────────────────────────────────────

  async adminList(query: AdminSubscriberQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const { skip, take } = paginate(page, limit);
    const where: Prisma.BlogSubscriberWhereInput = query.status ? { status: query.status } : {};

    const [subscribers, total] = await this.prisma.$transaction([
      this.prisma.blogSubscriber.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          email: true,
          status: true,
          userId: true,
          confirmedAt: true,
          unsubscribedAt: true,
          createdAt: true,
        },
      }),
      this.prisma.blogSubscriber.count({ where }),
    ]);

    return buildPaginatedResponse(subscribers, total, page, limit);
  }

  async countsByStatus() {
    const grouped = await this.prisma.blogSubscriber.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const counts = { PENDING: 0, ACTIVE: 0, UNSUBSCRIBED: 0 } as Record<
      BlogSubscriberStatus,
      number
    >;
    for (const row of grouped) counts[row.status] = row._count._all;
    return counts;
  }

  // ── Dispatch ──────────────────────────────────────────────────────────────

  // Kick the dispatcher now (e.g. right after an immediate publish) instead of waiting for
  // the next scheduled sweep. Failure is harmless — the sweep picks the post up anyway.
  async triggerDispatch(): Promise<void> {
    try {
      await this.blogQueue.add(NEWSLETTER_DISPATCH_JOB, {}, { removeOnComplete: true });
    } catch (err) {
      this.logger.warn(`Could not enqueue newsletter dispatch: ${(err as Error).message}`);
    }
  }

  // Emails every live post that hasn't been sent yet. Each post is claimed with a conditional
  // update before any email is queued, so concurrent sweeps can never double-send.
  async dispatchDuePosts(now = new Date()): Promise<number> {
    const due = await this.prisma.blogPost.findMany({
      where: {
        status: BlogPostStatus.PUBLISHED,
        publishedAt: { lte: now, gte: new Date(now.getTime() - MAX_POST_AGE_MS) },
        deletedAt: null,
        sendNewsletter: true,
        newsletterSentAt: null,
      },
      select: { id: true, slug: true, title: true, excerpt: true, coverImageUrl: true },
    });

    let sent = 0;
    for (const post of due) {
      const claimed = await this.prisma.blogPost.updateMany({
        where: { id: post.id, newsletterSentAt: null },
        data: { newsletterSentAt: now },
      });
      if (claimed.count !== 1) continue;

      const recipients = await this.sendPostToSubscribers(post);
      this.logger.log(`Newsletter queued: postId=${post.id} recipients=${recipients}`);
      sent++;
    }
    return sent;
  }

  private async sendPostToSubscribers(post: {
    slug: string;
    title: string;
    excerpt: string;
    coverImageUrl: string | null;
  }): Promise<number> {
    const postUrl = `${this.appUrl}/blog/${post.slug}`;
    let cursor: string | undefined;
    let total = 0;

    for (;;) {
      const batch = await this.prisma.blogSubscriber.findMany({
        where: { status: BlogSubscriberStatus.ACTIVE },
        orderBy: { id: 'asc' },
        take: SEND_BATCH_SIZE,
        ...(cursor && { skip: 1, cursor: { id: cursor } }),
        select: { id: true, email: true, token: true },
      });
      if (batch.length === 0) break;

      const jobs: EmailJob[] = batch.map((s) => ({
        type: EmailJobType.BLOG_NEW_POST,
        to: s.email,
        payload: {
          postTitle: post.title,
          postExcerpt: post.excerpt,
          postUrl,
          unsubscribeUrl: `${this.appUrl}/blog/newsletter/unsubscribe?token=${s.token}`,
        },
      }));
      await this.notifications.enqueueEmailBatch(jobs);

      total += batch.length;
      cursor = batch[batch.length - 1].id;
      if (batch.length < SEND_BATCH_SIZE) break;
    }
    return total;
  }

  private async linkableUserId(userId: string): Promise<string | undefined> {
    const taken = await this.prisma.blogSubscriber.findUnique({
      where: { userId },
      select: { id: true },
    });
    return taken ? undefined : userId;
  }
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}
