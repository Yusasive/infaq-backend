import { Injectable, NotFoundException } from '@nestjs/common';
import { BlogReactionType, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { BlogCommentQueryDto } from './dto/blog-comment.dto';
import { POST_SUMMARY_SELECT, publicPostWhere } from './blog.selects';

const isUniqueViolation = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

// Reactions and bookmarks are deliberately NOT part of the cached post payload — they change
// far more often than posts do and the "did I react?" part is per-user anyway.
@Injectable()
export class BlogEngagementService {
  constructor(private readonly prisma: PrismaService) {}

  async getEngagement(slug: string, userId?: string) {
    const post = await this.findPublicPost(slug);
    return this.engagementFor(post.id, userId);
  }

  // Idempotent: reacting twice with the same type is a no-op.
  async react(slug: string, userId: string, type: BlogReactionType) {
    const post = await this.findPublicPost(slug);
    try {
      await this.prisma.blogPostReaction.create({ data: { postId: post.id, userId, type } });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    return this.engagementFor(post.id, userId);
  }

  async unreact(slug: string, userId: string, type: BlogReactionType) {
    const post = await this.findPublicPost(slug);
    await this.prisma.blogPostReaction.deleteMany({ where: { postId: post.id, userId, type } });
    return this.engagementFor(post.id, userId);
  }

  async bookmark(slug: string, userId: string) {
    const post = await this.findPublicPost(slug);
    try {
      await this.prisma.blogBookmark.create({ data: { postId: post.id, userId } });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
    return { postId: post.id, bookmarked: true };
  }

  async unbookmark(slug: string, userId: string) {
    const post = await this.findPublicPost(slug);
    await this.prisma.blogBookmark.deleteMany({ where: { postId: post.id, userId } });
    return { postId: post.id, bookmarked: false };
  }

  // "Saved posts" — only posts that are still publicly readable.
  async listBookmarks(userId: string, query: BlogCommentQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);
    const where: Prisma.BlogBookmarkWhereInput = { userId, post: publicPostWhere() };

    const [bookmarks, total] = await this.prisma.$transaction([
      this.prisma.blogBookmark.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: { createdAt: true, post: { select: POST_SUMMARY_SELECT } },
      }),
      this.prisma.blogBookmark.count({ where }),
    ]);

    return buildPaginatedResponse(
      bookmarks.map((b) => ({ ...b.post, bookmarkedAt: b.createdAt })),
      total,
      page,
      limit,
    );
  }

  private async engagementFor(postId: string, userId?: string) {
    const [grouped, mine, bookmarked] = await Promise.all([
      this.prisma.blogPostReaction.groupBy({
        by: ['type'],
        where: { postId },
        _count: { _all: true },
      }),
      userId
        ? this.prisma.blogPostReaction.findMany({
            where: { postId, userId },
            select: { type: true },
          })
        : Promise.resolve([]),
      userId
        ? this.prisma.blogBookmark.findUnique({
            where: { userId_postId: { userId, postId } },
            select: { id: true },
          })
        : Promise.resolve(null),
    ]);

    const reactions = Object.fromEntries(
      Object.values(BlogReactionType).map((t) => [t, 0]),
    ) as Record<BlogReactionType, number>;
    for (const row of grouped) reactions[row.type] = row._count._all;

    return {
      postId,
      reactions,
      viewer: userId ? { reactions: mine.map((r) => r.type), bookmarked: !!bookmarked } : null,
    };
  }

  private async findPublicPost(slug: string) {
    const post = await this.prisma.blogPost.findFirst({
      where: { ...publicPostWhere(), OR: [{ slug }, { previousSlugs: { has: slug } }] },
      select: { id: true },
    });
    if (!post) throw new NotFoundException('Blog post not found');
    return post;
  }
}
