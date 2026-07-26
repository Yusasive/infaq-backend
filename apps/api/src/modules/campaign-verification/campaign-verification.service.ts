import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Campaign, CampaignStatus, ReviewAction, Prisma, NotificationType } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaystackService } from '../payments/paystack.service';
import { decrypt } from '../../common/utils/crypto.util';
import { EmailJobType } from '@infaq/types';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { AuditCategory } from '@prisma/client';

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
    private readonly paystack: PaystackService,
    private readonly auditLogs: AuditLogsService,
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

    if (targetStatus === CampaignStatus.UNDER_REVIEW) {
      await this.checkConcurrentReview(campaign, actorId);
    }

    const transitionKey: TransitionKey = `${campaign.status}->${targetStatus}`;
    if (!PERMITTED_TRANSITIONS.has(transitionKey)) {
      throw new BadRequestException(`Invalid transition: ${campaign.status} → ${targetStatus}`);
    }

    if (targetStatus === CampaignStatus.REJECTED && !options.rejectionReason) {
      throw new BadRequestException('rejectionReason is required for rejection');
    }

    // Provision Paystack subaccount the first time a campaign goes LIVE.
    // This happens outside the Prisma transaction because it is an external API call.
    // If the Prisma transaction later fails, the orphaned Paystack subaccount is harmless
    // and will be created fresh on the next approval attempt.
    let subaccountCode: string | undefined;
    if (targetStatus === CampaignStatus.LIVE && !campaign.subaccountCode) {
      subaccountCode = await this.provisionSubaccount(campaign);
    }

    const reviewAction = this.resolveReviewAction(campaign.status, targetStatus);
    const campaignUpdate = this.buildCampaignUpdate(
      campaign,
      targetStatus,
      actorId,
      options,
      subaccountCode,
    );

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
      this.prisma.auditLog.create({
        data: this.auditLogs.buildData({
          actorId,
          category: AuditCategory.CAMPAIGN,
          action: AUDIT_ACTIONS.CAMPAIGN_STATUS_CHANGED,
          targetType: 'Campaign',
          targetId: campaignId,
          description: `Campaign "${campaign.title}" moved from ${campaign.status} to ${targetStatus}`,
          metadata: {
            fromStatus: campaign.status,
            toStatus: targetStatus,
            reviewAction,
            note: options.note,
            rejectionReason: options.rejectionReason,
          },
        }),
      }),
    ]);

    await this.invalidateCaches(campaignId, campaign.slug);
    await this.sendTransitionNotification(campaign, updated, actorId, options);

    return updated;
  }

  // ── Admin review queue ────────────────────────────────────────────────────

  async getReviewQueue(page = 1, limit = 20, search?: string) {
    const { skip, take } = paginate(page, limit);
    const trimmedSearch = search?.trim();
    const where: Prisma.CampaignWhereInput = {
      status: { in: [CampaignStatus.PENDING_REVIEW, CampaignStatus.UNDER_REVIEW] },
      deletedAt: null,
      ...(trimmedSearch && {
        OR: [
          { title: { contains: trimmedSearch, mode: 'insensitive' } },
          { id: { contains: trimmedSearch, mode: 'insensitive' } },
        ],
      }),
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

  private async provisionSubaccount(campaign: Campaign): Promise<string> {
    const bankDetails = await this.prisma.campaignBankDetail.findUnique({
      where: { campaignId: campaign.id },
    });

    if (!bankDetails) {
      throw new BadRequestException('Campaign must have verified bank details before going LIVE');
    }

    const accountNumber = decrypt(
      bankDetails.accountNumber,
      this.config.getOrThrow('ENCRYPTION_KEY'),
    );

    const platformFeePercent = this.config.get<number>('PLATFORM_FEE_PERCENT', 0);

    const { subaccountCode } = await this.paystack.createSubaccount({
      businessName: campaign.title,
      bankCode: bankDetails.bankCode,
      accountNumber,
      percentageCharge: platformFeePercent,
      description: `Infaq campaign: ${campaign.title}`,
      settlementSchedule: 'manual',
    });

    this.logger.log(`Subaccount created for campaign ${campaign.id}: ${subaccountCode}`);
    return subaccountCode;
  }

  private buildCampaignUpdate(
    campaign: Campaign,
    targetStatus: CampaignStatus,
    actorId: string,
    options: TransitionOptions,
    subaccountCode?: string,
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
          ...(subaccountCode && { subaccountCode }),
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
        await this.notifications.createNotification({
          userId: original.submittedById,
          type: NotificationType.CAMPAIGN_APPROVED,
          title: 'Campaign approved!',
          body: `Your campaign "${original.title}" has been approved and is now live.`,
          metadata: { campaignId: original.id, campaignSlug: original.slug },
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
        await this.notifications.createNotification({
          userId: original.submittedById,
          type: NotificationType.CAMPAIGN_REJECTED,
          title: 'Campaign not approved',
          body: `Your campaign "${original.title}" was not approved. Reason: ${options.rejectionReason ?? 'See admin feedback.'}`,
          metadata: { campaignId: original.id, campaignSlug: original.slug },
        });
        break;
    }
  }
}
