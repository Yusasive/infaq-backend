import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Campaign, CampaignStatus, ReviewAction, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { EmailJobType } from '@infaq/types';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';

// ── Permitted state transitions ─────────────────────────────────────────────

type TransitionKey = `${CampaignStatus}->${CampaignStatus}`;

const PERMITTED_TRANSITIONS: Set<TransitionKey> = new Set([
  'DRAFT->PENDING_REVIEW',
  'PENDING_REVIEW->UNDER_REVIEW',
  'UNDER_REVIEW->LIVE',
  'UNDER_REVIEW->REJECTED',
  'REJECTED->DRAFT',
  'LIVE->PAUSED',
  'PAUSED->LIVE',
  'LIVE->COMPLETED',
  'DRAFT->ARCHIVED',
  'PENDING_REVIEW->ARCHIVED',
  'UNDER_REVIEW->ARCHIVED',
  'LIVE->ARCHIVED',
  'PAUSED->ARCHIVED',
  'COMPLETED->ARCHIVED',
  'REJECTED->ARCHIVED',
]);

interface TransitionOptions {
  rejectionReason?: string;
  note?: string;
  adminId?: string;
}

@Injectable()
export class CampaignVerificationService {
  private readonly logger = new Logger(CampaignVerificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Single entry point for all campaign status transitions.
   * Validates the transition, atomically updates campaign + creates review log,
   * and enqueues the appropriate notification.
   */
  async transitionStatus(
    campaignId: string,
    actorId: string,
    targetStatus: CampaignStatus,
    options: TransitionOptions = {},
  ): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const transitionKey: TransitionKey = `${campaign.status}->${targetStatus}`;
    if (!PERMITTED_TRANSITIONS.has(transitionKey)) {
      throw new BadRequestException(`Invalid transition: ${campaign.status} → ${targetStatus}`);
    }

    if (targetStatus === CampaignStatus.REJECTED && !options.rejectionReason) {
      throw new BadRequestException('rejectionReason is required for rejection');
    }

    if (targetStatus === CampaignStatus.UNDER_REVIEW) {
      await this.checkConcurrentReview(campaign, actorId);
    }

    const reviewAction = this.resolveReviewAction(campaign.status, targetStatus);
    const campaignUpdate = this.buildCampaignUpdate(campaign, targetStatus, actorId, options);

    const [updated] = await this.prisma.$transaction([
      this.prisma.campaign.update({ where: { id: campaignId }, data: campaignUpdate }),
      this.prisma.campaignReviewLog.create({
        data: {
          campaignId,
          actorId,
          action: reviewAction,
          fromStatus: campaign.status,
          toStatus: targetStatus,
          note: options.note,
          rejectionReason: options.rejectionReason,
        },
      }),
    ]);

    await this.invalidateCaches(campaignId, campaign.slug);
    await this.sendTransitionNotification(campaign, updated, actorId, options);

    return updated;
  }

  // ── Admin review queue ────────────────────────────────────────────────────

