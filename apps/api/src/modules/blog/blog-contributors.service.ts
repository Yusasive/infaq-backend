import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditCategory, BlogPostStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { isAdminRole } from '../../common/utils/role.util';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import {
  ContributorBlogPostQueryDto,
  CreateBlogPostDto,
  UpdateBlogPostDto,
} from './dto/blog-post.dto';
import { POST_SUMMARY_SELECT } from './blog.selects';
import { BlogPostsService } from './blog-posts.service';

type Contributor = { id: string; isBlogEditor: boolean; isCampaigner: boolean; isAdmin: boolean };

// Guest authoring. Blog editors (User.isBlogEditor) may write about anything; campaigners may
// write stories about their own campaigns. Either way, posts go DRAFT → PENDING_REVIEW and only
// an admin can publish. Editor rights are a separate flag rather than a UserRole so they never
// grant admin-dashboard access or change MFA/session policy tied to roles.
@Injectable()
export class BlogContributorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posts: BlogPostsService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  async listMine(userId: string, query: ContributorBlogPostQueryDto) {
    await this.requireContributor(userId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);
    const where: Prisma.BlogPostWhereInput = {
      authorId: userId,
      deletedAt: null,
      ...(query.status && { status: query.status }),
    };

    const [posts, total] = await this.prisma.$transaction([
      this.prisma.blogPost.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
        select: {
          ...POST_SUMMARY_SELECT,
          status: true,
          submittedAt: true,
          reviewNote: true,
          updatedAt: true,
        },
      }),
      this.prisma.blogPost.count({ where }),
    ]);
    return buildPaginatedResponse(posts, total, page, limit);
  }

  async getMine(userId: string, postId: string) {
    await this.requireContributor(userId);
    await this.findOwnPost(userId, postId);
    return this.posts.adminGetOne(postId);
  }

  async create(userId: string, dto: CreateBlogPostDto, clientInfo?: ClientInfo) {
    const contributor = await this.requireContributor(userId);
    await this.assertCampaignAllowed(contributor, dto.campaignId, true);
    return this.posts.create(userId, dto, clientInfo, { contributor: true });
  }

  async update(userId: string, postId: string, dto: UpdateBlogPostDto, clientInfo?: ClientInfo) {
    const contributor = await this.requireContributor(userId);
    const post = await this.findOwnPost(userId, postId);
    if (post.status !== BlogPostStatus.DRAFT) {
      throw new BadRequestException(
        post.status === BlogPostStatus.PENDING_REVIEW
          ? 'Withdraw the post from review before editing it'
          : 'Published posts can only be edited by an admin',
      );
    }
    if (dto.campaignId !== undefined) {
      await this.assertCampaignAllowed(contributor, dto.campaignId, true);
    }
    return this.posts.update(postId, userId, dto, clientInfo, { contributor: true });
  }

  async submit(userId: string, postId: string, clientInfo?: ClientInfo) {
    await this.requireContributor(userId);
    await this.findOwnPost(userId, postId);
    return this.posts.submitForReview(postId, userId, clientInfo);
  }

  async withdraw(userId: string, postId: string, clientInfo?: ClientInfo) {
    await this.requireContributor(userId);
    await this.findOwnPost(userId, postId);
    return this.posts.withdrawSubmission(postId, userId, clientInfo);
  }

  async remove(userId: string, postId: string, clientInfo?: ClientInfo) {
    await this.requireContributor(userId);
    const post = await this.findOwnPost(userId, postId);
    if (post.status === BlogPostStatus.PUBLISHED || post.status === BlogPostStatus.ARCHIVED) {
      throw new BadRequestException('Published posts can only be removed by an admin');
    }
    return this.posts.remove(postId, userId, clientInfo);
  }

  async createPreviewLink(
    userId: string,
    postId: string,
    expiresInHours: number,
    clientInfo?: ClientInfo,
  ) {
    await this.requireContributor(userId);
    await this.findOwnPost(userId, postId);
    return this.posts.createPreviewLink(postId, userId, expiresInHours, clientInfo);
  }

  // ── Admin: manage editors ─────────────────────────────────────────────────

  async listEditors() {
    return this.prisma.user.findMany({
      where: { isBlogEditor: true, deletedAt: null },
      orderBy: { firstName: 'asc' },
      select: { id: true, email: true, firstName: true, lastName: true, avatarUrl: true },
    });
  }

  async setEditor(
    targetUserId: string,
    adminId: string,
    isBlogEditor: boolean,
    clientInfo?: ClientInfo,
  ) {
    const target = await this.prisma.user.findFirst({
      where: { id: targetUserId, deletedAt: null },
      select: { id: true, email: true },
    });
    if (!target) throw new NotFoundException('User not found');

    const updated = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { isBlogEditor },
      select: { id: true, email: true, firstName: true, lastName: true, isBlogEditor: true },
    });

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: isBlogEditor ? AUDIT_ACTIONS.BLOG_EDITOR_GRANTED : AUDIT_ACTIONS.BLOG_EDITOR_REVOKED,
      targetType: 'User',
      targetId: targetUserId,
      description: `${isBlogEditor ? 'Granted' : 'Revoked'} blog editor access for ${target.email}`,
      ...clientInfo,
    });

    return updated;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  // Read from the DB rather than the JWT so a revoked editor loses access immediately.
  private async requireContributor(userId: string): Promise<Contributor> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, isBlogEditor: true, isCampaigner: true, role: true },
    });
    if (!user) throw new ForbiddenException('Access denied');
    const contributor = {
      id: user.id,
      isBlogEditor: user.isBlogEditor,
      isCampaigner: user.isCampaigner,
      isAdmin: isAdminRole(user.role),
    };
    if (!contributor.isBlogEditor && !contributor.isCampaigner && !contributor.isAdmin) {
      throw new ForbiddenException('Only blog editors and campaigners can write blog posts');
    }
    return contributor;
  }

  // Campaigners who aren't editors must attach one of their own campaigns.
  private async assertCampaignAllowed(
    contributor: Contributor,
    campaignId: string | null | undefined,
    required: boolean,
  ) {
    if (contributor.isBlogEditor || contributor.isAdmin) return;
    if (!campaignId) {
      if (required) {
        throw new BadRequestException(
          'campaignId is required — stories must be about your campaign',
        );
      }
      return;
    }
    const owned = await this.prisma.campaign.findFirst({
      where: { id: campaignId, createdById: contributor.id, deletedAt: null },
      select: { id: true },
    });
    if (!owned) throw new ForbiddenException('You can only write about your own campaigns');
  }

  private async findOwnPost(userId: string, postId: string) {
    const post = await this.prisma.blogPost.findFirst({
      where: { id: postId, deletedAt: null },
    });
    if (!post) throw new NotFoundException('Blog post not found');
    if (post.authorId !== userId) throw new ForbiddenException('Access denied');
    return post;
  }
}
