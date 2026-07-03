import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { Job, Queue } from 'bullmq';
import { DonationStatus, WithdrawalStatus } from '@prisma/client';

import { WebhookProcessor } from '../webhook.processor';
import { PrismaService } from '../../../../common/services/prisma.service';
import { RedisService } from '../../../../common/services/redis.service';
import { DlqJob } from '../dlq.processor';

function fakeJob(event: string, data: Record<string, unknown>): Job<any> {
  return {
    data: { gateway: 'paystack', event, data, receivedAt: new Date().toISOString() },
  } as any;
}

describe('WebhookProcessor', () => {
  let processor: WebhookProcessor;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    (redis.delPattern as any).mockResolvedValue(undefined);
    (redis.del as any).mockResolvedValue(undefined);

    processor = new WebhookProcessor(prisma as any, redis, mockDeep<Queue<DlqJob>>() as any);
  });

  // ── charge.success ───────────────────────────────────────────────────────

  describe('charge.success', () => {
    it('marks a PENDING donation SUCCESSFUL and invalidates stats caches', async () => {
      prisma.donation.findUnique.mockResolvedValue({
        id: 'don_1',
        campaignId: 'cmp_1',
        status: DonationStatus.PENDING,
      } as any);

      await processor.process(fakeJob('charge.success', { reference: 'INF-1' }));

      expect(prisma.donation.update).toHaveBeenCalledWith({
        where: { gatewayReference: 'INF-1' },
        data: { status: DonationStatus.SUCCESSFUL },
      });
      expect(redis.delPattern).toHaveBeenCalledWith('campaign:stats:cmp_1');
    });

    it('is idempotent: does nothing when the donation is already SUCCESSFUL', async () => {
      prisma.donation.findUnique.mockResolvedValue({
        id: 'don_1',
        campaignId: 'cmp_1',
        status: DonationStatus.SUCCESSFUL,
      } as any);

      await processor.process(fakeJob('charge.success', { reference: 'INF-1' }));

      expect(prisma.donation.update).not.toHaveBeenCalled();
    });

    it('no-ops when no matching donation exists', async () => {
      prisma.donation.findUnique.mockResolvedValue(null);

      await processor.process(fakeJob('charge.success', { reference: 'INF-unknown' }));

      expect(prisma.donation.update).not.toHaveBeenCalled();
    });

    it('no-ops when the payload has no reference', async () => {
      await processor.process(fakeJob('charge.success', {}));

      expect(prisma.donation.findUnique).not.toHaveBeenCalled();
    });
  });

  // ── subscription.charge ──────────────────────────────────────────────────

  describe('subscription.charge', () => {
    const plan = { plan_code: 'PLN_1' };
    const recurringPlan = {
      id: 'rp_1',
      campaignId: 'cmp_1',
      donorId: 'donor_1',
      currency: 'NGN',
      amountKobo: 500_000n,
      gatewayPlanId: 'PLN_1',
    } as any;

    it('creates a new SUCCESSFUL donation when the charged amount matches the plan', async () => {
      prisma.recurringPlan.findFirst.mockResolvedValue(recurringPlan);
      prisma.donation.findUnique.mockResolvedValue(null);

      await processor.process(
        fakeJob('subscription.charge', { plan, reference: 'INF-recur-1', amount: 500_000 }),
      );

      expect(prisma.donation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            campaignId: 'cmp_1',
            donorId: 'donor_1',
            amountKobo: 500_000n,
            gatewayReference: 'INF-recur-1',
            status: DonationStatus.SUCCESSFUL,
            isRecurring: true,
            recurringPlanId: 'rp_1',
          }),
        }),
      );
    });

    it('is idempotent: skips creating a donation if the reference already exists', async () => {
      prisma.recurringPlan.findFirst.mockResolvedValue(recurringPlan);
      prisma.donation.findUnique.mockResolvedValue({ id: 'don_existing' } as any);

      await processor.process(
        fakeJob('subscription.charge', { plan, reference: 'INF-recur-1', amount: 500_000 }),
      );

      expect(prisma.donation.create).not.toHaveBeenCalled();
    });

    it('rejects a charged amount that does not match the plan (tamper/gateway-mismatch guard)', async () => {
      prisma.recurringPlan.findFirst.mockResolvedValue(recurringPlan);
      prisma.donation.findUnique.mockResolvedValue(null);

      await processor.process(
        fakeJob('subscription.charge', { plan, reference: 'INF-recur-2', amount: 1 }),
      );

      expect(prisma.donation.create).not.toHaveBeenCalled();
    });

    it('no-ops when the RecurringPlan for the gatewayPlanId cannot be found', async () => {
      prisma.recurringPlan.findFirst.mockResolvedValue(null);

      await processor.process(
        fakeJob('subscription.charge', { plan, reference: 'INF-recur-3', amount: 500_000 }),
      );

      expect(prisma.donation.create).not.toHaveBeenCalled();
    });
  });

  // ── transfer.success / transfer.failed ──────────────────────────────────

  describe('transfer.success', () => {
    it('marks the matching withdrawal DISBURSED', async () => {
      await processor.process(fakeJob('transfer.success', { transfer_code: 'TRF_1' }));

      expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith({
        where: { transferRef: 'TRF_1' },
        data: expect.objectContaining({ status: WithdrawalStatus.DISBURSED }),
      });
    });
  });

  describe('transfer.failed', () => {
    it('marks the matching withdrawal FAILED', async () => {
      await processor.process(fakeJob('transfer.failed', { transfer_code: 'TRF_2' }));

      expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith({
        where: { transferRef: 'TRF_2' },
        data: { status: WithdrawalStatus.FAILED },
      });
    });
  });
});