  async getReviewQueue(page = 1, limit = 20) {
    const { skip, take } = paginate(page, limit);
    const where = {
      status: { in: [CampaignStatus.PENDING_REVIEW, CampaignStatus.UNDER_REVIEW] },
      deletedAt: null,
    };

    const [campaigns, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where,
        orderBy: { submittedAt: 'asc' },
        skip,
        take,
        include: {
          createdBy: { select: { id: true, email: true, firstName: true, lastName: true } },
          documents: { select: { id: true, url: true, fileType: true, label: true } },
        },
      }),
      this.prisma.campaign.count({ where }),
    ]);

    return buildPaginatedResponse(campaigns, total, page, limit);
  }

  async getReviewLog(campaignId: string) {
    return this.prisma.campaignReviewLog.findMany({
      where: { campaignId },
      orderBy: { createdAt: 'asc' },
      include: { actor: { select: { id: true, email: true, firstName: true, lastName: true } } },
    });
  }

  // ── Campaign operations ────────────────────────────────────────────────────

  async startReview(campaignId: string, adminId: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, adminId, CampaignStatus.UNDER_REVIEW);
  }

  async approve(campaignId: string, adminId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, adminId, CampaignStatus.LIVE, { note });
  }

  async reject(
    campaignId: string,
    adminId: string,
    rejectionReason: string,
    note?: string,
  ): Promise<Campaign> {
    return this.transitionStatus(campaignId, adminId, CampaignStatus.REJECTED, {
      rejectionReason,
      note,
    });
  }

  async pause(campaignId: string, actorId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, actorId, CampaignStatus.PAUSED, { note });
  }

  async resume(campaignId: string, actorId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, actorId, CampaignStatus.LIVE, { note });
  }

  async archive(campaignId: string, adminId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, adminId, CampaignStatus.ARCHIVED, { note });
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private async checkConcurrentReview(campaign: Campaign, adminId: string): Promise<void> {
    if (
      campaign.status === CampaignStatus.UNDER_REVIEW &&
      campaign.reviewedById &&
      campaign.reviewedById !== adminId
    ) {
      throw new ConflictException('This campaign is already being reviewed by another admin');
    }
  }

  private buildCampaignUpdate(
    campaign: Campaign,
    targetStatus: CampaignStatus,
    actorId: string,
    options: TransitionOptions,
  ): Prisma.CampaignUpdateInput {
    const base: Prisma.CampaignUpdateInput = { status: targetStatus };
    const maxResubmissions = this.config.get<number>('MAX_CAMPAIGN_RESUBMISSIONS', 3);

    switch (targetStatus) {
      case CampaignStatus.UNDER_REVIEW:
        return { ...base, reviewStartedAt: new Date(), reviewedById: actorId };

      case CampaignStatus.LIVE:
        return {
          ...base,
          verifiedAt: new Date(),
          verifiedById: actorId,
          reviewedAt: new Date(),
        };

      case CampaignStatus.REJECTED: {
        // Auto-archive if max resubmissions reached
        const newCount = campaign.resubmissionCount + 1;
        if (newCount >= maxResubmissions) {
          return {
            status: CampaignStatus.ARCHIVED,
            rejectionReason: options.rejectionReason,
            reviewedAt: new Date(),
            resubmissionCount: { increment: 1 },
          };
        }
        return {
          ...base,
          rejectionReason: options.rejectionReason,
          reviewedAt: new Date(),
        };
      }

      case CampaignStatus.DRAFT:
        return { ...base, rejectionReason: null };

      default:
        return base;
    }
  }

  private resolveReviewAction(from: CampaignStatus, to: CampaignStatus): ReviewAction {
    if (to === CampaignStatus.LIVE && from === CampaignStatus.PAUSED) return ReviewAction.RESUMED;
    if (to === CampaignStatus.LIVE) return ReviewAction.APPROVED;
    if (to === CampaignStatus.REJECTED) return ReviewAction.REJECTED;
    if (to === CampaignStatus.UNDER_REVIEW) return ReviewAction.STARTED;
    if (to === CampaignStatus.PAUSED) return ReviewAction.PAUSED;
    if (to === CampaignStatus.ARCHIVED) return ReviewAction.ARCHIVED;
    return ReviewAction.STARTED;
  }

  private async invalidateCaches(campaignId: string, slug: string): Promise<void> {
    await Promise.all([
      this.redis.del(`campaign:stats:${slug}`),
      this.redis.delPattern('campaign:list:*'),
      this.redis.del('causes:stats'),
      this.redis.del('admin:dashboard:stats'),
    ]);
  }

  private async sendTransitionNotification(
    original: Campaign,
    updated: Campaign,
    actorId: string,
    options: TransitionOptions,
  ): Promise<void> {
    if (!original.submittedById) return;

    const campaigner = await this.prisma.user.findUnique({ where: { id: original.submittedById } });
    if (!campaigner) return;

    const campaignUrl = `${this.config.get('APP_URL')}/campaigns/${original.slug}`;

    switch (updated.status) {
      case CampaignStatus.UNDER_REVIEW:
        await this.notifications.enqueueEmail({
          type: EmailJobType.CAMPAIGN_UNDER_REVIEW,
          to: campaigner.email,
          payload: {
            name: campaigner.firstName ?? 'Campaigner',
            campaignTitle: original.title,
          },
        });
        break;

      case CampaignStatus.LIVE:
        await this.notifications.enqueueEmail({
          type: EmailJobType.CAMPAIGN_APPROVED,
          to: campaigner.email,
          payload: {
            name: campaigner.firstName ?? 'Campaigner',
            campaignTitle: original.title,
            campaignUrl,
          },
        });
        break;

      case CampaignStatus.REJECTED:
        await this.notifications.enqueueEmail({
          type: EmailJobType.CAMPAIGN_REJECTED,
          to: campaigner.email,
          payload: {
            name: campaigner.firstName ?? 'Campaigner',
            campaignTitle: original.title,
            reason: options.rejectionReason ?? '',
          },
        });
        break;
    }
  }
}
