import { randomBytes } from 'crypto';
import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Campaign,
  CampaignStatus,
  DonationStatus,
  ReviewAction,
  Prisma,
  NotificationType,
} from '@prisma/client';
import { formatKoboToNaira } from '../../common/utils/money.util';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaystackService } from '../payments/paystack.service';
import { decrypt } from '../../common/utils/crypto.util';
import { EmailJobType, JwtPayload } from '@infaq/types';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { AuditCategory } from '@prisma/client';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

// Every donation account's Paystack customer is synthetic (not a real donor), so a single
// platform contact number is used for all of them rather than sourcing one per campaign.
const PLATFORM_PAYSTACK_CUSTOMER_PHONE = '+2348035462396';

// ── Permitted state transitions ─────────────────────────────────────────────

type TransitionKey = `${CampaignStatus}->${CampaignStatus}`;

const PERMITTED_TRANSITIONS: Set<TransitionKey> = new Set([
  'DRAFT->PENDING_REVIEW',
  'PENDING_REVIEW->UNDER_REVIEW',
  // Taking over a review whose claim went stale (see checkConcurrentReview).
  'UNDER_REVIEW->UNDER_REVIEW',
  'UNDER_REVIEW->LIVE',
  'DRAFT->LIVE',
  'UNDER_REVIEW->REJECTED',
  'REJECTED->DRAFT',
  'LIVE->PAUSED',
  'PAUSED->LIVE',
  'LIVE->COMPLETED',
  // Reopen after the end date passed — e.g. an admin extended the deadline.
  'COMPLETED->LIVE',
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
  // Automated transition (e.g. the daily completion job) — no human actor. The review log
  // still needs a User FK so the caller passes the campaign owner as actorId, but the audit
  // log records no actor so the owner isn't credited with an action they didn't take.
  system?: boolean;
}

// A review claimed by one admin blocks other admins from deciding it, but only for this long —
// after that the claim is considered abandoned (reviewer away, account deactivated) and any
// admin can take over, so a campaign can't be stuck in review indefinitely.
const REVIEW_CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

// Upper bound on how long one transition (including its Paystack calls) holds the lock.
const TRANSITION_LOCK_TTL_SECONDS = 120;

// Statuses in which a campaign does not accept donations, so its donation account and any
// recurring subscriptions to it have to be switched off.
const NON_ACCEPTING_STATUSES: CampaignStatus[] = [
  CampaignStatus.PAUSED,
  CampaignStatus.COMPLETED,
  CampaignStatus.ARCHIVED,
];

interface DonationAccountResult {
  accountId: string;
  accountNumber: string;
  bankName: string;
  accountName: string;
  customerCode: string;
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
    // Serialises transitions per campaign. Without it, two concurrent approvals/resumes
    // (double-click, two admins) both pass the status check and both provision a Paystack
    // donation account; the second DB write overwrites the first account's customer code
    // while that account stays live, so transfers into it no longer match any campaign.
    // The conditional update below is the DB-level backstop if Redis is unavailable.
    const lockKey = `campaign:transition:${campaignId}`;
    const lockToken = await this.redis.acquireLock(lockKey, TRANSITION_LOCK_TTL_SECONDS);
    if (!lockToken) {
      throw new ConflictException(
        'Another status change for this campaign is in progress — try again shortly',
      );
    }
    try {
      return await this.performTransition(campaignId, actorId, targetStatus, options);
    } finally {
      await this.redis.releaseLock(lockKey, lockToken);
    }
  }

  private async performTransition(
    campaignId: string,
    actorId: string,
    targetStatus: CampaignStatus,
    options: TransitionOptions,
  ): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    if (
      targetStatus === CampaignStatus.UNDER_REVIEW ||
      targetStatus === CampaignStatus.LIVE ||
      targetStatus === CampaignStatus.REJECTED
    ) {
      this.checkConcurrentReview(campaign, actorId);
    }

    const transitionKey: TransitionKey = `${campaign.status}->${targetStatus}`;
    if (!PERMITTED_TRANSITIONS.has(transitionKey)) {
      throw new BadRequestException(`Invalid transition: ${campaign.status} → ${targetStatus}`);
    }

    // DRAFT → LIVE skips review and the submission checks entirely, so it's reserved for
    // campaigns admins created themselves (POST /admin/campaigns/:id/publish). A campaigner's
    // draft must go through submit → review like everyone else's.
    if (
      campaign.status === CampaignStatus.DRAFT &&
      targetStatus === CampaignStatus.LIVE &&
      campaign.source !== 'ADMIN'
    ) {
      throw new BadRequestException(
        'Campaigner drafts must be submitted and reviewed before going live',
      );
    }

    if (targetStatus === CampaignStatus.REJECTED && !options.rejectionReason) {
      throw new BadRequestException('rejectionReason is required for rejection');
    }

    // Going LIVE with an end date already in the past would just get the campaign
    // auto-completed again by the next daily completion run, so it never really reopens.
    if (
      targetStatus === CampaignStatus.LIVE &&
      campaign.endDate &&
      campaign.endDate.getTime() <= Date.now()
    ) {
      throw new BadRequestException(
        'Campaign end date has passed — extend the end date before making it live',
      );
    }

    const reopening =
      targetStatus === CampaignStatus.LIVE &&
      (campaign.status === CampaignStatus.PAUSED || campaign.status === CampaignStatus.COMPLETED);

    // Provision Paystack subaccount the first time a campaign goes LIVE.
    // This happens outside the Prisma transaction because it is an external API call.
    // If the Prisma transaction later fails, the orphaned Paystack subaccount is harmless
    // and will be created fresh on the next approval attempt.
    let subaccountCode: string | undefined;
    if (targetStatus === CampaignStatus.LIVE && !campaign.subaccountCode) {
      subaccountCode = await this.provisionSubaccount(campaign);
    }

    // Provision a persistent Paystack Dedicated Virtual Account the first time a campaign
    // goes LIVE, same rationale as the subaccount above — external API call outside the
    // Prisma transaction, guarded by !campaign.donationAccountNumber so it retries cleanly
    // on the next approval attempt if the DB transaction below fails. A campaign reopening
    // from PAUSED/COMPLETED also needs a fresh account, since its old one was deactivated below.
    let donationAccount: DonationAccountResult | undefined;
    if (targetStatus === CampaignStatus.LIVE && (!campaign.donationAccountNumber || reopening)) {
      donationAccount = await this.provisionDonationAccount(
        campaign,
        subaccountCode ?? campaign.subaccountCode ?? undefined,
      );

      // Campaigns auto-completed before the completion job went through transitionStatus
      // never had their account deactivated. Once the new account replaces its customer
      // code, transfers to the old one would no longer match the campaign in the webhook,
      // so make sure it's switched off. Already-deactivated accounts just error here.
      if (campaign.status === CampaignStatus.COMPLETED && campaign.donationAccountId) {
        try {
          await this.paystack.deactivateDedicatedAccount(campaign.donationAccountId);
        } catch (err) {
          this.logger.warn(
            `Could not deactivate previous donation account ${campaign.donationAccountId} for ` +
              `reopened campaign ${campaignId} (likely already inactive): ${(err as Error).message}`,
          );
        }
      }
    }

    // Deactivate the Paystack Dedicated Virtual Account whenever a campaign stops
    // accepting donations (paused, completed, or archived) — the NUBAN is a real bank
    // account that keeps forwarding transfers regardless of what the app displays, so it
    // must be unassigned on Paystack's side too. Existing donationAccount* fields are left
    // in the DB so any donation already in flight can still be reconciled; a fresh account
    // is provisioned automatically above if the campaign is later reopened.
    if (NON_ACCEPTING_STATUSES.includes(targetStatus) && campaign.donationAccountId) {
      try {
        await this.paystack.deactivateDedicatedAccount(campaign.donationAccountId);
      } catch (err) {
        this.logger.error(
          `Failed to deactivate donation account for campaign ${campaignId}: ${(err as Error).message}`,
        );
      }
    }

    const reviewAction = this.resolveReviewAction(campaign.status, targetStatus);
    const campaignUpdate = this.buildCampaignUpdate(
      campaign,
      targetStatus,
      actorId,
      options,
      subaccountCode,
      donationAccount,
    );

    // buildCampaignUpdate can redirect a rejection to ARCHIVED (resubmission cap reached), so
    // log the status the row actually ends up in, not the one that was requested.
    const finalStatus = (campaignUpdate.status as CampaignStatus | undefined) ?? targetStatus;

    let updated: Campaign;
    try {
      [updated] = await this.prisma.$transaction([
        // Conditional on the status read above: if a concurrent request changed it in the
        // meantime this matches no row, Prisma throws P2025, and the whole batch rolls back.
        this.prisma.campaign.update({
          where: { id: campaignId, status: campaign.status },
          data: campaignUpdate,
        }),
        this.prisma.campaignReviewLog.create({
          data: {
            campaignId,
            actorId,
            action: reviewAction,
            fromStatus: campaign.status,
            toStatus: finalStatus,
            note: options.note,
            rejectionReason: options.rejectionReason,
          },
        }),
        this.prisma.auditLog.create({
          data: this.auditLogs.buildData({
            actorId: options.system ? undefined : actorId,
            category: AuditCategory.CAMPAIGN,
            action: AUDIT_ACTIONS.CAMPAIGN_STATUS_CHANGED,
            targetType: 'Campaign',
            targetId: campaignId,
            description: `${options.system ? '[System] ' : ''}Campaign "${campaign.title}" moved from ${campaign.status} to ${finalStatus}`,
            metadata: {
              fromStatus: campaign.status,
              toStatus: finalStatus,
              requestedStatus: targetStatus,
              reviewAction,
              note: options.note,
              rejectionReason: options.rejectionReason,
              system: options.system ?? false,
            },
          }),
        }),
      ]);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
        throw new ConflictException(
          'Campaign status changed while this request was being processed — refresh and try again',
        );
      }
      throw err;
    }

    // Recurring subscriptions are charged by Paystack on its own schedule, independent of
    // the campaign's status — they have to follow the campaign explicitly. Runs after the DB
    // commit so a failed transition never leaves donors' subscriptions paused.
    if (updated.status === CampaignStatus.ARCHIVED) {
      await this.cancelRecurringPlans(campaignId);
    } else if (NON_ACCEPTING_STATUSES.includes(updated.status)) {
      await this.suspendRecurringPlans(campaignId);
    } else if (reopening) {
      await this.restoreRecurringPlans(campaignId);
    }

    await this.invalidateCaches(campaignId, campaign.slug);
    await this.sendTransitionNotification(campaign, updated, actorId, options);

    return updated;
  }

  // ── Recurring plans follow the campaign's status ──────────────────────────
  // Each plan is handled independently and failures are logged rather than thrown — the
  // status change has already committed, and one bad subscription shouldn't block the rest.

  private async suspendRecurringPlans(campaignId: string): Promise<void> {
    const plans = await this.prisma.recurringPlan.findMany({
      where: { campaignId, status: 'ACTIVE' },
    });
    for (const plan of plans) {
      try {
        await this.paystack.pauseSubscription(plan.gatewayPlanId);
        await this.prisma.recurringPlan.update({
          where: { id: plan.id },
          data: { status: 'PAUSED', pausedByCampaign: true },
        });
      } catch (err) {
        this.logger.error(
          `Failed to pause recurring plan ${plan.id} for campaign ${campaignId}: ${(err as Error).message}`,
        );
      }
    }
  }

  // Only resumes plans this service paused — a plan the donor paused themselves stays paused.
  private async restoreRecurringPlans(campaignId: string): Promise<void> {
    const plans = await this.prisma.recurringPlan.findMany({
      where: { campaignId, status: 'PAUSED', pausedByCampaign: true },
    });
    for (const plan of plans) {
      try {
        const activeCode = await this.paystack.resumeSubscription(plan.gatewayPlanId);
        await this.prisma.recurringPlan.update({
          where: { id: plan.id },
          data: { status: 'ACTIVE', pausedByCampaign: false, gatewayPlanId: activeCode },
        });
      } catch (err) {
        this.logger.error(
          `Failed to resume recurring plan ${plan.id} for campaign ${campaignId}: ${(err as Error).message}`,
        );
      }
    }
  }

  private async cancelRecurringPlans(campaignId: string): Promise<void> {
    const plans = await this.prisma.recurringPlan.findMany({
      where: {
        campaignId,
        OR: [{ status: 'ACTIVE' }, { status: 'PAUSED', pausedByCampaign: true }],
      },
    });
    for (const plan of plans) {
      try {
        // Campaign-paused plans are already disabled on Paystack's side.
        if (plan.status === 'ACTIVE') await this.paystack.cancelSubscription(plan.gatewayPlanId);
        await this.prisma.recurringPlan.update({
          where: { id: plan.id },
          data: { status: 'CANCELLED', pausedByCampaign: false },
        });
      } catch (err) {
        this.logger.error(
          `Failed to cancel recurring plan ${plan.id} for campaign ${campaignId}: ${(err as Error).message}`,
        );
      }
    }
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
          organizationDetail: true,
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

  // Works from PAUSED, and from COMPLETED once the end date has been extended.
  async resume(campaignId: string, actorId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, actorId, CampaignStatus.LIVE, { note });
  }

  async complete(campaignId: string, actorId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, actorId, CampaignStatus.COMPLETED, {
      note,
      system: true,
    });
  }

  async archive(campaignId: string, adminId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, adminId, CampaignStatus.ARCHIVED, { note });
  }

  // ── Donation account (Dedicated Virtual Account) — backfill + rotation ────

  // Backfills a donation account for a campaign that went LIVE before this feature existed
  // (or whose automatic provisioning failed at approval time). No-ops with 409 if one
  // already exists — use regenerateDonationAccount to rotate it instead.
  async provisionDonationAccountForCampaign(
    campaignId: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (campaign.donationAccountNumber) {
      throw new ConflictException(
        'Campaign already has a donation account — use regenerate to rotate it',
      );
    }
    if (!campaign.subaccountCode) {
      throw new BadRequestException(
        'Campaign must have a Paystack subaccount before a donation account can be provisioned (approve it to LIVE first)',
      );
    }

    const donationAccount = await this.provisionDonationAccount(campaign, campaign.subaccountCode);

    const updated = await this.prisma.campaign.update({
      where: { id: campaignId },
      data: {
        donationAccountId: donationAccount.accountId,
        donationAccountNumber: donationAccount.accountNumber,
        donationAccountBank: donationAccount.bankName,
        donationAccountName: donationAccount.accountName,
        donationAccountCustomerCode: donationAccount.customerCode,
      },
    });

    await this.redis.del(`campaign:${campaign.slug}`);
    await this.redis.del(`campaign:stats:${campaign.slug}`);

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_DONATION_ACCOUNT_PROVISIONED,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Backfilled donation account for campaign "${campaign.title}": ${donationAccount.accountNumber}`,
      metadata: { accountNumber: donationAccount.accountNumber },
      ...clientInfo,
    });

    return updated;
  }

  // Rotates a campaign's donation account — e.g. the account details leaked or need to be
  // reissued. Creates the NEW account first (Paystack would otherwise just return the
  // existing DVA for the same customer, so provisionDonationAccount mints a fresh customer
  // each call) and only deactivates the OLD one after the new one is confirmed live, so
  // there's never a window with no active receiving account.
  async regenerateDonationAccount(
    campaignId: string,
    reason: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (!campaign.donationAccountNumber || !campaign.donationAccountId) {
      throw new BadRequestException(
        'Campaign has no donation account to regenerate — provision one first',
      );
    }

    const oldAccountNumber = campaign.donationAccountNumber;
    const oldAccountId = campaign.donationAccountId;

    const donationAccount = await this.provisionDonationAccount(
      campaign,
      campaign.subaccountCode ?? undefined,
    );

    const updated = await this.prisma.campaign.update({
      where: { id: campaignId },
      data: {
        donationAccountId: donationAccount.accountId,
        donationAccountNumber: donationAccount.accountNumber,
        donationAccountBank: donationAccount.bankName,
        donationAccountName: donationAccount.accountName,
        donationAccountCustomerCode: donationAccount.customerCode,
      },
    });

    try {
      await this.paystack.deactivateDedicatedAccount(oldAccountId);
    } catch (err) {
      // Not fatal — the new account is already live and receiving funds. A stale old
      // account number could theoretically still accept a transfer; log loudly so an
      // admin can deactivate it manually via the Paystack dashboard if this happens.
      this.logger.error(
        `Failed to deactivate old donation account ${oldAccountId} for campaign ${campaignId}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }

    await this.redis.del(`campaign:${campaign.slug}`);
    await this.redis.del(`campaign:stats:${campaign.slug}`);

    await this.notifications.createNotification({
      userId: campaign.createdById,
      type: NotificationType.SYSTEM,
      title: 'Your campaign donation account was updated',
      body: `An administrator regenerated the bank transfer account for your campaign "${campaign.title}". The old account number (${oldAccountNumber}) no longer accepts transfers — update any printed materials with the new details.`,
      metadata: { campaignId, oldAccountNumber, newAccountNumber: donationAccount.accountNumber },
    });

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_DONATION_ACCOUNT_REGENERATED,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Regenerated donation account for campaign "${campaign.title}" (${oldAccountNumber} → ${donationAccount.accountNumber}): ${reason}`,
      metadata: {
        oldAccountNumber,
        newAccountNumber: donationAccount.accountNumber,
        reason,
      },
      ...clientInfo,
    });

    return updated;
  }

  // Only updates the DB field used on the NEXT provision/reprovision — does not rename an
  // already-issued donation account. Paystack doesn't support renaming a live DVA's display
  // name after the fact, so pair this with reprovisionPaymentAccounts to actually apply it.
  async setDonationAccountDisplayName(
    campaignId: string,
    displayName: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const updated = await this.prisma.campaign.update({
      where: { id: campaignId },
      data: { donationAccountDisplayName: displayName },
    });

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_DONATION_ACCOUNT_DISPLAY_NAME_SET,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Set donation account display name for campaign "${campaign.title}" to "${displayName}"`,
      metadata: { previousDisplayName: campaign.donationAccountDisplayName, displayName },
      ...clientInfo,
    });

    return updated;
  }

  // Re-creates BOTH the Paystack subaccount and donation account for a LIVE campaign whose
  // existing codes were provisioned under API keys the platform no longer holds — e.g. after
  // switching Paystack accounts, the old subaccountCode/donationAccountId are orphaned and any
  // future call referencing them (settlement, DVA lookups) fails against the new keys. Unlike
  // regenerateDonationAccount, this also replaces the subaccount, since that's the piece that
  // silently went stale. Deactivating the old DVA is best-effort: it lives on the old Paystack
  // account, so failure there is expected and does not block reprovisioning.
  async reprovisionPaymentAccounts(
    campaignId: string,
    actor: JwtPayload,
    reason?: string,
    clientInfo?: ClientInfo,
  ): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (campaign.status !== CampaignStatus.LIVE) {
      throw new BadRequestException('Campaign must be LIVE to reprovision payment accounts');
    }

    const oldSubaccountCode = campaign.subaccountCode;
    const oldDonationAccountId = campaign.donationAccountId;
    const oldDonationAccountNumber = campaign.donationAccountNumber;

    const subaccountCode = await this.provisionSubaccount(campaign);
    const donationAccount = await this.provisionDonationAccount(campaign, subaccountCode);

    const updated = await this.prisma.campaign.update({
      where: { id: campaignId },
      data: {
        subaccountCode,
        donationAccountId: donationAccount.accountId,
        donationAccountNumber: donationAccount.accountNumber,
        donationAccountBank: donationAccount.bankName,
        donationAccountName: donationAccount.accountName,
        donationAccountCustomerCode: donationAccount.customerCode,
      },
    });

    if (oldDonationAccountId) {
      try {
        await this.paystack.deactivateDedicatedAccount(oldDonationAccountId);
      } catch (err) {
        this.logger.warn(
          `Failed to deactivate stale donation account ${oldDonationAccountId} for campaign ${campaignId} ` +
            `(expected if it belongs to a retired Paystack account): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    await this.redis.del(`campaign:${campaign.slug}`);
    await this.redis.del(`campaign:stats:${campaign.slug}`);

    await this.notifications.createNotification({
      userId: campaign.createdById,
      type: NotificationType.SYSTEM,
      title: 'Your campaign donation account was updated',
      body: `An administrator reissued the bank transfer account for your campaign "${campaign.title}". ${
        oldDonationAccountNumber
          ? `The old account number (${oldDonationAccountNumber}) no longer accepts transfers — `
          : ''
      }update any printed materials with the new details.`,
      metadata: {
        campaignId,
        oldAccountNumber: oldDonationAccountNumber,
        newAccountNumber: donationAccount.accountNumber,
      },
    });

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_PAYMENT_ACCOUNTS_REPROVISIONED,
      targetType: 'Campaign',
      targetId: campaignId,
      description:
        `Reprovisioned payment accounts for campaign "${campaign.title}" ` +
        `(subaccount ${oldSubaccountCode ?? 'none'} → ${subaccountCode})` +
        (reason ? `: ${reason}` : ''),
      metadata: {
        oldSubaccountCode,
        newSubaccountCode: subaccountCode,
        oldDonationAccountId,
        newDonationAccountId: donationAccount.accountId,
        reason,
      },
      ...clientInfo,
    });

    return updated;
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  // A campaign under review belongs to the admin who started the review — another admin
  // can't restart, approve or reject it until the claim goes stale (REVIEW_CLAIM_TTL_MS).
  private checkConcurrentReview(campaign: Campaign, adminId: string): void {
    if (
      campaign.status !== CampaignStatus.UNDER_REVIEW ||
      !campaign.reviewedById ||
      campaign.reviewedById === adminId
    ) {
      return;
    }
    // No timestamp (shouldn't happen — it's set on every claim): treat as a fresh claim.
    const claimedAt = campaign.reviewStartedAt?.getTime() ?? Date.now();
    if (Date.now() - claimedAt < REVIEW_CLAIM_TTL_MS) {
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

    let accountNumber: string;
    try {
      accountNumber = decrypt(bankDetails.accountNumber, this.config.getOrThrow('ENCRYPTION_KEY'));
    } catch (err) {
      this.logger.error(
        `Failed to decrypt bank details for campaign ${campaign.id} (bankDetail ${bankDetails.id}): ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadRequestException(
        'Stored bank details for this campaign could not be decrypted — they may be corrupted ' +
          'or were never properly encrypted. Ask the campaign owner to re-submit their bank details.',
      );
    }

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

  // Synthetic per-provisioning-attempt email — NOT the campaign owner's real email.
  // Paystack returns the EXISTING customer_code (and thus the EXISTING DVA) when an email
  // already has a customer record — a random suffix guarantees a brand-new customer (and
  // therefore a brand-new DVA) on every call, which regenerateDonationAccount relies on to
  // actually rotate the account rather than getting the old one back.
  private async provisionDonationAccount(
    campaign: Campaign,
    subaccountCode: string | undefined,
  ): Promise<DonationAccountResult> {
    const suffix = randomBytes(4).toString('hex');

    // Paystack renders the DVA's bank-facing name as "<lastName> <firstName>", and
    // /dedicated_account rejects a customer whose last_name is empty/whitespace/
    // punctuation-only ("last_name is required ... must not be empty"), even though
    // /customer itself accepts it. Splitting the display name on its first word and
    // feeding that back as lastName + the remainder as firstName reconstructs the exact
    // original name in that order, instead of prepending a fixed word (e.g. "Campaign")
    // or a stray single letter on every account.
    const displayName = (campaign.donationAccountDisplayName ?? campaign.title).slice(0, 50);
    const [firstWord, ...restWords] = displayName.trim().split(/\s+/).filter(Boolean);
    // Single-word (or unparseable) titles have no "rest" to use as firstName, which
    // Paystack requires non-empty too. Fall back to the word's first letter there —
    // a 1-char addition is the smallest deviation from the original name possible.
    const lastName = firstWord || 'A';
    const firstName = restWords.length > 0 ? restWords.join(' ') : lastName.charAt(0);
    const { customerCode } = await this.paystack.createCustomer({
      email: `donation+${campaign.id}-${suffix}@infaq.ng`,
      firstName,
      lastName,
      phone: PLATFORM_PAYSTACK_CUSTOMER_PHONE,
    });

    const { accountId, accountNumber, accountName, bankName } =
      await this.paystack.createDedicatedAccount({ customerCode, subaccountCode });

    this.logger.log(
      `Dedicated donation account created for campaign ${campaign.id}: ${accountNumber} (${bankName})`,
    );

    return { accountId, accountNumber, bankName, accountName, customerCode };
  }

  private buildCampaignUpdate(
    campaign: Campaign,
    targetStatus: CampaignStatus,
    actorId: string,
    options: TransitionOptions,
    subaccountCode?: string,
    donationAccount?: DonationAccountResult,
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
          ...(donationAccount && {
            donationAccountId: donationAccount.accountId,
            donationAccountNumber: donationAccount.accountNumber,
            donationAccountBank: donationAccount.bankName,
            donationAccountName: donationAccount.accountName,
            donationAccountCustomerCode: donationAccount.customerCode,
          }),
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
    if (
      to === CampaignStatus.LIVE &&
      (from === CampaignStatus.PAUSED || from === CampaignStatus.COMPLETED)
    ) {
      return ReviewAction.RESUMED;
    }
    if (to === CampaignStatus.COMPLETED) return ReviewAction.COMPLETED;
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
      this.redis.del('platform:stats'),
      this.redis.del('ramadan:stats'),
      this.redis.del('ramadan:active'),
    ]);
  }

  private async sendTransitionNotification(
    original: Campaign,
    updated: Campaign,
    actorId: string,
    options: TransitionOptions,
  ): Promise<void> {
    // Admin-created campaigns are never "submitted", so fall back to the creator.
    const campaignerId = original.submittedById ?? original.createdById;
    const campaigner = await this.prisma.user.findUnique({ where: { id: campaignerId } });
    if (!campaigner) return;

    const campaignUrl = `${this.config.get('APP_URL')}/campaigns/${original.slug}`;

    switch (updated.status) {
      case CampaignStatus.UNDER_REVIEW:
        // A stale-claim takeover — the campaigner was already told it's under review.
        if (original.status === CampaignStatus.UNDER_REVIEW) break;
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
        // Resumed/reopened, not newly approved — don't send the approval email again.
        if (
          original.status === CampaignStatus.PAUSED ||
          original.status === CampaignStatus.COMPLETED
        ) {
          await this.notifications.createNotification({
            userId: campaignerId,
            type: NotificationType.SYSTEM,
            title: 'Your campaign is live again',
            body: `Your campaign "${original.title}" is accepting donations again.`,
            metadata: { campaignId: original.id, campaignSlug: original.slug },
          });
          break;
        }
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
          userId: campaignerId,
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
          userId: campaignerId,
          type: NotificationType.CAMPAIGN_REJECTED,
          title: 'Campaign not approved',
          body: `Your campaign "${original.title}" was not approved. Reason: ${options.rejectionReason ?? 'See admin feedback.'}`,
          metadata: { campaignId: original.id, campaignSlug: original.slug },
        });
        break;

      // Only reachable from a rejection that hit the resubmission cap — buildCampaignUpdate
      // archives instead of rejecting. Without this the campaigner was never told.
      case CampaignStatus.ARCHIVED:
        if (!options.rejectionReason) break;
        await this.notifications.enqueueEmail({
          type: EmailJobType.CAMPAIGN_REJECTED,
          to: campaigner.email,
          payload: {
            name: campaigner.firstName ?? 'Campaigner',
            campaignTitle: original.title,
            reason: `${options.rejectionReason} (This campaign has reached the maximum number of resubmissions and has been closed.)`,
          },
        });
        await this.notifications.createNotification({
          userId: campaignerId,
          type: NotificationType.CAMPAIGN_REJECTED,
          title: 'Campaign closed',
          body: `Your campaign "${original.title}" was not approved and has reached the maximum number of resubmissions, so it has been closed. Reason: ${options.rejectionReason}`,
          metadata: { campaignId: original.id, campaignSlug: original.slug },
        });
        break;

      case CampaignStatus.COMPLETED: {
        await this.notifications.createNotification({
          userId: campaignerId,
          type: NotificationType.SYSTEM,
          title: 'Your campaign has ended',
          body: `Your campaign "${original.title}" reached its end date and is no longer accepting donations. Contact an administrator if you need the deadline extended.`,
          metadata: { campaignId: original.id, campaignSlug: original.slug },
        });

        const baseAppUrl = this.config
          .get<string>('APP_URL', 'https://infaq.ng')
          .replace(/\/$/, '');

        // Gather final stats + completion email recipients (INF-207)
        const [raisedAgg, successfulDonations] = await Promise.all([
          this.prisma.donation.aggregate({
            where: { campaignId: original.id, status: DonationStatus.SUCCESSFUL },
            _sum: { amountKobo: true },
          }),
          this.prisma.donation.findMany({
            where: { campaignId: original.id, status: DonationStatus.SUCCESSFUL },
            select: { donorId: true, donorEmail: true, donorName: true },
            orderBy: { createdAt: 'desc' },
          }),
        ]);

        const totalRaisedKobo = raisedAgg?._sum?.amountKobo ?? 0n;
        const formattedRaised = formatKoboToNaira(totalRaisedKobo);
        const formattedGoal = formatKoboToNaira(original.goalAmountKobo);
        const donationRows = successfulDonations ?? [];

        const registeredDonorIds = Array.from(
          new Set(donationRows.map((d) => d.donorId).filter((id): id is string => Boolean(id))),
        );

        const [registeredDonors, updatePrefs] = await Promise.all([
          registeredDonorIds.length > 0
            ? this.prisma.user.findMany({
                where: { id: { in: registeredDonorIds }, deletedAt: null },
                select: { id: true, email: true, firstName: true },
              })
            : Promise.resolve([]),
          registeredDonorIds.length > 0
            ? this.prisma.notificationPreference.findMany({
                where: {
                  type: 'CAMPAIGN_UPDATE',
                  OR: [
                    { campaignId: original.id, userId: { in: registeredDonorIds } },
                    { campaignId: null, userId: { in: registeredDonorIds } },
                  ],
                },
                select: { userId: true, campaignId: true, enabled: true },
              })
            : Promise.resolve([]),
        ]);

        const campaignPref = new Map<string, boolean>();
        const globalPref = new Map<string, boolean>();
        for (const p of updatePrefs ?? []) {
          (p.campaignId ? campaignPref : globalPref).set(p.userId, p.enabled);
        }

        const suppressed =
          (await this.notifications.getSuppressedEmailSet?.()) ?? new Set<string>();
        const seenEmails = new Set<string>(suppressed);
        const donorRecipients: Array<{ email: string; name: string }> = [];

        for (const u of registeredDonors ?? []) {
          const normalized = u.email.trim().toLowerCase();
          if (seenEmails.has(normalized)) continue;
          seenEmails.add(normalized);
          const optedIn = campaignPref.get(u.id) ?? globalPref.get(u.id) ?? true;
          if (!optedIn) continue;
          donorRecipients.push({ email: u.email, name: u.firstName ?? 'Supporter' });
        }

        for (const row of donationRows) {
          const rawEmail = row.donorEmail?.trim();
          if (!rawEmail) continue;
          const normalized = rawEmail.toLowerCase();
          if (seenEmails.has(normalized)) continue;
          seenEmails.add(normalized);
          donorRecipients.push({ email: rawEmail, name: row.donorName?.trim() || 'Supporter' });
        }

        const uniqueSupporterCount = Math.max(donorRecipients.length, donationRows.length);
        const donorCount = String(uniqueSupporterCount);

        // Atomic guard: only send completion emails to campaigner & donors the FIRST time
        // a campaign completes (prevents duplicate blasts if a campaign is reopened & closed again).
        const completionClaim = await this.prisma.campaign.updateMany({
          where: { id: original.id, completionNotifiedAt: null },
          data: { completionNotifiedAt: new Date() },
        });
        const shouldSendCompletionEmails = !completionClaim || completionClaim.count > 0;

        if (shouldSendCompletionEmails) {
          // 1. Campaigner completion email (INF-207)
          await this.notifications.enqueueEmail({
            type: EmailJobType.CAMPAIGN_COMPLETED_CAMPAIGNER,
            to: campaigner.email,
            payload: {
              name: campaigner.firstName ?? 'Campaigner',
              campaignTitle: original.title,
              totalRaised: formattedRaised,
              goalAmount: formattedGoal,
              donorCount,
              dashboardUrl: `${baseAppUrl}/campaigner/campaigns/${original.id}`,
            },
          });

          // 2. Donor completion emails (chunked by 1000, registered + deduplicated guests — INF-207)
          for (let i = 0; i < donorRecipients.length; i += 1000) {
            const chunk = donorRecipients.slice(i, i + 1000);
            await this.notifications.enqueueEmailBatch(
              chunk.map((recipient) => ({
                type: EmailJobType.CAMPAIGN_COMPLETED_DONOR,
                to: recipient.email,
                payload: {
                  name: recipient.name,
                  campaignTitle: original.title,
                  totalRaised: formattedRaised,
                  goalAmount: formattedGoal,
                  donorCount,
                  campaignUrl,
                  unsubscribeUrl:
                    this.notifications.buildUnsubscribeUrl?.(recipient.email) ??
                    `${baseAppUrl}/donor/settings`,
                },
              })),
            );
          }
        }

        // 3. Alert all active admins when a campaign closes/completes (INF-107)
        const admins =
          (await this.prisma.user.findMany({
            where: {
              role: { in: ['ADMIN', 'SUPER_ADMIN'] },
              deletedAt: null,
            },
            select: { id: true, email: true, firstName: true },
          })) ?? [];
        const adminDashboardUrl = `${baseAppUrl}/admin/campaigns/${original.id}`;
        const closeReason =
          options.note ??
          (options.system
            ? 'Campaign reached its end date and was automatically closed'
            : 'Campaign was marked as completed');

        if (admins.length > 0) {
          await Promise.all([
            ...admins.map((admin) =>
              this.notifications.createNotification({
                userId: admin.id,
                type: NotificationType.CAMPAIGN_CLOSED,
                title: 'Campaign closed',
                body: `"${original.title}" has been marked as COMPLETED. ${closeReason}`,
                metadata: {
                  campaignId: original.id,
                  campaignSlug: original.slug,
                  reason: closeReason,
                },
              }),
            ),
            this.notifications.enqueueEmailBatch(
              admins.map((admin) => ({
                type: EmailJobType.CAMPAIGN_CLOSED,
                to: admin.email,
                payload: {
                  name: admin.firstName ?? 'Admin',
                  campaignTitle: original.title,
                  reason: closeReason,
                  dashboardUrl: adminDashboardUrl,
                },
              })),
            ),
          ]);
        }
        break;
      }
    }
  }
}
