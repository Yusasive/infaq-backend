import { Processor, WorkerHost, OnWorkerEvent, InjectQueue } from '@nestjs/bullmq';
import { Logger, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { EmailJobType, WebhookJob } from '@infaq/types';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { QUEUE_NAMES } from '../queue.constants';
import {
  CampaignStatus,
  DonationStatus,
  WithdrawalStatus,
  NotificationType,
  UserRole,
} from '@prisma/client';
import { formatKoboToNaira } from '../../../common/utils/money.util';
import { isCampaignAcceptingDonations } from '../../../common/utils/campaign.util';
import { recordReachedMilestones } from '../../../common/utils/milestone.util';
import { checkAndNotifyCampaignTargetReached } from '../../../common/utils/campaign-alerts.util';
import { resolveActiveRamadanSeasonId } from '../../../common/utils/ramadan-attribution.util';
import { DlqJob } from './dlq.processor';

@Injectable()
@Processor(QUEUE_NAMES.WEBHOOK)
export class WebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    @InjectQueue(QUEUE_NAMES.DLQ) private readonly dlqQueue: Queue<DlqJob>,
  ) {
    super();
  }

  private get appUrl(): string {
    return this.config.get<string>('APP_URL', 'https://infaq.ng');
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    if (!job) return;
    const maxAttempts = (job.opts.attempts as number | undefined) ?? 3;
    if (job.attemptsMade < maxAttempts) return;

    this.dlqQueue
      .add('dead-letter', {
        originalQueue: QUEUE_NAMES.WEBHOOK,
        jobId: String(job.id),
        jobName: job.name,
        data: job.data,
        error: error.message,
        exhaustedAt: new Date().toISOString(),
      } satisfies DlqJob)
      .catch((e: Error) => this.logger.error('Failed to publish to DLQ:', e.message));
  }

  async process(job: Job<WebhookJob>): Promise<void> {
    const { event, data, correlationId } = job.data;
    const tag = correlationId ? ` [cid:${correlationId}]` : '';
    this.logger.log(`Processing Paystack webhook: ${event}${tag}`);
    await this.handlePaystackEvent(event, data);
  }

  private async handlePaystackEvent(event: string, data: Record<string, unknown>): Promise<void> {
    switch (event) {
      case 'charge.success':
        await this.handleChargeSuccess(data);
        break;
      case 'subscription.charge':
        await this.handleSubscriptionCharge(data);
        break;
      case 'transfer.success':
        await this.handleTransferSuccess(data);
        break;
      case 'transfer.failed':
        await this.handleTransferFailed(data);
        break;
      default:
        this.logger.warn(`Unhandled Paystack event: ${event}`);
    }
  }

  private async handleChargeSuccess(data: Record<string, unknown>): Promise<void> {
    const reference = data['reference'] as string;
    if (!reference) return;

    // Idempotency check
    const donation = await this.prisma.donation.findUnique({
      where: { gatewayReference: reference },
    });

    if (!donation) {
      // No PENDING row was pre-created via /donations/initiate — this happens for a
      // persistent Dedicated Virtual Account transfer, which donors send to directly.
      if (data['channel'] === 'dedicated_nuban') {
        await this.handleDedicatedAccountCharge(data, reference);
      }
      return;
    }
    if (donation.status === DonationStatus.SUCCESSFUL) return;

    await this.prisma.donation.update({
      where: { gatewayReference: reference },
      data: { status: DonationStatus.SUCCESSFUL },
    });

    // Invalidate campaign stats cache — cached in campaigns.service.ts under the campaign's
    // SLUG (that's the lookup key for GET /campaigns/:slug), not its ID, so the key has to be
    // resolved here rather than reusing donation.campaignId directly.
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: donation.campaignId },
      select: { slug: true },
    });
    if (campaign) {
      await this.redis.del(`campaign:stats:${campaign.slug}`);
    }
    await this.redis.del('platform:stats');
    await this.redis.del('ramadan:stats');
    await this.redis.del('ramadan:active');
    await recordReachedMilestones(this.prisma, donation.campaignId);
    await checkAndNotifyCampaignTargetReached(
      this.prisma,
      this.notifications,
      donation.campaignId,
      this.appUrl,
    );
  }

  // Synthesizes a Donation record directly from a webhook payload, mirroring
  // handleSubscriptionCharge below — there's no pre-existing PENDING row to match
  // against since the donor transferred straight to the campaign's Dedicated Virtual
  // Account instead of going through /donations/initiate.
  private async handleDedicatedAccountCharge(
    data: Record<string, unknown>,
    reference: string,
  ): Promise<void> {
    const customer = data['customer'] as Record<string, unknown> | undefined;
    const customerCode = customer?.['customer_code'] as string | undefined;
    if (!customerCode) return;

    const campaign = await this.prisma.campaign.findUnique({
      where: { donationAccountCustomerCode: customerCode },
    });
    if (!campaign) {
      this.logger.warn(`Dedicated account charge for unknown customer_code: ${customerCode}`);
      return;
    }

    // Idempotency — Paystack may redeliver the same webhook
    const existing = await this.prisma.donation.findUnique({
      where: { gatewayReference: reference },
    });
    if (existing) return;

    this.warnIfNotAccepting(campaign, reference, 'dedicated account transfer');

    const amountKobo = BigInt((data['amount'] as number) ?? 0);
    const authorization = data['authorization'] as Record<string, unknown> | undefined;
    const senderName = (authorization?.['sender_name'] as string) || 'Bank Transfer Donor';

    const ramadanSeasonId = await resolveActiveRamadanSeasonId(this.prisma, campaign.id);

    const created = await this.prisma.donation.create({
      data: {
        campaignId: campaign.id,
        donorId: null,
        amountKobo,
        currency: 'NGN',
        feeCoveredKobo: 0n,
        netAmountKobo: amountKobo,
        paymentGateway: 'PAYSTACK',
        gatewayReference: reference,
        status: DonationStatus.SUCCESSFUL,
        donorName: senderName,
        visibility: 'PUBLIC_ALL',
        ...(ramadanSeasonId && { ramadanSeasonId }),
      },
    });

    await this.redis.del(`campaign:stats:${campaign.slug}`);
    await this.redis.del('platform:stats');
    await this.redis.del('ramadan:stats');
    await this.redis.del('ramadan:active');
    await recordReachedMilestones(this.prisma, campaign.id);
    await checkAndNotifyCampaignTargetReached(
      this.prisma,
      this.notifications,
      campaign.id,
      this.appUrl,
    );

    await this.notifications.createNotification({
      userId: campaign.createdById,
      type: NotificationType.DONATION_RECEIVED,
      title: 'New donation received',
      body: `${senderName} donated ${formatKoboToNaira(amountKobo)} to your campaign "${campaign.title}"`,
      metadata: { campaignId: campaign.id, donationId: created.id },
    });
  }

  private async handleSubscriptionCharge(data: Record<string, unknown>): Promise<void> {
    const plan = data['plan'] as Record<string, unknown>;
    if (!plan) return;

    const gatewayPlanId = plan['plan_code'] as string;
    const recurringPlan = await this.prisma.recurringPlan.findFirst({ where: { gatewayPlanId } });
    if (!recurringPlan) {
      this.logger.warn(`RecurringPlan not found for gatewayPlanId: ${gatewayPlanId}`);
      return;
    }

    const reference = (data['reference'] as string) ?? '';
    const existing = await this.prisma.donation.findUnique({
      where: { gatewayReference: reference },
    });
    if (existing) return; // Idempotent

    const amount = (data['amount'] as number) ?? 0;

    // Guard against webhook payload tampering or gateway inconsistencies —
    // the charged amount must match the plan the donor agreed to.
    if (BigInt(amount) !== recurringPlan.amountKobo) {
      this.logger.error(
        `Subscription charge amount mismatch — plan: ${recurringPlan.id}, ` +
          `expected: ${recurringPlan.amountKobo}, got: ${amount}. Skipping donation record.`,
      );
      return;
    }

    const campaign = await this.prisma.campaign.findUnique({
      where: { id: recurringPlan.campaignId },
      select: { id: true, slug: true, status: true, endDate: true },
    });
    if (campaign) this.warnIfNotAccepting(campaign, reference, 'recurring subscription charge');

    const ramadanSeasonId = await resolveActiveRamadanSeasonId(
      this.prisma,
      recurringPlan.campaignId,
    );

    await this.prisma.donation.create({
      data: {
        campaignId: recurringPlan.campaignId,
        donorId: recurringPlan.donorId,
        amountKobo: BigInt(amount),
        currency: recurringPlan.currency,
        feeCoveredKobo: 0n,
        netAmountKobo: BigInt(amount),
        paymentGateway: 'PAYSTACK',
        gatewayReference: reference,
        status: DonationStatus.SUCCESSFUL,
        isRecurring: true,
        recurringPlanId: recurringPlan.id,
        ...(ramadanSeasonId && { ramadanSeasonId }),
      },
    });
    if (campaign) await this.redis.del(`campaign:stats:${campaign.slug}`);
    await this.redis.del('platform:stats');
    await this.redis.del('ramadan:stats');
    await this.redis.del('ramadan:active');
    await recordReachedMilestones(this.prisma, recurringPlan.campaignId);
    await checkAndNotifyCampaignTargetReached(
      this.prisma,
      this.notifications,
      recurringPlan.campaignId,
      this.appUrl,
    );
  }

  // The money has already moved by the time the webhook arrives, so the donation is still
  // recorded — but a charge on a campaign that isn't accepting donations means a donation
  // account or subscription wasn't switched off, which an admin needs to follow up on.
  private warnIfNotAccepting(
    campaign: { id: string; status: CampaignStatus; endDate: Date | null },
    reference: string,
    source: string,
  ): void {
    if (isCampaignAcceptingDonations(campaign)) return;
    this.logger.warn(
      `Received ${source} ${reference} for campaign ${campaign.id} which is not accepting ` +
        `donations (status ${campaign.status}) — recording it, but check its payment setup`,
    );
  }

  private async handleTransferSuccess(data: Record<string, unknown>): Promise<void> {
    const transferCode = data['transfer_code'] as string;
    if (!transferCode) return;

    await this.prisma.withdrawal.updateMany({
      where: { transferRef: transferCode },
      data: {
        status: WithdrawalStatus.DISBURSED,
        disbursedAt: new Date(),
      },
    });
  }

  private async handleTransferFailed(data: Record<string, unknown>): Promise<void> {
    const transferCode = data['transfer_code'] as string;
    if (!transferCode) return;

    const withdrawal = await this.prisma.withdrawal.findFirst({
      where: { transferRef: transferCode },
      include: {
        campaign: { select: { id: true, title: true, slug: true } },
      },
    });

    await this.prisma.withdrawal.updateMany({
      where: { transferRef: transferCode },
      data: { status: WithdrawalStatus.FAILED },
    });

    const failureReason =
      (typeof data['reason'] === 'string' && data['reason']) ||
      (typeof data['message'] === 'string' && data['message']) ||
      'Transfer failed at payment gateway';

    this.logger.error(`Transfer FAILED for transfer_code: ${transferCode} (${failureReason})`);

    const superAdmins =
      (await this.prisma.user.findMany({
        where: { role: UserRole.SUPER_ADMIN, deletedAt: null },
        select: { id: true, email: true, firstName: true },
      })) ?? [];

    if (superAdmins.length === 0) return;

    const amountFormatted = withdrawal ? formatKoboToNaira(withdrawal.amountKobo) : undefined;
    const campaignTitle = withdrawal?.campaign?.title;
    const dashboardUrl = `${this.appUrl.replace(/\/$/, '')}/admin/withdrawals`;

    await Promise.all([
      ...superAdmins.map((admin) =>
        this.notifications.createNotification({
          userId: admin.id,
          type: NotificationType.TRANSFER_FAILED,
          title: 'Paystack payout transfer failed',
          body: campaignTitle
            ? `Transfer ${transferCode} (${amountFormatted}) for "${campaignTitle}" failed: ${failureReason}`
            : `Transfer ${transferCode} failed: ${failureReason}`,
          metadata: {
            transferCode,
            withdrawalId: withdrawal?.id,
            campaignId: withdrawal?.campaignId,
            amountKobo: withdrawal?.amountKobo?.toString(),
            reason: failureReason,
          },
        }),
      ),
      this.notifications.enqueueEmailBatch(
        superAdmins.map((admin) => ({
          type: EmailJobType.TRANSFER_FAILED,
          to: admin.email,
          payload: {
            name: admin.firstName ?? 'Super Admin',
            transferCode,
            campaignTitle,
            amount: amountFormatted,
            reason: failureReason,
            dashboardUrl,
          },
        })),
      ),
    ]);
  }
}
