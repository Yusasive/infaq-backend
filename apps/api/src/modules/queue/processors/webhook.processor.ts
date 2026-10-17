import { Processor, WorkerHost, OnWorkerEvent, InjectQueue } from '@nestjs/bullmq';
import { Logger, Injectable } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { WebhookJob } from '@infaq/types';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { QUEUE_NAMES } from '../queue.constants';
import { CampaignStatus, DonationStatus, WithdrawalStatus, NotificationType } from '@prisma/client';
import { formatKoboToNaira } from '../../../common/utils/money.util';
import { isCampaignAcceptingDonations } from '../../../common/utils/campaign.util';
import { recordReachedMilestones } from '../../../common/utils/milestone.util';
import { DlqJob } from './dlq.processor';

@Injectable()
@Processor(QUEUE_NAMES.WEBHOOK)
export class WebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    @InjectQueue(QUEUE_NAMES.DLQ) private readonly dlqQueue: Queue<DlqJob>,
  ) {
    super();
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
    await recordReachedMilestones(this.prisma, donation.campaignId);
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
      },
    });

    await this.redis.del(`campaign:stats:${campaign.slug}`);
    await this.redis.del('platform:stats');
    await recordReachedMilestones(this.prisma, campaign.id);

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
      select: { id: true, status: true, endDate: true },
    });
    if (campaign) this.warnIfNotAccepting(campaign, reference, 'recurring subscription charge');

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
      },
    });
    await recordReachedMilestones(this.prisma, recurringPlan.campaignId);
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

    await this.prisma.withdrawal.updateMany({
      where: { transferRef: transferCode },
      data: { status: WithdrawalStatus.FAILED },
    });

    this.logger.error(`Transfer FAILED for transfer_code: ${transferCode}`);
    // TODO: Alert SUPER_ADMIN via notification
  }
}
