import { randomBytes } from 'crypto';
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
  'UNDER_REVIEW->LIVE',
  'DRAFT->LIVE',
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

    // Provision a persistent Paystack Dedicated Virtual Account the first time a campaign
    // goes LIVE, same rationale as the subaccount above — external API call outside the
    // Prisma transaction, guarded by !campaign.donationAccountNumber so it retries cleanly
    // on the next approval attempt if the DB transaction below fails. A campaign resuming
    // from PAUSED also needs a fresh account, since its old one was deactivated below.
    let donationAccount: DonationAccountResult | undefined;
    if (
      targetStatus === CampaignStatus.LIVE &&
      (!campaign.donationAccountNumber || campaign.status === CampaignStatus.PAUSED)
    ) {
      donationAccount = await this.provisionDonationAccount(
        campaign,
        subaccountCode ?? campaign.subaccountCode ?? undefined,
      );
    }

    // Deactivate the Paystack Dedicated Virtual Account whenever a campaign stops
    // accepting donations (paused, completed, or archived) — the NUBAN is a real bank
    // account that keeps forwarding transfers regardless of what the app displays, so it
    // must be unassigned on Paystack's side too. Existing donationAccount* fields are left
    // in the DB so any donation already in flight can still be reconciled; a fresh account
    // is provisioned automatically above if the campaign is later resumed from PAUSED.
    if (
      (targetStatus === CampaignStatus.PAUSED ||
        targetStatus === CampaignStatus.COMPLETED ||
        targetStatus === CampaignStatus.ARCHIVED) &&
      campaign.donationAccountId
    ) {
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

  async resume(campaignId: string, actorId: string, note?: string): Promise<Campaign> {
    return this.transitionStatus(campaignId, actorId, CampaignStatus.LIVE, { note });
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
      this.redis.del('platform:stats'),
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
