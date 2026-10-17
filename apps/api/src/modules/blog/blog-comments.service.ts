import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AuditCategory,
  BlogCommentStatus,
  NotificationType,
  Prisma,
  UserRole as PrismaUserRole,
} from '@prisma/client';
import { EmailJobType, JwtPayload } from '@infaq/types';
import { createId } from '@paralleldrive/cuid2';

import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { isAdminRole } from '../../common/utils/role.util';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { NotificationsService } from '../notifications/notifications.service';
import {
  AdminBlogCommentQueryDto,
  BlogCommentQueryDto,
  CreateBlogCommentDto,
  ModerateBlogCommentDto,
} from './dto/blog-comment.dto';
import { DEFAULT_COMMENT_BLOCKLIST, containsLink, findBlockedTerm } from './blog.util';
import { publicPostWhere } from './blog.selects';
import { BlogCacheService } from './blog-cache.service';

const COMMENT_AUTHOR_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

const MODERATION_ALERT_KEY = 'blog:comment-moderation-alert';
const MODERATION_ALERT_INTERVAL_SECONDS = 60 * 60;

@Injectable()
export class BlogCommentsService {
  private readonly logger = new Logger(BlogCommentsService.name);
  private readonly blocklist: string[];
  private readonly newAccountLinkDays: number;
  private readonly trustedThreshold: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly cache: BlogCacheService,
    private readonly config: ConfigService,
  ) {
    const extra = (this.config.get<string>('BLOG_COMMENT_BLOCKLIST') ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    this.blocklist = [...DEFAULT_COMMENT_BLOCKLIST, ...extra];
    this.newAccountLinkDays = this.positiveIntSetting('BLOG_NEW_ACCOUNT_LINK_DAYS', 7);
    this.trustedThreshold = this.positiveIntSetting('BLOG_TRUSTED_COMMENTER_THRESHOLD', 3);
  }

  // Empty or invalid values (e.g. a blank `KEY=` line) fall back to the default instead of
  // becoming 0, which would silently disable the check.
  private positiveIntSetting(key: string, fallback: number): number {
    const value = Number(this.config.get<string>(key));
    return Number.isInteger(value) && value > 0 ? value : fallback;
  }

  // ── Public: approved comments on a post ───────────────────────────────────

  async listApproved(slug: string, query: BlogCommentQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);
    const post = await this.findPublicPost(slug);

    const where: Prisma.BlogCommentWhereInput = {
      postId: post.id,
      parentId: null,
      status: BlogCommentStatus.APPROVED,
    };

    const [comments, total] = await this.prisma.$transaction([
      this.prisma.blogComment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          body: true,
          createdAt: true,
          author: { select: COMMENT_AUTHOR_SELECT },
          replies: {
            where: { status: BlogCommentStatus.APPROVED },
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              body: true,
              createdAt: true,
              author: { select: COMMENT_AUTHOR_SELECT },
            },
          },
        },
      }),
      this.prisma.blogComment.count({ where }),
    ]);

    return buildPaginatedResponse(comments, total, page, limit);
  }

  // ── Authenticated user: post a comment ────────────────────────────────────

  async create(user: JwtPayload, slug: string, dto: CreateBlogCommentDto, clientInfo?: ClientInfo) {
    // Honeypot tripped: answer exactly like a real held comment, store nothing.
    if (dto.website) {
      this.logger.warn(`Blog comment honeypot triggered by userId=${user.sub}`);
      return {
        id: createId(),
        body: sanitizePlainText(dto.body).trim(),
        status: BlogCommentStatus.PENDING,
        parentId: dto.parentId ?? null,
        createdAt: new Date(),
      };
    }

    const post = await this.findPublicPost(slug);
    if (!post.allowComments) {
      throw new BadRequestException('Comments are closed on this post');
    }

    let parentAuthorId: string | null = null;
    if (dto.parentId) {
      const parent = await this.prisma.blogComment.findUnique({
        where: { id: dto.parentId },
        select: { postId: true, parentId: true, status: true, authorId: true },
      });
      if (!parent || parent.postId !== post.id || parent.status !== BlogCommentStatus.APPROVED) {
        throw new BadRequestException('Parent comment not found');
      }
      if (parent.parentId) {
        throw new BadRequestException('Replies can only be made to top-level comments');
      }
      parentAuthorId = parent.authorId;
    }

    const body = sanitizePlainText(dto.body).trim();
    if (body.length < 2) throw new BadRequestException('Comment is empty');

    const isAdmin = isAdminRole(user.role);
    const { status, flaggedReason } = isAdmin
      ? { status: BlogCommentStatus.APPROVED, flaggedReason: null }
      : await this.screen(user.sub, body);

    const comment = await this.prisma.blogComment.create({
      data: {
        postId: post.id,
        authorId: user.sub,
        parentId: dto.parentId ?? null,
        body,
        status,
        flaggedReason,
        ...(isAdmin && { moderatedById: user.sub, moderatedAt: new Date() }),
      },
      select: { id: true, body: true, status: true, parentId: true, createdAt: true },
    });

    this.logger.log(
      `Blog comment created: id=${comment.id} postId=${post.id} userId=${user.sub} status=${status}`,
    );

    if (status === BlogCommentStatus.APPROVED) {
      await this.cache.invalidate();
      if (parentAuthorId) {
        await this.notifyReply(parentAuthorId, user.sub, post.slug, post.title, comment.id);
      }
    } else {
      await this.alertModerators();
    }

    await this.auditLogs.log({
      actorId: user.sub,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_COMMENT_CREATED,
      targetType: 'BlogComment',
      targetId: comment.id,
      description: `Commented on blog post "${post.title}"`,
      metadata: { postId: post.id, parentId: dto.parentId, status, flaggedReason },
      ...clientInfo,
    });

    return comment;
  }

  // Spam screening for non-staff comments:
  //  - links from accounts younger than BLOG_NEW_ACCOUNT_LINK_DAYS are refused outright;
  //  - blocklisted terms or links hold the comment and flag it for moderators;
  //  - otherwise, commenters with BLOG_TRUSTED_COMMENTER_THRESHOLD approved comments and no
  //    rejections skip the queue, so moderators only see newcomers and suspicious content.
  private async screen(
    userId: string,
    body: string,
  ): Promise<{ status: BlogCommentStatus; flaggedReason: string | null }> {
    const hasLink = containsLink(body);

    if (hasLink) {
      const author = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { createdAt: true },
      });
      const ageDays = author ? (Date.now() - author.createdAt.getTime()) / 86_400_000 : 0;
      if (ageDays < this.newAccountLinkDays) {
        throw new BadRequestException(
          `Links are not allowed in comments from accounts younger than ${this.newAccountLinkDays} days`,
        );
      }
    }

    const blockedTerm = findBlockedTerm(body, this.blocklist);
    if (blockedTerm) {
      return { status: BlogCommentStatus.PENDING, flaggedReason: `Blocked term: "${blockedTerm}"` };
    }
    if (hasLink) {
      return { status: BlogCommentStatus.PENDING, flaggedReason: 'Contains a link' };
    }

    const [approved, rejected] = await Promise.all([
      this.prisma.blogComment.count({
        where: { authorId: userId, status: BlogCommentStatus.APPROVED },
      }),
      this.prisma.blogComment.count({
        where: { authorId: userId, status: BlogCommentStatus.REJECTED },
      }),
    ]);
    const trusted = approved >= this.trustedThreshold && rejected === 0;
    return {
      status: trusted ? BlogCommentStatus.APPROVED : BlogCommentStatus.PENDING,
      flaggedReason: null,
    };
  }

  // ── Authenticated user: own comments (incl. pending) ──────────────────────

  async listMine(userId: string, query: BlogCommentQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);
    const where: Prisma.BlogCommentWhereInput = { authorId: userId };

    const [comments, total] = await this.prisma.$transaction([
      this.prisma.blogComment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          body: true,
          status: true,
          parentId: true,
          createdAt: true,
          post: { select: { id: true, slug: true, title: true } },
        },
      }),
      this.prisma.blogComment.count({ where }),
    ]);

    return buildPaginatedResponse(comments, total, page, limit);
  }

  // ── Author or admin: delete a comment ─────────────────────────────────────

  async remove(commentId: string, user: JwtPayload, clientInfo?: ClientInfo) {
    const comment = await this.prisma.blogComment.findUnique({
      where: { id: commentId },
      include: { post: { select: { title: true } } },
    });
    if (!comment) throw new NotFoundException('Comment not found');

    const isAdmin = isAdminRole(user.role);
    if (!isAdmin && comment.authorId !== user.sub) {
      throw new ForbiddenException('Access denied');
    }

    // Replies cascade with their parent.
    await this.prisma.blogComment.delete({ where: { id: commentId } });
    if (comment.status === BlogCommentStatus.APPROVED) await this.cache.invalidate();

    await this.auditLogs.log({
      actorId: user.sub,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_COMMENT_DELETED,
      targetType: 'BlogComment',
      targetId: commentId,
      description: `Deleted ${isAdmin && comment.authorId !== user.sub ? 'a user' : 'own'} comment on "${comment.post.title}"`,
      metadata: { postId: comment.postId, authorId: comment.authorId },
      ...clientInfo,
    });

    return { id: commentId, deleted: true };
  }

  // ── Admin: moderation queue ───────────────────────────────────────────────

  async adminList(query: AdminBlogCommentQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);

    const where: Prisma.BlogCommentWhereInput = {
      ...(query.status && { status: query.status }),
      ...(query.postId && { postId: query.postId }),
      ...(query.flagged !== undefined && {
        flaggedReason: query.flagged ? { not: null } : null,
      }),
    };

    const [comments, total] = await this.prisma.$transaction([
      this.prisma.blogComment.findMany({
        where,
        // Spam-filter hits first so moderators deal with them before the routine queue.
        orderBy: [{ flaggedReason: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        skip,
        take,
        include: {
          author: { select: { ...COMMENT_AUTHOR_SELECT, email: true, createdAt: true } },
          post: { select: { id: true, slug: true, title: true } },
          moderatedBy: { select: { id: true, firstName: true, lastName: true } },
        },
      }),
      this.prisma.blogComment.count({ where }),
    ]);

    return buildPaginatedResponse(comments, total, page, limit);
  }

  async moderate(
    commentId: string,
    adminId: string,
    dto: ModerateBlogCommentDto,
    clientInfo?: ClientInfo,
  ) {
    if (dto.status === BlogCommentStatus.PENDING) {
      throw new BadRequestException('status must be APPROVED or REJECTED');
    }

    const comment = await this.prisma.blogComment.findUnique({
      where: { id: commentId },
      include: {
        post: { select: { slug: true, title: true } },
        parent: { select: { authorId: true } },
      },
    });
    if (!comment) throw new NotFoundException('Comment not found');

    const updated = await this.prisma.blogComment.update({
      where: { id: commentId },
      data: { status: dto.status, moderatedById: adminId, moderatedAt: new Date() },
    });
    await this.cache.invalidate();

    const newlyApproved =
      dto.status === BlogCommentStatus.APPROVED && comment.status !== BlogCommentStatus.APPROVED;
    if (newlyApproved) {
      await this.notifications.createNotification({
        userId: comment.authorId,
        type: NotificationType.BLOG_COMMENT_APPROVED,
        title: 'Your comment is live',
        body: `Your comment on "${comment.post.title}" has been approved.`,
        metadata: { postSlug: comment.post.slug, commentId },
      });
      if (comment.parent) {
        await this.notifyReply(
          comment.parent.authorId,
          comment.authorId,
          comment.post.slug,
          comment.post.title,
          commentId,
        );
      }
    }

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_COMMENT_MODERATED,
      targetType: 'BlogComment',
      targetId: commentId,
      description: `Marked blog comment as ${dto.status}`,
      metadata: { from: comment.status, to: dto.status, postId: comment.postId },
      ...clientInfo,
    });

    return updated;
  }

  // ── Notifications ─────────────────────────────────────────────────────────

  private async notifyReply(
    parentAuthorId: string,
    replierId: string,
    postSlug: string,
    postTitle: string,
    commentId: string,
  ) {
    if (parentAuthorId === replierId) return;
    await this.notifications.createNotification({
      userId: parentAuthorId,
      type: NotificationType.BLOG_COMMENT_REPLY,
      title: 'New reply to your comment',
      body: `Someone replied to your comment on "${postTitle}".`,
      metadata: { postSlug, commentId },
    });
  }

  // At most one "comments awaiting moderation" email per hour, however busy the queue gets.
  private async alertModerators() {
    try {
      const claimed = await this.redis
        .getClient()
        .set(MODERATION_ALERT_KEY, '1', 'EX', MODERATION_ALERT_INTERVAL_SECONDS, 'NX');
      if (claimed !== 'OK') return;

      const [pendingCount, admins] = await Promise.all([
        this.prisma.blogComment.count({ where: { status: BlogCommentStatus.PENDING } }),
        this.prisma.user.findMany({
          where: {
            role: { in: [PrismaUserRole.ADMIN, PrismaUserRole.SUPER_ADMIN] },
            deletedAt: null,
          },
          select: { email: true },
        }),
      ]);

      const dashboardUrl = `${this.config.get('APP_URL')}/admin/blog/comments`;
      await this.notifications.enqueueEmailBatch(
        admins.map((admin) => ({
          type: EmailJobType.BLOG_COMMENTS_AWAITING_MODERATION,
          to: admin.email,
          payload: { pendingCount, dashboardUrl },
        })),
      );
    } catch (err) {
      this.logger.warn(`Moderation alert failed: ${(err as Error).message}`);
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async findPublicPost(slug: string) {
    const post = await this.prisma.blogPost.findFirst({
      where: { ...publicPostWhere(), OR: [{ slug }, { previousSlugs: { has: slug } }] },
      select: { id: true, slug: true, title: true, allowComments: true },
    });
    if (!post) throw new NotFoundException('Blog post not found');
    return post;
  }
}
