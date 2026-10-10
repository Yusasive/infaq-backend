import { Injectable } from '@nestjs/common';
import { BlogCommentStatus, DonationStatus } from '@prisma/client';

import { PrismaService } from '../../common/services/prisma.service';
import { blogReferralSource } from './blog.selects';
import { BlogNewsletterService } from './blog-newsletter.service';
import { BlogPostsService } from './blog-posts.service';

const TOP_POSTS_LIMIT = 10;

function startOfUtcDay(daysAgo: number): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d;
}

@Injectable()
export class BlogStatsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posts: BlogPostsService,
    private readonly newsletter: BlogNewsletterService,
  ) {}

  async overview(days: number) {
    const since = startOfUtcDay(days - 1);

    const [byStatus, views, topViewed, pendingComments, flaggedComments, subscribers, donations] =
      await Promise.all([
        this.prisma.blogPost.groupBy({
          by: ['status'],
          where: { deletedAt: null },
          _count: { _all: true },
        }),
        this.prisma.blogPostDailyStat.aggregate({
          where: { date: { gte: since } },
          _sum: { views: true },
        }),
        this.prisma.blogPostDailyStat.groupBy({
          by: ['postId'],
          where: { date: { gte: since } },
          _sum: { views: true },
          orderBy: { _sum: { views: 'desc' } },
          take: TOP_POSTS_LIMIT,
        }),
        this.prisma.blogComment.count({ where: { status: BlogCommentStatus.PENDING } }),
        this.prisma.blogComment.count({
          where: { status: BlogCommentStatus.PENDING, flaggedReason: { not: null } },
        }),
        this.newsletter.countsByStatus(),
        this.prisma.donation.groupBy({
          by: ['referralSource'],
          where: {
            referralSource: { startsWith: 'blog-' },
            status: DonationStatus.SUCCESSFUL,
            createdAt: { gte: since },
          },
          _count: { _all: true },
          _sum: { amountKobo: true },
        }),
      ]);

    const titles = await this.postTitles([
      ...topViewed.map((r) => r.postId),
      ...donations.map((d) => d.referralSource!.slice('blog-'.length)),
    ]);

    const donationTotals = donations.reduce(
      (acc, d) => ({
        count: acc.count + d._count._all,
        amountKobo: acc.amountKobo + (d._sum.amountKobo ?? 0n),
      }),
      { count: 0, amountKobo: 0n },
    );

    return {
      periodDays: days,
      since,
      postsByStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
      views: views._sum.views ?? 0,
      topPosts: topViewed.map((r) => ({
        post: titles.get(r.postId) ?? { id: r.postId },
        views: r._sum.views ?? 0,
      })),
      comments: { pending: pendingComments, flagged: flaggedComments },
      subscribers,
      donations: {
        ...donationTotals,
        byPost: donations
          .map((d) => {
            const postId = d.referralSource!.slice('blog-'.length);
            return {
              post: titles.get(postId) ?? { id: postId },
              count: d._count._all,
              amountKobo: d._sum.amountKobo ?? 0n,
            };
          })
          .sort((a, b) => (b.amountKobo > a.amountKobo ? 1 : b.amountKobo < a.amountKobo ? -1 : 0)),
      },
    };
  }

  async postStats(postId: string, days: number) {
    const post = await this.posts.findActive(postId);
    const since = startOfUtcDay(days - 1);
    const referralSource = blogReferralSource(postId);

    const [daily, reactions, bookmarks, comments, donations] = await Promise.all([
      this.prisma.blogPostDailyStat.findMany({
        where: { postId, date: { gte: since } },
        orderBy: { date: 'asc' },
        select: { date: true, views: true },
      }),
      this.prisma.blogPostReaction.groupBy({
        by: ['type'],
        where: { postId },
        _count: { _all: true },
      }),
      this.prisma.blogBookmark.count({ where: { postId } }),
      this.prisma.blogComment.groupBy({
        by: ['status'],
        where: { postId },
        _count: { _all: true },
      }),
      this.prisma.donation.aggregate({
        where: { referralSource, status: DonationStatus.SUCCESSFUL },
        _count: { _all: true },
        _sum: { amountKobo: true },
      }),
    ]);

    // Dense series (zero-filled) so charts don't need to fill gaps themselves.
    const byDay = new Map(daily.map((d) => [d.date.toISOString().slice(0, 10), d.views]));
    const series = Array.from({ length: days }, (_, i) => {
      const date = startOfUtcDay(days - 1 - i)
        .toISOString()
        .slice(0, 10);
      return { date, views: byDay.get(date) ?? 0 };
    });

    return {
      post: { id: post.id, slug: post.slug, title: post.title, status: post.status },
      periodDays: days,
      totalViews: post.viewCount,
      periodViews: series.reduce((sum, d) => sum + d.views, 0),
      dailyViews: series,
      reactions: Object.fromEntries(reactions.map((r) => [r.type, r._count._all])),
      bookmarks,
      comments: Object.fromEntries(comments.map((c) => [c.status, c._count._all])),
      donations: {
        referralSource,
        count: donations._count._all,
        amountKobo: donations._sum.amountKobo ?? 0n,
      },
    };
  }

  private async postTitles(ids: string[]) {
    const posts = await this.prisma.blogPost.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, slug: true, title: true },
    });
    return new Map(posts.map((p) => [p.id, p]));
  }
}
