import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DonationStatus, RecurringFreq, NotificationType, AuditCategory } from '@prisma/client';
import { createId } from '@paralleldrive/cuid2';

import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaystackService } from '../payments/paystack.service';
import { calculateNetAmount, formatKoboToNaira } from '../../common/utils/money.util';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { generateSecureToken } from '../../common/utils/crypto.util';
import { EmailJobType } from '@infaq/types';
import { InitiateDonationDto } from './dto/initiate-donation.dto';
import {
  buildReceiptPdf,
  buildDonationHistoryPdf,
  DonationHistoryRow,
} from '../../common/utils/pdf.util';
import { UpsertNotificationPreferenceDto } from './dto/notification-preference.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { isCampaignAcceptingDonations } from '../../common/utils/campaign.util';
import { recordReachedMilestones } from '../../common/utils/milestone.util';
import { checkAndNotifyCampaignTargetReached } from '../../common/utils/campaign-alerts.util';
import { resolveActiveRamadanSeasonId } from '../../common/utils/ramadan-attribution.util';

@Injectable()
export class DonationsService {
  private readonly logger = new Logger(DonationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly paystack: PaystackService,
    private readonly config: ConfigService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── Initiate donation ───────────────────────────��─────────────────────────

  async initiate(dto: InitiateDonationDto, donorId: string | null, ip: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: dto.campaignId, deletedAt: null },
      select: {
        id: true,
        title: true,
        status: true,
        endDate: true,
        subaccountCode: true,
      },
    });

    if (!campaign) throw new NotFoundException('Campaign not found');
    if (!isCampaignAcceptingDonations(campaign)) {
      throw new BadRequestException('Campaign is not currently accepting donations');
    }

    if (dto.isRecurring && !donorId) {
      throw new BadRequestException('You must be signed in to set up a recurring donation');
    }

    if (!Number.isInteger(dto.amountKobo) || dto.amountKobo <= 0) {
      throw new BadRequestException('amountKobo must be a positive integer');
    }
    const amountKobo = BigInt(dto.amountKobo);
    const { netAmountKobo, feeCoveredKobo, totalChargedKobo } = calculateNetAmount(
      amountKobo,
      dto.coverFee ?? false,
    );

    const reference = `INF-${createId()}`;

    const ramadanSeasonId = await resolveActiveRamadanSeasonId(this.prisma, campaign.id);

    const donation = await this.prisma.donation.create({
      data: {
        campaignId: campaign.id,
        donorId,
        amountKobo,
        currency: dto.currency ?? 'NGN',
        feeCoveredKobo,
        netAmountKobo,
        paymentGateway: 'PAYSTACK',
        gatewayReference: reference,
        status: DonationStatus.PENDING,
        donorName: dto.donorName,
        donorEmail: dto.donorEmail,
        message: dto.message,
        visibility: dto.visibility ?? 'PUBLIC_ALL',
        isRecurring: dto.isRecurring ?? false,
        ipAddress: ip,
        referralSource: dto.referralSource,
        ...(ramadanSeasonId && { ramadanSeasonId }),
      },
    });

    const donorEmail =
      dto.donorEmail ??
      (donorId
        ? ((await this.prisma.user.findUnique({ where: { id: donorId } }))?.email ?? '')
        : '');

    if (!donorEmail) {
      throw new BadRequestException('donorEmail is required for guest donations');
    }

    // For recurring donations, create a Paystack plan and stash the plan code + frequency
    // in Redis so verify() can create the RecurringPlan after successful payment.
    //
    // We do NOT pass the plan code to initializeTransaction. Paystack auto-creates
    // a subscription when a plan is in the transaction, but that subscription is not
    // immediately queryable (async propagation) and conflicts with explicit creation.
    // Instead, we charge the customer normally to obtain a card authorization, then
    // create the subscription explicitly in verify() using that authorization code.
    if (dto.isRecurring && dto.frequency && donorId) {
      const interval = dto.frequency === RecurringFreq.WEEKLY ? 'weekly' : 'monthly';
      // Use donation.id in the plan name to guarantee uniqueness across retries
      // and prevent Paystack from reusing an old plan for a different donation.
      const plan = await this.paystack.createPlan({
        name: `INF-${donation.id}`,
        amount: Number(totalChargedKobo),
        interval,
      });
      await this.redis.setJson(
        `plan:init:${donation.id}`,
        { planCode: plan.planCode, frequency: dto.frequency },
        86400,
      );
    }

    const { accessCode, authorizationUrl } = await this.paystack.initializeTransaction({
      email: donorEmail,
      amount: Number(totalChargedKobo),
      reference,
      metadata: {
        donationId: donation.id,
        campaignId: campaign.id,
        campaignTitle: campaign.title,
        coverFee: dto.coverFee ?? false,
      },
      // Attach campaign subaccount so Paystack tracks this transaction per campaign.
      // bearer: 'account' means Infaq absorbs Paystack's transaction fee.
      ...(campaign.subaccountCode && {
        subaccount: campaign.subaccountCode,
        bearer: 'account',
      }),
    });

    return {
      donationId: donation.id,
      reference,
      accessCode,
      authorizationUrl,
      amountKobo: amountKobo.toString(),
      feeCoveredKobo: feeCoveredKobo.toString(),
      totalChargedKobo: totalChargedKobo.toString(),
    };
  }

  // ── Verify payment ────────────────────────────────��───────────────────────

  async verify(reference: string) {
    const donation = await this.prisma.donation.findUnique({
      where: { gatewayReference: reference },
    });
    if (!donation) throw new NotFoundException('Donation not found');

    // Idempotent — but fall through for recurring donations that are SUCCESSFUL yet
    // have no linked plan (can happen if a previous verify call failed mid-flight
    // after marking the payment successful but before creating the RecurringPlan).
    const needsPlanRecovery =
      donation.status === DonationStatus.SUCCESSFUL &&
      donation.isRecurring &&
      !donation.recurringPlanId;

    if (donation.status === DonationStatus.SUCCESSFUL && !needsPlanRecovery) {
      return { verified: true, donation };
    }

    const verification = await this.paystack.verifyTransaction(reference);

    if (!needsPlanRecovery) {
      if (verification.status !== 'success') {
        await this.prisma.donation.update({
          where: { id: donation.id },
          data: { status: DonationStatus.FAILED },
        });
        throw new BadRequestException('Payment verification failed');
      }

      // The amount Paystack charged must match what we stored (amountKobo + any fee the
      // donor opted to cover). A mismatch signals a tampered reference or a gateway bug.
      const expectedKobo = Number(donation.amountKobo) + Number(donation.feeCoveredKobo);
      if (verification.amount !== expectedKobo) {
        this.logger.error(
          `Amount mismatch on verify — ref: ${reference}, expected: ${expectedKobo}, got: ${verification.amount}`,
        );
        throw new BadRequestException(
          'Payment amount does not match the expected donation amount. Please contact support.',
        );
      }
    }

    const updated = needsPlanRecovery
      ? donation
      : await this.prisma.donation.update({
          where: { id: donation.id },
          data: { status: DonationStatus.SUCCESSFUL },
        });

    // Invalidate campaign stats cache — keyed by SLUG (the GET /campaigns/:slug lookup key);
    // deleting by campaign ID removed a key that never exists and left the page stale.
    const cachedCampaign = await this.prisma.campaign.findUnique({
      where: { id: donation.campaignId },
      select: { slug: true },
    });
    if (cachedCampaign) await this.redis.del(`campaign:stats:${cachedCampaign.slug}`);
    await this.redis.delPattern(`campaign:list:*`);
    await recordReachedMilestones(this.prisma, donation.campaignId);
    await this.redis.del('platform:stats');
    await this.redis.del('ramadan:stats');
    await this.redis.del('ramadan:active');
    await this.redis.del('admin:dashboard:stats');
    await checkAndNotifyCampaignTargetReached(
      this.prisma,
      this.notifications,
      donation.campaignId,
      this.config.get<string>('APP_URL', 'https://infaq.ng'),
    );

    // Enqueue receipt — parallelise the two lookups instead of chaining them
    const [donorUser, campaign] = await Promise.all([
      donation.donorId
        ? this.prisma.user.findUnique({
            where: { id: donation.donorId },
            select: { email: true },
          })
        : Promise.resolve(null),
      this.prisma.campaign.findUnique({
        where: { id: donation.campaignId },
        select: { title: true, createdById: true },
      }),
    ]);

    // Create RecurringPlan after the first successful payment for recurring donations
    if (donation.isRecurring && donation.donorId) {
      const planInit = await this.redis.getJson<{ planCode: string; frequency: RecurringFreq }>(
        `plan:init:${donation.id}`,
      );
      if (planInit) {
        const customerEmail = donation.donorEmail ?? donorUser?.email;
        if (customerEmail) {
          const nextChargeDate = new Date();
          if (planInit.frequency === RecurringFreq.WEEKLY) {
            nextChargeDate.setDate(nextChargeDate.getDate() + 7);
          } else {
            nextChargeDate.setMonth(nextChargeDate.getMonth() + 1);
          }

          // Create the subscription explicitly using the card authorization from
          // this payment. We do NOT rely on Paystack's plan-in-transaction
          // auto-subscription because it isn't immediately queryable (async
          // propagation) and would cause "already in place" collisions.
          //
          // On retry (donation already SUCCESSFUL but plan not linked), the
          // subscription will already exist, so we fall back to listing it.
          const customerCode = verification.customer.customerCode;
          const subscriptionCode = await this.paystack
            .createSubscription({
              customerEmail,
              planCode: planInit.planCode,
              authorizationCode: verification.authorizationCode,
              startDate: nextChargeDate.toISOString(),
            })
            .then((r) => r.subscriptionCode)
            .catch(async (err: Error) => {
              if (err.message.includes('already in place')) {
                // Retry path: subscription was explicitly created in a prior call,
                // so it IS queryable (unlike auto-created ones).
                return this.paystack.listSubscriptions(
                  customerCode ?? customerEmail,
                  planInit.planCode,
                  customerEmail,
                );
              }
              throw err;
            });

          if (!subscriptionCode) {
            this.logger.error(
              `Could not resolve subscription code for donation ${donation.id} ` +
                `(customerCode=${customerCode}, planCode=${planInit.planCode})`,
            );
            throw new BadRequestException('Could not link recurring plan. Please contact support.');
          }

          const recurringPlan = await this.prisma.recurringPlan.create({
            data: {
              donorId: donation.donorId,
              campaignId: donation.campaignId,
              amountKobo: donation.amountKobo,
              currency: donation.currency,
              frequency: planInit.frequency,
              gatewayPlanId: subscriptionCode,
              nextChargeDate,
            },
          });

          // Link the first donation to its plan
          await this.prisma.donation.update({
            where: { id: donation.id },
            data: { recurringPlanId: recurringPlan.id },
          });

          await this.redis.del(`plan:init:${donation.id}`);
        }
      }
    }

    const email = donation.donorEmail ?? donorUser?.email ?? null;
    if (email) {
      await this.notifications.enqueueEmail({
        type: EmailJobType.DONATION_RECEIPT,
        to: email,
        payload: {
          donorName: donation.donorName ?? 'Generous Donor',
          amountFormatted: formatKoboToNaira(donation.amountKobo),
          campaignTitle: campaign?.title ?? '',
          reference: donation.gatewayReference,
          receiptUrl: `${this.config.get('APP_URL')}/donations/receipt/${donation.id}`,
        },
      });

      await this.prisma.donation.update({
        where: { id: donation.id },
        data: { receiptSentAt: new Date() },
      });
    }

    // Notify campaign owner about the new donation
    if (campaign?.createdById) {
      await this.notifications.createNotification({
        userId: campaign.createdById,
        type: NotificationType.DONATION_RECEIVED,
        title: 'New donation received',
        body: `${donation.donorName ?? 'Someone'} donated ${formatKoboToNaira(donation.amountKobo)} to your campaign "${campaign.title}"`,
        metadata: { campaignId: donation.campaignId, donationId: donation.id },
      });
    }

    return { verified: true, donation: updated };
  }

  // ── Public donation feed ─────────────────────────────────────────────────

  async getDonationFeed(campaignId: string, page = 1, limit = 20) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { id: true, goalAmountKobo: true, currency: true },
    });

    if (!campaign) throw new NotFoundException('Campaign not found');

    const { skip, take } = paginate(page, limit);
    const where = { campaignId, status: DonationStatus.SUCCESSFUL };

    const [donations, total, aggregate, donorCount] = await this.prisma.$transaction([
      this.prisma.donation.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          amountKobo: true,
          currency: true,
          donorName: true,
          message: true,
          visibility: true,
          createdAt: true,
        },
      }),
      this.prisma.donation.count({ where }),
      this.prisma.donation.aggregate({
        where,
        _sum: { amountKobo: true },
      }),
      this.prisma.donation.findMany({
        where,
        select: { donorId: true },
        distinct: ['donorId'],
      }),
    ]);

    const totalRaisedKobo = aggregate._sum.amountKobo ?? 0n;
    const goalAmountKobo = campaign.goalAmountKobo ?? 0n;

    const summary = {
      totalRaisedKobo: totalRaisedKobo.toString(),
      goalAmountKobo: goalAmountKobo.toString(),
      percentFunded: goalAmountKobo > 0n ? Number((totalRaisedKobo * 100n) / goalAmountKobo) : 0,
      donorCount: donorCount.length,
      currency: campaign.currency ?? 'NGN',
    };

    // Apply visibility rules
    const sanitized = donations.map((d) => ({
      ...d,
      amountKobo: d.amountKobo.toString(),
      donorName: d.visibility === 'ANONYMOUS' ? 'Anonymous' : d.donorName,
    }));

    return { summary, ...buildPaginatedResponse(sanitized, total, page, limit) };
  }

  // ── My donation history ───────────────────────────────────────────────────

  async getMyDonations(donorId: string, page = 1, limit = 20) {
    const { skip, take } = paginate(page, limit);
    const where = { donorId, status: DonationStatus.SUCCESSFUL };

    const [donations, total] = await this.prisma.$transaction([
      this.prisma.donation.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: { campaign: { select: { id: true, title: true, slug: true } } },
      }),
      this.prisma.donation.count({ where }),
    ]);

    // Convert BigInt fields to strings for JSON serialization
    const serializedDonations = donations.map((donation) => ({
      ...donation,
      amountKobo: donation.amountKobo.toString(),
      netAmountKobo: donation.netAmountKobo.toString(),
      feeCoveredKobo: donation.feeCoveredKobo.toString(),
    }));

    return buildPaginatedResponse(serializedDonations, total, page, limit);
  }

  // ── My donation stats ─────────────────────────────────────────────────────

  async getMyStats(donorId: string) {
    const [totalDonated, campaignsSupported, activePlans] = await this.prisma.$transaction([
      // Total amount donated (successful donations only)
      this.prisma.donation.aggregate({
        where: { donorId, status: DonationStatus.SUCCESSFUL },
        _sum: { amountKobo: true },
      }),
      // Number of unique campaigns supported
      this.prisma.donation.findMany({
        where: { donorId, status: DonationStatus.SUCCESSFUL },
        select: { campaignId: true },
        distinct: ['campaignId'],
      }),
      // Active recurring plans
      this.prisma.recurringPlan.count({
        where: { donorId, status: 'ACTIVE' },
      }),
    ]);

    return {
      totalDonatedKobo: totalDonated._sum.amountKobo?.toString() ?? '0',
      campaignsSupported: campaignsSupported.length,
      activePlans,
    };
  }

  // ── List recurring plans ──────────────────────────────────────────────────

  async getMyPlans(donorId: string) {
    return this.prisma.recurringPlan.findMany({
      where: { donorId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ── Manage recurring plan ─────────────────────────────────────────────────

  async manageRecurringPlan(
    planId: string,
    donorId: string,
    action: 'pause' | 'resume' | 'cancel',
  ) {
    const plan = await this.prisma.recurringPlan.findFirst({ where: { id: planId, donorId } });
    if (!plan) throw new NotFoundException('Recurring plan not found');

    // Any donor action takes the plan out of campaign control (pausedByCampaign), so it won't be
    // auto-resumed when the campaign reopens.
    switch (action) {
      case 'pause':
        // Already disabled on Paystack when the campaign paused it — just hand it to the donor.
        if (!plan.pausedByCampaign) await this.paystack.pauseSubscription(plan.gatewayPlanId);
        return this.prisma.recurringPlan.update({
          where: { id: planId },
          data: { status: 'PAUSED', pausedByCampaign: false },
        });

      case 'resume': {
        const campaign = await this.prisma.campaign.findFirst({
          where: { id: plan.campaignId, deletedAt: null },
          select: { status: true, endDate: true },
        });
        if (!campaign || !isCampaignAcceptingDonations(campaign)) {
          throw new BadRequestException(
            'This campaign is not currently accepting donations, so the plan cannot be resumed',
          );
        }
        // resumeSubscription may return a NEW subscription code if Paystack had
        // permanently cancelled the old one (common in test mode after disable).
        const activeCode = await this.paystack.resumeSubscription(plan.gatewayPlanId);
        return this.prisma.recurringPlan.update({
          where: { id: planId },
          data: {
            status: 'ACTIVE',
            pausedByCampaign: false,
            gatewayPlanId: activeCode,
          },
        });
      }

      case 'cancel':
        if (plan.status === 'ACTIVE') await this.paystack.cancelSubscription(plan.gatewayPlanId);
        return this.prisma.recurringPlan.update({
          where: { id: planId },
          data: { status: 'CANCELLED', pausedByCampaign: false },
        });
    }
  }

  // ── Receipt ───────────────────────────────────────────────────────────────

  async getReceiptToken(donationId: string, donorId: string): Promise<{ token: string }> {
    const donation = await this.prisma.donation.findUnique({ where: { id: donationId } });
    if (!donation) throw new NotFoundException('Donation not found');

    if (donation.donorId && donation.donorId !== donorId) {
      throw new ForbiddenException('Access denied');
    }

    const token = generateSecureToken();
    await this.redis.set(`receipt:${token}`, donationId, 900); // 15 min
    return { token };
  }

  // ── Get receipt ───────────────────────────────────────────────────────────

  async getReceipt(donationId: string, donorId: string | null, token: string | null) {
    if (!token && !donorId) {
      throw new UnauthorizedException('A valid token or authentication is required');
    }

    if (token) {
      const storedId = await this.redis.get(`receipt:${token}`);
      if (!storedId || storedId !== donationId) {
        throw new UnauthorizedException('Invalid or expired receipt token');
      }
    }

    const donation = await this.prisma.donation.findUnique({
      where: { id: donationId },
      include: { campaign: { select: { id: true, title: true, slug: true } } },
    });

    if (!donation) throw new NotFoundException('Donation not found');

    // JWT path: verify the caller owns the donation
    if (!token && donorId) {
      if (!donation.donorId || donation.donorId !== donorId) {
        throw new ForbiddenException('Access denied');
      }
    }

    if (donation.status !== DonationStatus.SUCCESSFUL) {
      throw new BadRequestException('Receipt is only available for successful donations');
    }

    return {
      donationId: donation.id,
      reference: donation.gatewayReference,
      donorName: donation.donorName,
      amountKobo: donation.amountKobo.toString(),
      netAmountKobo: donation.netAmountKobo.toString(),
      feeCoveredKobo: donation.feeCoveredKobo.toString(),
      currency: donation.currency,
      message: donation.message,
      createdAt: donation.createdAt,
      campaign: donation.campaign,
    };
  }

  // ── PDF Receipt ───────────────────────────────────────────────────────────

  async getReceiptPdf(
    donationId: string,
    donorId: string | null,
    token: string | null,
  ): Promise<Buffer> {
    const receipt = await this.getReceipt(donationId, donorId, token);

    return buildReceiptPdf({
      reference: receipt.reference,
      donorName: receipt.donorName ?? 'Anonymous',
      donorEmail: '', // email hidden in PDF for privacy
      amountKobo: BigInt(receipt.amountKobo),
      currency: receipt.currency,
      campaignTitle: (receipt.campaign as { title: string }).title,
      campaignSlug: (receipt.campaign as { slug: string }).slug,
      createdAt: new Date(receipt.createdAt),
    });
  }

  // ── Donation history PDF export ───────────────────────────────────────────

  async getMyDonationsExport(donorId: string): Promise<Buffer> {
    const user = await this.prisma.user.findUnique({
      where: { id: donorId },
      select: { firstName: true, lastName: true },
    });

    const donations = await this.prisma.donation.findMany({
      where: { donorId, status: DonationStatus.SUCCESSFUL },
      orderBy: { createdAt: 'desc' },
      include: { campaign: { select: { title: true } } },
    });

    const rows: DonationHistoryRow[] = donations.map((d) => ({
      reference: d.gatewayReference,
      campaignTitle: d.campaign?.title ?? 'Unknown',
      amountKobo: d.amountKobo,
      currency: d.currency,
      createdAt: d.createdAt,
      isRecurring: d.isRecurring,
    }));

    const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ') || 'Donor';
    return buildDonationHistoryPdf(name, rows);
  }

  // ── Notification preferences ──────────────────────────────────────────────

  async getNotificationPreferences(userId: string) {
    const existing = await this.prisma.notificationPreference.findMany({
      where: { userId },
      orderBy: [{ campaignId: 'asc' }, { type: 'asc' }],
    });

    if (existing.length > 0) return existing;

    // Seed global defaults on first access
    await this.prisma.notificationPreference.createMany({
      data: [
        { userId, campaignId: null, type: 'DONATION_RECEIPT', enabled: true },
        { userId, campaignId: null, type: 'CAMPAIGN_UPDATE', enabled: true },
      ],
      skipDuplicates: true,
    });

    return this.prisma.notificationPreference.findMany({
      where: { userId },
      orderBy: [{ campaignId: 'asc' }, { type: 'asc' }],
    });
  }

  async upsertNotificationPreference(
    userId: string,
    dto: UpsertNotificationPreferenceDto,
    clientInfo?: ClientInfo,
  ) {
    const type = dto.type as 'CAMPAIGN_UPDATE' | 'DONATION_RECEIPT';

    let result;
    if (!dto.campaignId) {
      // Prisma compound unique keys don't support null fields; use findFirst + upsert by id
      const existing = await this.prisma.notificationPreference.findFirst({
        where: { userId, campaignId: null, type },
      });
      result = existing
        ? await this.prisma.notificationPreference.update({
            where: { id: existing.id },
            data: { enabled: dto.enabled },
          })
        : await this.prisma.notificationPreference.create({
            data: { userId, campaignId: null, type, enabled: dto.enabled },
          });
    } else {
      result = await this.prisma.notificationPreference.upsert({
        where: { userId_campaignId_type: { userId, campaignId: dto.campaignId, type } },
        create: { userId, campaignId: dto.campaignId, type, enabled: dto.enabled },
        update: { enabled: dto.enabled },
      });
    }

    await this.auditLogs.log({
      actorId: userId,
      category: AuditCategory.NOTIFICATION,
      action: AUDIT_ACTIONS.NOTIFICATION_PREFERENCES_UPDATED,
      targetType: dto.campaignId ? 'Campaign' : undefined,
      targetId: dto.campaignId ?? undefined,
      description: `Set ${type} notification preference to ${dto.enabled ? 'enabled' : 'disabled'}${dto.campaignId ? ' for a campaign' : ' (global)'}`,
      metadata: { type, enabled: dto.enabled, campaignId: dto.campaignId },
      ...clientInfo,
    });

    return result;
  }
}
