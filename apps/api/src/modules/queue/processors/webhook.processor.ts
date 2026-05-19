import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Injectable } from '@nestjs/common';
import { Job } from 'bullmq';
import { WebhookJob } from '@infaq/types';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { QUEUE_NAMES } from '../queue.constants';
import { DonationStatus, WithdrawalStatus } from '@prisma/client';

@Injectable()
@Processor(QUEUE_NAMES.WEBHOOK)
export class WebhookProcessor extends WorkerHost {
  private readonly logger = new Logger(WebhookProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {
    super();
  }

  async process(job: Job<WebhookJob>): Promise<void> {
    const { event, data } = job.data;
    this.logger.log(`Processing Paystack webhook: ${event}`);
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
    if (!donation || donation.status === DonationStatus.SUCCESSFUL) return;

    await this.prisma.donation.update({
      where: { gatewayReference: reference },
      data: { status: DonationStatus.SUCCESSFUL },
    });

    // Invalidate campaign stats cache
    await this.redis.delPattern(`campaign:stats:${donation.campaignId}`);
    await this.redis.del('platform:stats');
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
