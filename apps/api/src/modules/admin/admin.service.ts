import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CampaignStatus,
  PaymentGateway,
  DonationStatus,
  DonorVisibility,
  NotificationType,
  Prisma,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createId } from '@paralleldrive/cuid2';
import { recordReachedMilestones } from '../../common/utils/milestone.util';
import { checkAndNotifyCampaignTargetReached } from '../../common/utils/campaign-alerts.util';
import { resolveActiveRamadanSeasonId } from '../../common/utils/ramadan-attribution.util';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { CampaignVerificationService } from '../campaign-verification/campaign-verification.service';
import { AuthService } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { sanitizeHtml } from '../../common/utils/sanitize.util';
import { generateSecureToken } from '../../common/utils/crypto.util';
import { EmailJobType, UserRole, JwtPayload } from '@infaq/types';
import { InviteAdminDto } from './dto/invite-admin.dto';
import { QueryUsersDto } from './dto/query-users.dto';
import { PaystackService } from '../payments/paystack.service';
import { calculateNetAmount } from '../../common/utils/money.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditCategory } from '@prisma/client';

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly verificationService: CampaignVerificationService,
    private readonly authService: AuthService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly paystack: PaystackService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── Dashboard Stats ────────────────────────────────────────────────────────

  async getDashboardStats() {
    const cacheKey = 'admin:dashboard:stats';
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [
      pendingReviewCount,
      liveCampaignCount,
      totalRaised,
      pendingWithdrawals,
      newUsersLast24h,
      newCampaignsLast24h,
    ] = await this.prisma.$transaction([
      this.prisma.campaign.count({ where: { status: 'PENDING_REVIEW', deletedAt: null } }),
      this.prisma.campaign.count({ where: { status: 'LIVE', deletedAt: null } }),
      // Excludes PaymentGateway.MANUAL admin adjustments — this platform-wide figure should
      // reflect real money collected through Paystack, matching getPlatformStats().
      this.prisma.donation.aggregate({
        where: { status: 'SUCCESSFUL', paymentGateway: PaymentGateway.PAYSTACK },
        _sum: { amountKobo: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: { status: 'PENDING' },
        _sum: { amountKobo: true },
        _count: true,
      }),
      // Signup/campaign volume in the last 24h — a burst here is the first sign of a
      // scripted attack; cross-reference with /admin/audit-logs (category=AUTH, action=
      // AUTH_REGISTER or category=CAMPAIGN, action=CAMPAIGN_CREATED) to see IPs/timing.
      this.prisma.user.count({ where: { createdAt: { gte: last24h } } }),
      this.prisma.campaign.count({ where: { createdAt: { gte: last24h }, deletedAt: null } }),
    ]);

    const stats = {
      pendingReviewCount,
      liveCampaignCount,
      totalRaisedKobo: (totalRaised._sum.amountKobo ?? 0n).toString(),
      pendingWithdrawalsCount: pendingWithdrawals._count,
      pendingWithdrawalsAmountKobo: (pendingWithdrawals._sum.amountKobo ?? 0n).toString(),
      newUsersLast24h,
      newCampaignsLast24h,
    };

    await this.redis.setJson(cacheKey, stats, 60);
    return stats;
  }

  // ── Recent donations ───────────────────────────────────────────────────────

  async getRecentDonations() {
    return this.prisma.donation.findMany({
      where: { status: 'SUCCESSFUL' },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: {
        campaign: { select: { id: true, title: true, slug: true } },
      },
    });
  }

  async listAllDonations(page = 1, limit = 20, search?: string) {
    const { skip, take } = paginate(page, limit);
    const trimmedSearch = search?.trim();
    const where: Prisma.DonationWhereInput = {
      status: 'SUCCESSFUL',
      ...(trimmedSearch && {
        OR: [
          { donorName: { contains: trimmedSearch, mode: 'insensitive' } },
          { donorEmail: { contains: trimmedSearch, mode: 'insensitive' } },
          { gatewayReference: { contains: trimmedSearch, mode: 'insensitive' } },
          { campaign: { title: { contains: trimmedSearch, mode: 'insensitive' } } },
        ],
      }),
    };

    const [donations, total] = await this.prisma.$transaction([
      this.prisma.donation.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          campaign: { select: { id: true, title: true, slug: true } },
        },
      }),
      this.prisma.donation.count({ where }),
    ]);

    return buildPaginatedResponse(donations, total, page, limit);
  }

  // ── Admin campaign actions ─────────────────────────────────────────────────

  async pauseCampaign(campaignId: string, adminId: string, note?: string) {
    return this.verificationService.pause(campaignId, adminId, note);
  }

  async resumeCampaign(campaignId: string, adminId: string, note?: string) {
    return this.verificationService.resume(campaignId, adminId, note);
  }

  async archiveCampaign(campaignId: string, adminId: string, note?: string) {
    return this.verificationService.archive(campaignId, adminId, note);
  }

  async publishAdminCampaign(campaignId: string, adminId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, source: 'ADMIN', deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Admin-created campaign not found');
    return this.verificationService.approve(campaignId, adminId, 'Admin-direct publish');
  }

  // ── Donation account (Dedicated Virtual Account) ───────────────────────────

  async provisionDonationAccount(campaignId: string, actor: JwtPayload, clientInfo?: ClientInfo) {
    return this.verificationService.provisionDonationAccountForCampaign(
      campaignId,
      actor,
      clientInfo,
    );
  }

  async regenerateDonationAccount(
    campaignId: string,
    reason: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    return this.verificationService.regenerateDonationAccount(
      campaignId,
      reason,
      actor,
      clientInfo,
    );
  }

  async setDonationAccountDisplayName(
    campaignId: string,
    displayName: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    return this.verificationService.setDonationAccountDisplayName(
      campaignId,
      displayName,
      actor,
      clientInfo,
    );
  }

  async reprovisionPaymentAccounts(
    campaignId: string,
    reason: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    return this.verificationService.reprovisionPaymentAccounts(
      campaignId,
      actor,
      reason,
      clientInfo,
    );
  }

  // ── Bulk payment account reprovisioning (SUPER_ADMIN only) ─────────────────
  // Re-creates the Paystack subaccount + donation account for LIVE campaigns whose existing
  // codes were provisioned under API keys that are no longer valid (e.g. after switching
  // Paystack accounts). Runs per-campaign sequentially so one failure (e.g. a missing bank
  // detail) doesn't block the rest of the batch — same pattern as bulkHardDeleteCampaigns.
  async bulkReprovisionPaymentAccounts(
    campaignIds: string[] | undefined,
    reason: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const targetIds = campaignIds?.length
      ? Array.from(new Set(campaignIds))
      : (
          await this.prisma.campaign.findMany({
            where: { status: 'LIVE', deletedAt: null, subaccountCode: { not: null } },
            select: { id: true },
          })
        ).map((c) => c.id);

    const results: { campaignId: string; reprovisioned: boolean; error?: string }[] = [];

    for (const campaignId of targetIds) {
      try {
        await this.verificationService.reprovisionPaymentAccounts(
          campaignId,
          actor,
          reason,
          clientInfo,
        );
        results.push({ campaignId, reprovisioned: true });
      } catch (err) {
        results.push({
          campaignId,
          reprovisioned: false,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      }
    }

    const reprovisionedCount = results.filter((r) => r.reprovisioned).length;
    const failedCount = targetIds.length - reprovisionedCount;

    this.logger.warn(
      `Bulk payment account reprovision by ${actor.email}: ${reprovisionedCount}/${targetIds.length} succeeded. Reason: ${reason}`,
    );

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_PAYMENT_ACCOUNTS_BULK_REPROVISIONED,
      targetType: 'Campaign',
      description: `Bulk-reprovisioned payment accounts for ${reprovisionedCount}/${targetIds.length} campaigns: ${reason}`,
      metadata: { campaignIds: targetIds, reprovisionedCount, failedCount, reason },
      ...clientInfo,
    });

    return { total: targetIds.length, reprovisionedCount, failedCount, results };
  }

  // ── Hard delete (SUPER_ADMIN only) ─────────────────────────────────────────
  // Permanently removes a campaign row and its non-financial children.
  // Blocked outright if any donation/withdrawal/recurring-plan history exists —
  // real money history must never be destroyed; use archive() for those instead.

  async hardDeleteCampaign(
    campaignId: string,
    reason: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    await this.prisma.$transaction(async (tx) => {
      const [donationCount, withdrawalCount, recurringPlanCount] = await Promise.all([
        tx.donation.count({ where: { campaignId } }),
        tx.withdrawal.count({ where: { campaignId } }),
        tx.recurringPlan.count({ where: { campaignId } }),
      ]);
      if (donationCount > 0 || withdrawalCount > 0 || recurringPlanCount > 0) {
        throw new ConflictException(
          'Cannot hard-delete a campaign with donation, withdrawal, or recurring-plan history. Use archive instead to preserve financial records.',
        );
      }

      await tx.campaignReviewLog.deleteMany({ where: { campaignId } });
      await tx.notificationPreference.deleteMany({ where: { campaignId } });
      await tx.campaignDocument.deleteMany({ where: { campaignId } });
      await tx.campaignMilestone.deleteMany({ where: { campaignId } });
      await tx.campaignUpdate.deleteMany({ where: { campaignId } });
      await tx.campaignBankDetail.deleteMany({ where: { campaignId } });
      // RESTRICT foreign key — without this every organisation campaign failed to delete.
      await tx.campaignOrganizationDetail.deleteMany({ where: { campaignId } });
      await tx.campaign.delete({ where: { id: campaignId } });
    });

    // The campaign's bank transfer account is a real NUBAN on Paystack. Left active, any
    // transfer into it would arrive for a customer code that no longer maps to a campaign
    // and be silently dropped by the webhook. Done after the delete commits so a blocked
    // delete never leaves a surviving campaign without its account.
    if (campaign.donationAccountId) {
      try {
        await this.paystack.deactivateDedicatedAccount(campaign.donationAccountId);
      } catch (err) {
        this.logger.error(
          `Hard-deleted campaign ${campaignId} but failed to deactivate its donation account ` +
            `${campaign.donationAccountId} — deactivate it manually in the Paystack dashboard: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    await this.redis.del(`campaign:stats:${campaign.slug}`);
    await this.redis.delPattern('campaign:list:*');
    await this.redis.del('platform:stats');
    await this.redis.del('admin:dashboard:stats');

    this.logger.warn(
      `Campaign "${campaign.title}" (${campaign.slug}) hard-deleted by ${actor.email}: ${reason}`,
    );

    await this.notifications.createNotification({
      userId: campaign.createdById,
      type: NotificationType.SYSTEM,
      title: 'Your campaign was deleted',
      body: `An administrator permanently deleted your campaign "${campaign.title}". Reason: ${reason}`,
      metadata: { campaignTitle: campaign.title, reason },
    });

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_HARD_DELETED,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Hard-deleted campaign "${campaign.title}" (${campaign.slug}): ${reason}`,
      metadata: { title: campaign.title, slug: campaign.slug, reason },
      ...clientInfo,
    });

    return { deleted: true, campaignId };
  }

  // ── Bulk hard delete (SUPER_ADMIN only) ────────────────────────────────────
  // Runs hardDeleteCampaign per ID sequentially so one campaign's failure (e.g.
  // donation history, bad ID) doesn't roll back or block the rest of the batch.

  async bulkHardDeleteCampaigns(
    campaignIds: string[],
    reason: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const uniqueIds = Array.from(new Set(campaignIds));
    const results: { campaignId: string; deleted: boolean; error?: string }[] = [];

    for (const campaignId of uniqueIds) {
      try {
        await this.hardDeleteCampaign(campaignId, reason, actor, clientInfo);
        results.push({ campaignId, deleted: true });
      } catch (err) {
        results.push({
          campaignId,
          deleted: false,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
      }
    }

    const deletedCount = results.filter((r) => r.deleted).length;
    const failedCount = uniqueIds.length - deletedCount;

    this.logger.warn(
      `Bulk campaign delete by ${actor.email}: ${deletedCount}/${uniqueIds.length} deleted. Reason: ${reason}`,
    );

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_BULK_HARD_DELETED,
      targetType: 'Campaign',
      description: `Bulk-deleted ${deletedCount}/${uniqueIds.length} campaigns: ${reason}`,
      metadata: { campaignIds: uniqueIds, deletedCount, failedCount, reason },
      ...clientInfo,
    });

    return { total: uniqueIds.length, deletedCount, failedCount, results };
  }

  // ── Campaign donations list ───────────────────────────────────────────────

  async getCampaignDonations(campaignId: string) {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId, deletedAt: null },
      select: { id: true, slug: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const donations = await this.prisma.donation.findMany({
      where: { campaignId, status: DonationStatus.SUCCESSFUL },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        donorName: true,
        donorEmail: true,
        amountKobo: true,
        paymentGateway: true,
        gatewayReference: true,
        message: true,
        visibility: true,
        createdAt: true,
      },
    });

    return donations.map((d) => ({
      ...d,
      amountKobo: d.amountKobo.toString(),
    }));
  }

  async deleteManualDonation(donationId: string, actor: JwtPayload, clientInfo?: ClientInfo) {
    const donation = await this.prisma.donation.findUnique({ where: { id: donationId } });
    if (!donation) throw new NotFoundException('Donation not found');

    if (donation.paymentGateway !== PaymentGateway.MANUAL) {
      throw new BadRequestException(
        'Only MANUAL adjustment records can be deleted. Real Paystack donations must not be removed.',
      );
    }

    await this.prisma.donation.delete({ where: { id: donationId } });

    await this.invalidateCampaignStatsCache(donation.campaignId);
    await this.redis.del('platform:stats');
    await this.redis.del('admin:dashboard:stats');

    this.logger.log(`Manual donation ${donationId} deleted (ref: ${donation.gatewayReference})`);

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.DONATION,
      action: AUDIT_ACTIONS.DONATION_MANUAL_DELETED,
      targetType: 'Donation',
      targetId: donationId,
      description: `Deleted manual donation record ${donation.gatewayReference} on campaign ${donation.campaignId}`,
      metadata: {
        amountKobo: donation.amountKobo.toString(),
        gatewayReference: donation.gatewayReference,
      },
      ...clientInfo,
    });

    return { deleted: true, donationId, gatewayReference: donation.gatewayReference };
  }

  // ── Donor CSV export ───────────────────────────────────────────────────────

  async exportDonorsCSV(campaignId: string): Promise<string> {
    const donations = await this.prisma.donation.findMany({
      where: { campaignId, status: 'SUCCESSFUL' },
      orderBy: { createdAt: 'desc' },
    });

    const headers = [
      'id',
      'donorName',
      'donorEmail',
      'amountKobo',
      'currency',
      'createdAt',
      'reference',
    ];
    const rows = donations.map((d: (typeof donations)[number]) => [
      d.id,
      d.visibility === 'ANONYMOUS' ? 'Anonymous' : (d.donorName ?? ''),
      d.visibility === 'ANONYMOUS' ? '' : (d.donorEmail ?? ''),
      d.amountKobo.toString(),
      d.currency,
      d.createdAt.toISOString(),
      d.gatewayReference,
    ]);

    const csv = [headers.join(','), ...rows.map((r: string[]) => r.map(toCsvCell).join(','))].join(
      '\n',
    );
    return csv;
  }

  // ── Post campaign update (admin direct — immediately published) ───────────

  async postCampaignUpdate(
    campaignId: string,
    adminId: string,
    data: { title: string; body: string; imageUrl?: string },
  ) {
    const update = await this.prisma.campaignUpdate.create({
      data: {
        campaignId,
        title: data.title,
        body: sanitizeHtml(data.body),
        imageUrl: data.imageUrl,
        postedById: adminId,
        status: 'PUBLISHED',
      },
    });

    await this.notifyDonorsOfUpdate(campaignId, update.title);
    return update;
  }

  // ── Campaign update approval queue ────────────────────────────────────────

  async getPendingUpdates(page = 1, limit = 20) {
    const { skip, take } = paginate(page, limit);
    const where = { status: 'PENDING' as const };

    const [updates, total] = await this.prisma.$transaction([
      this.prisma.campaignUpdate.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip,
        take,
        include: {
          campaign: { select: { id: true, title: true, slug: true, status: true } },
        },
      }),
      this.prisma.campaignUpdate.count({ where }),
    ]);

    return buildPaginatedResponse(updates, total, page, limit);
  }

  async approveUpdate(updateId: string, _adminId: string) {
    const update = await this.prisma.campaignUpdate.findUnique({
      where: { id: updateId },
      include: { campaign: { select: { id: true, title: true, slug: true } } },
    });
    if (!update) throw new NotFoundException('Campaign update not found');
    if (update.status !== 'PENDING') {
      throw new BadRequestException(`Update is already ${update.status}`);
    }

    const published = await this.prisma.campaignUpdate.update({
      where: { id: updateId },
      data: { status: 'PUBLISHED' },
    });

    await this.notifyDonorsOfUpdate(update.campaignId, update.title);
    return published;
  }

  async rejectUpdate(updateId: string, _adminId: string, reason: string) {
    const update = await this.prisma.campaignUpdate.findUnique({
      where: { id: updateId },
    });
    if (!update) throw new NotFoundException('Campaign update not found');
    if (update.status !== 'PENDING') {
      throw new BadRequestException(`Update is already ${update.status}`);
    }

    const rejected = await this.prisma.campaignUpdate.update({
      where: { id: updateId },
      data: { status: 'REJECTED', rejectionReason: reason },
    });

    // Notify the campaigner
    const campaigner = await this.prisma.user.findUnique({ where: { id: update.postedById } });
    if (campaigner) {
      await this.notifications.enqueueEmail({
        type: EmailJobType.CAMPAIGN_UPDATE,
        to: campaigner.email,
        payload: {
          name: campaigner.firstName ?? 'Campaigner',
          updateTitle: update.title,
          reason,
          isRejection: true,
        },
      });
    }

    return rejected;
  }

  // The campaign stats cache (campaigns.service.ts findBySlug) is keyed by SLUG, since that's
  // the lookup param for GET /campaigns/:slug — callers here only ever have the campaign ID, so
  // resolve the slug before invalidating instead of deleting a key that was never cached.
  // Called wherever a campaign's raised total changes (reconciliation, imports, manual
  // adjustments) — also records any milestones the new total has crossed.
  private async invalidateCampaignStatsCache(campaignId: string): Promise<void> {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { slug: true },
    });
    if (campaign) {
      await this.redis.del(`campaign:stats:${campaign.slug}`);
    }
    await this.redis.del('ramadan:stats');
    await this.redis.del('ramadan:active');
    await recordReachedMilestones(this.prisma, campaignId);
    await checkAndNotifyCampaignTargetReached(
      this.prisma,
      this.notifications,
      campaignId,
      this.config.get<string>('APP_URL', 'https://infaq.ng'),
    );
  }

  // Recipients are this campaign's own signed-in donors plus anyone who explicitly followed
  // it, filtered by their CAMPAIGN_UPDATE preference — a per-campaign preference overrides
  // the global one, and no preference at all means the default (enabled). Previously the
  // global preference alone qualified a user, so every user who had opened their settings
  // got every campaign's updates, and a per-campaign opt-out was overridden by the global row.
  private async notifyDonorsOfUpdate(campaignId: string, updateTitle: string): Promise<void> {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
      select: { title: true, slug: true },
    });
    if (!campaign) return;

    const donorRows = await this.prisma.donation.findMany({
      where: { campaignId, status: DonationStatus.SUCCESSFUL, donorId: { not: null } },
      select: { donorId: true },
      distinct: ['donorId'],
    });
    const donorIds = donorRows.map((d) => d.donorId as string);

    const prefs = await this.prisma.notificationPreference.findMany({
      where: {
        type: 'CAMPAIGN_UPDATE',
        OR: [{ campaignId }, { campaignId: null, userId: { in: donorIds } }],
      },
      select: { userId: true, campaignId: true, enabled: true },
    });

    const campaignPref = new Map<string, boolean>();
    const globalPref = new Map<string, boolean>();
    for (const p of prefs) {
      (p.campaignId ? campaignPref : globalPref).set(p.userId, p.enabled);
    }

    const candidates = new Set([...donorIds, ...campaignPref.keys()]);
    const recipientIds = [...candidates].filter(
      (id) => campaignPref.get(id) ?? globalPref.get(id) ?? true,
    );

    const [donors, optedOutUsers, guestRows] = await Promise.all([
      recipientIds.length > 0
        ? this.prisma.user.findMany({
            where: { id: { in: recipientIds }, deletedAt: null },
            select: { id: true, email: true, firstName: true },
          })
        : Promise.resolve([]),
      // Also gather opted-out registered emails so a user who opted out isn't emailed via a guest donation
      candidates.size > recipientIds.length
        ? this.prisma.user.findMany({
            where: {
              id: { in: [...candidates].filter((id) => !recipientIds.includes(id)) },
            },
            select: { email: true },
          })
        : Promise.resolve([]),
      this.prisma.donation.findMany({
        where: {
          campaignId,
          status: DonationStatus.SUCCESSFUL,
          donorEmail: { not: null },
        },
        select: { donorEmail: true, donorName: true },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const suppressed = (await this.notifications.getSuppressedEmailSet?.()) ?? new Set<string>();
    const seenEmails = new Set<string>([
      ...optedOutUsers.map((u) => u.email.trim().toLowerCase()),
      ...suppressed,
    ]);
    const campaignUrl = `${this.config.get('APP_URL')}/campaigns/${campaign.slug}`;
    const jobs: Array<{
      type: EmailJobType;
      to: string;
      payload: Record<string, unknown>;
    }> = [];

    for (const d of donors) {
      const normalized = d.email.trim().toLowerCase();
      if (seenEmails.has(normalized)) continue;
      seenEmails.add(normalized);
      jobs.push({
        type: EmailJobType.CAMPAIGN_UPDATE,
        to: d.email,
        payload: {
          name: d.firstName ?? 'Donor',
          campaignTitle: campaign.title,
          updateTitle,
          campaignUrl,
          unsubscribeUrl: this.notifications.buildUnsubscribeUrl?.(d.email),
        },
      });
    }

    for (const g of guestRows ?? []) {
      const rawEmail = g.donorEmail?.trim();
      if (!rawEmail) continue;
      const normalized = rawEmail.toLowerCase();
      if (seenEmails.has(normalized)) continue;
      seenEmails.add(normalized);
      jobs.push({
        type: EmailJobType.CAMPAIGN_UPDATE,
        to: rawEmail,
        payload: {
          name: g.donorName?.trim() || 'Donor',
          campaignTitle: campaign.title,
          updateTitle,
          campaignUrl,
          unsubscribeUrl: this.notifications.buildUnsubscribeUrl?.(rawEmail),
        },
      });
    }

    if (jobs.length === 0) return;
    for (let i = 0; i < jobs.length; i += 1000) {
      await this.notifications.enqueueEmailBatch(jobs.slice(i, i + 1000));
    }
  }

  // ── SUPER_ADMIN: force-invalidate all sessions for a user ─────────────────

  async invalidateUserSessions(
    targetUserId: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<void> {
    if (actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only SUPER_ADMIN can remotely invalidate sessions');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new NotFoundException('User not found');

    await this.authService.invalidateAllUserTokens(targetUserId);

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_SESSIONS_INVALIDATED,
      targetType: 'User',
      targetId: targetUserId,
      description: `Force-invalidated all sessions for ${target.email}`,
      ...clientInfo,
    });
  }

  // ── SUPER_ADMIN: reset MFA for an admin who is locked out ────────────────

  async resetAdminMfa(
    targetUserId: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<void> {
    if (actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only SUPER_ADMIN can reset admin MFA');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new NotFoundException('User not found');
    if (target.role === UserRole.DONOR) {
      throw new BadRequestException('MFA reset only applies to admin accounts');
    }

    await this.prisma.user.update({
      where: { id: targetUserId },
      data: { mfaEnabled: false, mfaSecret: null },
    });

    this.logger.warn(`MFA reset for user ${targetUserId} by SUPER_ADMIN actor`);

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_MFA_RESET,
      targetType: 'User',
      targetId: targetUserId,
      description: `Reset MFA for admin ${target.email}`,
      ...clientInfo,
    });
  }

  // ── SUPER_ADMIN: role change, deactivation, reactivation ──────────────────
  //
  // These are the only mutations that touch User.role/deletedAt, so they're
  // the only places that need to fence out the target's existing tokens.

  private async assertNotLastSuperAdmin(excludeUserId: string): Promise<void> {
    const remaining = await this.prisma.user.count({
      where: { role: UserRole.SUPER_ADMIN, deletedAt: null, id: { not: excludeUserId } },
    });
    if (remaining === 0) {
      throw new BadRequestException('Cannot remove the last active SUPER_ADMIN');
    }
  }

  async updateUserRole(
    targetUserId: string,
    newRole: UserRole,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<void> {
    if (actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only SUPER_ADMIN can change a user role');
    }
    if (targetUserId === actor.sub) {
      throw new BadRequestException('Cannot change your own role');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new NotFoundException('User not found');
    if (target.role === newRole) {
      throw new BadRequestException(`User already has role ${newRole}`);
    }
    if (target.role === UserRole.SUPER_ADMIN) {
      await this.assertNotLastSuperAdmin(targetUserId);
    }

    await this.prisma.user.update({ where: { id: targetUserId }, data: { role: newRole } });
    await this.authService.invalidateAllUserTokens(targetUserId);

    // In-app notification — the target sees it in their bell on next login
    // (they are force-logged-out above, so the fresh session picks it up).
    await this.notifications.createNotification({
      userId: targetUserId,
      type: NotificationType.SYSTEM,
      title: 'Your account role has changed',
      body: `An administrator changed your account role from ${target.role} to ${newRole}. You were signed out — please log in again.`,
      metadata: { previousRole: target.role, newRole },
    });

    this.logger.warn(
      `Role of ${target.email} changed from ${target.role} to ${newRole} by SUPER_ADMIN actor`,
    );

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_ROLE_CHANGED,
      targetType: 'User',
      targetId: targetUserId,
      description: `Changed role of ${target.email} from ${target.role} to ${newRole}`,
      ...clientInfo,
    });
  }

  async updateCampaignerStatus(
    targetUserId: string,
    isCampaigner: boolean,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<void> {
    if (actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only SUPER_ADMIN can change campaigner status');
    }
    if (targetUserId === actor.sub) {
      throw new BadRequestException('Cannot change your own campaigner status');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new NotFoundException('User not found');
    if (target.isCampaigner === isCampaigner) {
      throw new BadRequestException(
        `User is already ${isCampaigner ? 'a campaigner' : 'not a campaigner'}`,
      );
    }

    // Deliberately does NOT touch campaignerTier: a granted campaigner starts at
    // (or keeps) their current KYC tier, so the KYC gate for withdrawals stays intact.
    await this.prisma.user.update({ where: { id: targetUserId }, data: { isCampaigner } });
    // isCampaigner is embedded in the JWT, so force re-login to refresh it —
    // on next login the frontend routes them to the campaigner dashboard.
    await this.authService.invalidateAllUserTokens(targetUserId);

    await this.notifications.createNotification({
      userId: targetUserId,
      type: NotificationType.SYSTEM,
      title: isCampaigner ? 'Campaigner access granted' : 'Campaigner access revoked',
      body: isCampaigner
        ? 'An administrator granted you campaigner access. You were signed out — log in again to use your campaigner dashboard. Complete KYC verification to enable withdrawals.'
        : 'An administrator revoked your campaigner access. You were signed out — please log in again.',
      metadata: { isCampaigner },
    });

    this.logger.warn(
      `Campaigner access ${isCampaigner ? 'granted to' : 'revoked from'} ${target.email} by SUPER_ADMIN actor`,
    );

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_CAMPAIGNER_STATUS_CHANGED,
      targetType: 'User',
      targetId: targetUserId,
      description: `${isCampaigner ? 'Granted' : 'Revoked'} campaigner access for ${target.email}`,
      ...clientInfo,
    });
  }

  async deactivateUser(
    targetUserId: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<void> {
    if (actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only SUPER_ADMIN can deactivate a user');
    }
    if (targetUserId === actor.sub) {
      throw new BadRequestException('Cannot deactivate your own account');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new NotFoundException('User not found');
    if (target.deletedAt) throw new BadRequestException('User is already deactivated');
    if (target.role === UserRole.SUPER_ADMIN) {
      await this.assertNotLastSuperAdmin(targetUserId);
    }

    await this.prisma.user.update({
      where: { id: targetUserId },
      data: { deletedAt: new Date() },
    });
    await this.authService.invalidateAllUserTokens(targetUserId);

    this.logger.warn(`User ${target.email} deactivated by SUPER_ADMIN actor`);

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_USER_DEACTIVATED,
      targetType: 'User',
      targetId: targetUserId,
      description: `Deactivated user ${target.email}`,
      ...clientInfo,
    });
  }

  async reactivateUser(
    targetUserId: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<void> {
    if (actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only SUPER_ADMIN can reactivate a user');
    }
    const target = await this.prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target) throw new NotFoundException('User not found');
    if (!target.deletedAt) throw new BadRequestException('User is not deactivated');

    await this.prisma.user.update({ where: { id: targetUserId }, data: { deletedAt: null } });

    this.logger.warn(`User ${target.email} reactivated by SUPER_ADMIN actor`);

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_USER_REACTIVATED,
      targetType: 'User',
      targetId: targetUserId,
      description: `Reactivated user ${target.email}`,
      ...clientInfo,
    });
  }

  // ── User directory (list & detail) ────────────────────────────────────────
  //
  // Read-only views for ADMIN + SUPER_ADMIN. Field selection is explicit
  // (never a Prisma `omit`/spread) so newly added sensitive columns — e.g. a
  // future MFA backup-code field — don't leak into the response by accident.

  private readonly userListSelect = {
    id: true,
    email: true,
    role: true,
    firstName: true,
    lastName: true,
    phone: true,
    avatarUrl: true,
    isCampaigner: true,
    campaignerTier: true,
    emailVerified: true,
    mfaEnabled: true,
    lastLoginAt: true,
    createdAt: true,
    deletedAt: true,
    _count: { select: { campaignsOwned: true, donations: true } },
  } satisfies Prisma.UserSelect;

  async listUsers(query: QueryUsersDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);

    const search = query.search?.trim();
    const where: Prisma.UserWhereInput = {
      ...(query.includeDeleted ? {} : { deletedAt: null }),
      ...(query.role && { role: query.role }),
      ...(query.campaignerTier && { campaignerTier: query.campaignerTier }),
      ...(typeof query.isCampaigner === 'boolean' && { isCampaigner: query.isCampaigner }),
      ...(search && {
        OR: [
          { email: { contains: search, mode: 'insensitive' } },
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { phone: { contains: search, mode: 'insensitive' } },
        ],
      }),
    };

    const [users, total] = await this.prisma.$transaction([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: this.userListSelect,
      }),
      this.prisma.user.count({ where }),
    ]);

    return buildPaginatedResponse(users, total, page, limit);
  }

  async getUserById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        role: true,
        firstName: true,
        lastName: true,
        phone: true,
        avatarUrl: true,
        bio: true,
        dateOfBirth: true,
        gender: true,
        country: true,
        city: true,
        isCampaigner: true,
        campaignerTier: true,
        emailVerified: true,
        mfaEnabled: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
        deletedAt: true,
        _count: {
          select: {
            campaignsOwned: true,
            donations: true,
            kycSubmissions: true,
            supportTickets: true,
          },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  // ── Get single campaign by ID (admin view) ────────────────────────────────

  async getCampaignById(id: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id, deletedAt: null },
      include: {
        createdBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        documents: true,
        bankDetails: true,
        organizationDetail: true,
        _count: { select: { donations: { where: { status: 'SUCCESSFUL' } } } },
      },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const totalRaised = await this.prisma.donation.aggregate({
      where: { campaignId: campaign.id, status: 'SUCCESSFUL' },
      _sum: { amountKobo: true },
    });

    return { ...campaign, amountRaisedKobo: (totalRaised._sum.amountKobo ?? 0n).toString() };
  }

  // ── List all campaigns (admin view) ───────────────────────────────────────

  async listAllCampaigns(page = 1, limit = 20, status?: CampaignStatus, search?: string) {
    const { skip, take } = paginate(page, limit);
    const trimmedSearch = search?.trim();
    const where: Prisma.CampaignWhereInput = {
      ...(status && { status }),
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
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          createdBy: { select: { id: true, email: true, firstName: true } },
          organizationDetail: true,
          _count: { select: { donations: { where: { status: 'SUCCESSFUL' } } } },
        },
      }),
      this.prisma.campaign.count({ where }),
    ]);

    const campaignIds = campaigns.map((c) => c.id);
    const raisedTotals = await this.prisma.donation.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaignIds }, status: 'SUCCESSFUL' },
      _sum: { amountKobo: true },
    });
    const raisedMap = Object.fromEntries(
      raisedTotals.map((r) => [r.campaignId, (r._sum.amountKobo ?? 0n).toString()]),
    );

    const enriched = campaigns.map((c) => ({
      ...c,
      amountRaisedKobo: raisedMap[c.id] ?? '0',
    }));

    return buildPaginatedResponse(enriched, total, page, limit);
  }

  // ── Raised-amount adjustment ──────────────────────────────────────────────

  async adjustRaisedAmount(
    campaignId: string,
    amountNaira: number,
    reason: string,
    actorId: string,
    clientInfo?: ClientInfo,
  ) {
    if (amountNaira === 0) throw new BadRequestException('Adjustment amount must not be zero');

    const [campaign, actor] = await Promise.all([
      this.prisma.campaign.findUnique({ where: { id: campaignId, deletedAt: null } }),
      this.prisma.user.findUnique({
        where: { id: actorId },
        select: { firstName: true, lastName: true, email: true, role: true },
      }),
    ]);
    if (!campaign) throw new NotFoundException('Campaign not found');

    const adminName = actor ? `${actor.firstName} ${actor.lastName} (Admin)` : 'Admin Adjustment';

    const amountKobo = BigInt(Math.round(amountNaira * 100));

    const ramadanSeasonId = await resolveActiveRamadanSeasonId(this.prisma, campaign.id);

    const donation = await this.prisma.donation.create({
      data: {
        campaignId: campaign.id,
        donorId: null,
        amountKobo,
        netAmountKobo: amountKobo,
        feeCoveredKobo: BigInt(0),
        currency: 'NGN',
        paymentGateway: PaymentGateway.MANUAL,
        // createId, not Date.now(): two adjustments in the same millisecond collided on the
        // unique gatewayReference and failed with a 500.
        gatewayReference: `ADMIN_ADJ_${createId()}`,
        status: DonationStatus.SUCCESSFUL,
        donorName: adminName,
        donorEmail: null,
        message: reason,
        visibility: DonorVisibility.PUBLIC_ALL,
        ...(ramadanSeasonId && { ramadanSeasonId }),
      },
    });

    // Refresh the public campaign page (keyed by slug) and record any milestones crossed.
    await this.invalidateCampaignStatsCache(campaign.id);
    await this.redis.delPattern('campaign:list:*');
    await this.redis.del('platform:stats');
    await this.redis.del('admin:dashboard:stats');

    this.logger.log(
      `Raised adjustment of ${amountNaira >= 0 ? '+' : ''}₦${amountNaira.toLocaleString()} on campaign ${campaign.slug} by admin ${actorId}`,
    );

    await this.auditLogs.log({
      actorId,
      actorEmail: actor?.email ?? undefined,
      actorRole: actor?.role,
      category: AuditCategory.DONATION,
      action: AUDIT_ACTIONS.DONATION_MANUAL_ADJUSTMENT,
      targetType: 'Campaign',
      targetId: campaign.id,
      description: `Adjusted raised amount by ${amountNaira >= 0 ? '+' : ''}₦${amountNaira.toLocaleString()} on campaign "${campaign.title}": ${reason}`,
      metadata: { amountNaira, amountKobo: amountKobo.toString(), reason },
      ...clientInfo,
    });

    return {
      donationId: donation.id,
      campaignId: campaign.id,
      amountNaira,
      amountKobo: amountKobo.toString(),
      reason,
    };
  }

  // ── SUPER_ADMIN: invite a new admin user ──────────────────────────────────

  async inviteAdmin(dto: InviteAdminDto, actor: JwtPayload, clientInfo?: ClientInfo) {
    if (actor.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only SUPER_ADMIN can invite new admin users');
    }

    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) throw new ConflictException('A user with this email already exists');

    // Use a random unusable hash — the invited admin sets their real password via the invite link
    const placeholderHash = await bcrypt.hash(generateSecureToken(32), 12);

    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        firstName: dto.firstName,
        lastName: dto.lastName,
        passwordHash: placeholderHash,
        role: dto.role ?? UserRole.ADMIN,
        emailVerified: new Date(),
        mfaEnabled: false,
      },
    });

    // Reuse the reset-password flow: token stored under reset: prefix, valid 72 h
    const token = generateSecureToken();
    await this.redis.set(`reset:${token}`, user.id, 72 * 3600);

    const appUrl = this.config.get<string>('APP_URL', 'https://infaq.ng');
    await this.notifications.enqueueEmail({
      type: EmailJobType.ADMIN_INVITE,
      to: user.email,
      payload: {
        name: user.firstName ?? user.email,
        email: user.email,
        role: user.role,
        setupUrl: `${appUrl}/reset-password?token=${token}`,
        expiresInHours: 72,
      },
    });

    this.logger.log(`Admin invite sent to ${user.email} (role: ${user.role}) by SUPER_ADMIN`);

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_INVITE_SENT,
      targetType: 'User',
      targetId: user.id,
      description: `Invited ${user.email} as ${user.role}`,
      ...clientInfo,
    });

    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      createdAt: user.createdAt,
    };
  }

  // ── Paystack donation reconciliation ──────────────────────────────────────
  //
  // Fetches every successful Paystack transaction and reconciles it against the
  // Donation table. Handles two cases:
  //   1. PENDING record exists  → mark SUCCESSFUL (missed webhook / verify)
  //   2. No record at all       → create SUCCESSFUL record from Paystack metadata
  //      (campaignId + donationId are stored in transaction metadata at init time)
  //
  // Safe to run multiple times — fully idempotent.

  async reconcilePaystackDonations(dryRun = false, actor?: JwtPayload, clientInfo?: ClientInfo) {
    const stats = { alreadySynced: 0, pendingFixed: 0, newCreated: 0, skipped: 0, total: 0 };
    const skippedRefs: string[] = [];

    let page = 1;
    let pageCount = 1;

    while (page <= pageCount) {
      const { data: txns, meta } = await this.paystack.listTransactions({
        status: 'success',
        perPage: 100,
        page,
      });
      pageCount = meta.pageCount;
      stats.total += txns.length;

      for (const txn of txns) {
        const existing = await this.prisma.donation.findUnique({
          where: { gatewayReference: txn.reference },
        });

        if (existing) {
          if (existing.status === DonationStatus.SUCCESSFUL) {
            stats.alreadySynced++;
            continue;
          }
          // PENDING or FAILED — payment did succeed on Paystack's side
          this.logger.log(`Reconcile: fixing ${existing.status} → SUCCESSFUL (${txn.reference})`);
          if (!dryRun) {
            await this.prisma.donation.update({
              where: { gatewayReference: txn.reference },
              data: { status: DonationStatus.SUCCESSFUL },
            });
            await this.invalidateCampaignStatsCache(existing.campaignId);
            await this.redis.del('platform:stats');
          }
          stats.pendingFixed++;
          continue;
        }

        // No record in our DB — reconstruct from Paystack metadata
        const meta = txn.metadata as { campaignId?: string; coverFee?: boolean };

        // Bank transfers into a campaign's Dedicated Virtual Account never went through
        // /donations/initiate, so they carry no metadata — they're identified by the
        // account's (synthetic) customer, exactly as the webhook does.
        if (!meta?.campaignId && txn.customer.customerCode) {
          const dvaCampaign = await this.prisma.campaign.findUnique({
            where: { donationAccountCustomerCode: txn.customer.customerCode },
            select: { id: true },
          });
          if (dvaCampaign) {
            this.logger.log(
              `Reconcile: creating bank-transfer Donation for ${txn.reference} (campaign: ${dvaCampaign.id})`,
            );
            if (!dryRun) {
              const amountKobo = BigInt(txn.amount);
              await this.prisma.donation.create({
                data: {
                  campaignId: dvaCampaign.id,
                  donorId: null,
                  amountKobo,
                  currency: txn.currency || 'NGN',
                  feeCoveredKobo: 0n,
                  netAmountKobo: amountKobo,
                  paymentGateway: 'PAYSTACK',
                  gatewayReference: txn.reference,
                  status: DonationStatus.SUCCESSFUL,
                  donorName: 'Bank Transfer Donor',
                  // The customer email is the synthetic donation+...@infaq.ng address, not a
                  // donor's — storing it would count as one fake "donor" in platform stats.
                  donorEmail: null,
                  visibility: DonorVisibility.PUBLIC_ALL,
                  createdAt: new Date(txn.createdAt),
                },
              });
              await this.invalidateCampaignStatsCache(dvaCampaign.id);
              await this.redis.del('platform:stats');
            }
            stats.newCreated++;
            continue;
          }
        }

        const campaignId = meta?.campaignId;

        if (!campaignId) {
          this.logger.warn(`Reconcile: no campaignId in metadata for ${txn.reference} — skipping`);
          skippedRefs.push(txn.reference);
          stats.skipped++;
          continue;
        }

        const campaign = await this.prisma.campaign.findUnique({
          where: { id: campaignId },
          select: { id: true },
        });

        if (!campaign) {
          this.logger.warn(
            `Reconcile: campaign ${campaignId} not found for ${txn.reference} — skipping`,
          );
          skippedRefs.push(txn.reference);
          stats.skipped++;
          continue;
        }

        const donor = await this.prisma.user.findUnique({
          where: { email: txn.customer.email },
          select: { id: true },
        });

        const coverFee = meta?.coverFee ?? false;
        const chargedKobo = BigInt(txn.amount);
        const {
          netAmountKobo,
          feeCoveredKobo,
          totalChargedKobo: _,
        } = coverFee
          ? calculateNetAmount(chargedKobo - this.paystackFee(chargedKobo), true)
          : calculateNetAmount(chargedKobo, false);

        this.logger.log(
          `Reconcile: creating Donation for ${txn.reference} (campaign: ${campaignId})`,
        );
        if (!dryRun) {
          await this.prisma.donation.create({
            data: {
              campaignId: campaign.id,
              donorId: donor?.id ?? null,
              amountKobo: chargedKobo,
              currency: txn.currency || 'NGN',
              feeCoveredKobo,
              netAmountKobo,
              paymentGateway: 'PAYSTACK',
              gatewayReference: txn.reference,
              status: DonationStatus.SUCCESSFUL,
              donorEmail: txn.customer.email,
              createdAt: new Date(txn.createdAt),
            },
          });
          await this.invalidateCampaignStatsCache(campaignId);
          await this.redis.del('platform:stats');
        }
        stats.newCreated++;
      }

      page++;
    }

    this.logger.log(`Reconcile complete — ${JSON.stringify(stats)}`);

    if (!dryRun && actor) {
      await this.auditLogs.log({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        category: AuditCategory.DONATION,
        action: AUDIT_ACTIONS.DONATION_RECONCILED,
        description: `Ran Paystack donation reconciliation: ${stats.pendingFixed} fixed, ${stats.newCreated} created, ${stats.skipped} skipped`,
        metadata: stats,
        ...clientInfo,
      });
    }

    return { ...stats, dryRun, skippedReferences: skippedRefs };
  }

  async importHistoricalDonations(
    mappings: { reference: string; campaignId: string }[],
    dryRun = false,
    actor?: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const stats = {
      total: mappings.length,
      willImport: 0,
      alreadyExists: 0,
      campaignNotFound: 0,
      paystackFetchFailed: 0,
    };

    type DonationData = {
      campaignId: string;
      donorId: string | null;
      amountKobo: bigint;
      currency: string;
      feeCoveredKobo: bigint;
      netAmountKobo: bigint;
      gatewayReference: string;
      donorEmail: string;
      paidAt: Date;
    };

    const toCreate: DonationData[] = [];

    for (const { reference, campaignId } of mappings) {
      const existing = await this.prisma.donation.findUnique({
        where: { gatewayReference: reference },
      });
      if (existing) {
        stats.alreadyExists++;
        continue;
      }

      const campaign = await this.prisma.campaign.findUnique({
        where: { id: campaignId },
        select: { id: true },
      });
      if (!campaign) {
        this.logger.warn(`Historical import: campaign ${campaignId} not found for ${reference}`);
        stats.campaignNotFound++;
        continue;
      }

      let txn: Awaited<ReturnType<typeof this.paystack.verifyTransaction>>;
      try {
        txn = await this.paystack.verifyTransaction(reference);
      } catch (err: unknown) {
        this.logger.error(
          `Historical import: could not verify ${reference}: ${err instanceof Error ? err.message : String(err)}`,
        );
        stats.paystackFetchFailed++;
        continue;
      }

      if (txn.status !== 'success') {
        this.logger.warn(`Historical import: ${reference} status is '${txn.status}' — skipping`);
        stats.paystackFetchFailed++;
        continue;
      }

      const donor = await this.prisma.user.findUnique({
        where: { email: txn.customer.email },
        select: { id: true },
      });

      const chargedKobo = BigInt(txn.amount);
      const fee = this.paystackFee(chargedKobo);
      const netAmountKobo = chargedKobo - fee;

      toCreate.push({
        campaignId,
        donorId: donor?.id ?? null,
        amountKobo: chargedKobo,
        currency: txn.currency || 'NGN',
        feeCoveredKobo: 0n,
        netAmountKobo,
        gatewayReference: reference,
        donorEmail: txn.customer.email,
        paidAt: txn.paidAt ? new Date(txn.paidAt) : new Date(),
      });
      stats.willImport++;
    }

    // Find SEED_HISTORICAL bulk records for all campaigns being imported into
    const affectedCampaignIds = [...new Set(toCreate.map((d) => d.campaignId))];
    const seedRecords = await this.prisma.donation.findMany({
      where: {
        campaignId: { in: affectedCampaignIds },
        gatewayReference: { startsWith: 'SEED_HISTORICAL' },
      },
      select: { id: true, campaignId: true, amountKobo: true, gatewayReference: true },
    });

    if (!dryRun && toCreate.length > 0) {
      await this.prisma.$transaction(async (tx) => {
        if (seedRecords.length > 0) {
          await tx.donation.deleteMany({ where: { id: { in: seedRecords.map((s) => s.id) } } });
        }
        for (const d of toCreate) {
          await tx.donation.create({
            data: {
              campaignId: d.campaignId,
              donorId: d.donorId,
              amountKobo: d.amountKobo,
              currency: d.currency,
              feeCoveredKobo: d.feeCoveredKobo,
              netAmountKobo: d.netAmountKobo,
              paymentGateway: PaymentGateway.PAYSTACK,
              gatewayReference: d.gatewayReference,
              status: DonationStatus.SUCCESSFUL,
              donorEmail: d.donorEmail,
              visibility: DonorVisibility.PUBLIC_ALL,
              createdAt: d.paidAt,
            },
          });
        }
      });

      for (const campaignId of affectedCampaignIds) {
        await this.invalidateCampaignStatsCache(campaignId);
      }
      await this.redis.del('platform:stats');
      await this.redis.del('admin:dashboard:stats');
    }

    this.logger.log(
      `Historical donation import ${dryRun ? '(dry run)' : ''}: ${JSON.stringify(stats)}`,
    );

    if (!dryRun && actor) {
      await this.auditLogs.log({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        category: AuditCategory.DONATION,
        action: AUDIT_ACTIONS.DONATION_HISTORICAL_IMPORTED,
        description: `Imported ${stats.willImport} historical Paystack donations`,
        metadata: stats,
        ...clientInfo,
      });
    }

    return {
      dryRun,
      ...stats,
      seedRecordsToRemove: seedRecords.map((s) => ({
        reference: s.gatewayReference,
        amountKobo: s.amountKobo.toString(),
        campaignId: s.campaignId,
      })),
      affectedCampaigns: affectedCampaignIds,
    };
  }

  private paystackFee(totalChargedKobo: bigint): bigint {
    // Reverse: totalCharged = amount + fee = amount + (amount * 0.015 + 10000) capped at 20000
    // Approximation for reconstruct: fee = total - (total / 1.015) capped at 20000 kobo
    const cap = 200000n;
    const approxFee = totalChargedKobo - (totalChargedKobo * 1000n) / 1015n;
    return approxFee > cap ? cap : approxFee;
  }
}

// Quotes a CSV cell (doubling embedded quotes, which previously broke the row) and neutralises
// spreadsheet formula injection: donor names come from user input and bank-transfer sender
// names, and a value starting with = + - @ (or tab/CR) would run as a formula in Excel/Sheets.
function toCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}
