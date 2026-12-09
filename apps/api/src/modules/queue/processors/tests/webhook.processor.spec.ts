import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { ConfigService } from '@nestjs/config';
import { Job, Queue } from 'bullmq';
import { DonationStatus, NotificationType, WithdrawalStatus } from '@prisma/client';
import { EmailJobType } from '@infaq/types';

import { WebhookProcessor } from '../webhook.processor';
import { PrismaService } from '../../../../common/services/prisma.service';
import { RedisService } from '../../../../common/services/redis.service';
import { NotificationsService } from '../../../notifications/notifications.service';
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
  let notifications: DeepMockProxy<NotificationsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    notifications = mockDeep<NotificationsService>();
    (redis.delPattern as any).mockResolvedValue(undefined);
    (redis.del as any).mockResolvedValue(undefined);
    notifications.createNotification.mockResolvedValue(undefined as any);

    const config = {
      get: (_key: string, fallback?: string) => fallback ?? 'https://infaq.ng',
    } as unknown as ConfigService;

    processor = new WebhookProcessor(
      prisma as any,
      redis,
      notifications,
      config,
      mockDeep<Queue<DlqJob>>() as any,
    );
  });

  // ── charge.success ───────────────────────────────────────────────────────

  describe('charge.success', () => {
    it('marks a PENDING donation SUCCESSFUL and invalidates stats caches', async () => {
      prisma.donation.findUnique.mockResolvedValue({
        id: 'don_1',
        campaignId: 'cmp_1',
        status: DonationStatus.PENDING,
      } as any);
      prisma.campaign.findUnique.mockResolvedValue({ slug: 'help-kareemah' } as any);

      await processor.process(fakeJob('charge.success', { reference: 'INF-1' }));

      expect(prisma.donation.update).toHaveBeenCalledWith({
        where: { gatewayReference: 'INF-1' },
        data: { status: DonationStatus.SUCCESSFUL },
      });
      expect(redis.del).toHaveBeenCalledWith('campaign:stats:help-kareemah');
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

  // ── charge.success — dedicated_nuban (persistent donation account) ────────

  describe('charge.success — dedicated_nuban', () => {
    const campaign = {
      id: 'cmp_1',
      slug: 'help-kareemah',
      title: 'Help Save the Life of Our Sister Kareemah',
      createdById: 'owner_1',
      donationAccountCustomerCode: 'CUS_1',
    } as any;

    it('creates a SUCCESSFUL donation and notifies the campaign owner', async () => {
      prisma.donation.findUnique.mockResolvedValue(null);
      prisma.campaign.findUnique.mockResolvedValue(campaign);
      prisma.donation.create.mockResolvedValue({ id: 'don_dva_1' } as any);

      await processor.process(
        fakeJob('charge.success', {
          reference: 'PSK_dva_ref_1',
          channel: 'dedicated_nuban',
          amount: 500_000,
          customer: { customer_code: 'CUS_1' },
          authorization: { sender_name: 'Aisha Bello' },
        }),
      );

      expect(prisma.donation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            campaignId: 'cmp_1',
            donorId: null,
            amountKobo: 500_000n,
            feeCoveredKobo: 0n,
            netAmountKobo: 500_000n,
            paymentGateway: 'PAYSTACK',
            gatewayReference: 'PSK_dva_ref_1',
            status: DonationStatus.SUCCESSFUL,
            donorName: 'Aisha Bello',
          }),
        }),
      );
      expect(redis.del).toHaveBeenCalledWith('campaign:stats:help-kareemah');
      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'owner_1',
          metadata: { campaignId: 'cmp_1', donationId: 'don_dva_1' },
        }),
      );
    });

    it('falls back to a generic sender name when Paystack does not provide one', async () => {
      prisma.donation.findUnique.mockResolvedValue(null);
      prisma.campaign.findUnique.mockResolvedValue(campaign);
      prisma.donation.create.mockResolvedValue({ id: 'don_dva_2' } as any);

      await processor.process(
        fakeJob('charge.success', {
          reference: 'PSK_dva_ref_2',
          channel: 'dedicated_nuban',
          amount: 100_000,
          customer: { customer_code: 'CUS_1' },
        }),
      );

      expect(prisma.donation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ donorName: 'Bank Transfer Donor' }),
        }),
      );
    });

    it('warns and no-ops when the customer_code matches no campaign', async () => {
      prisma.donation.findUnique.mockResolvedValue(null);
      prisma.campaign.findUnique.mockResolvedValue(null);

      await processor.process(
        fakeJob('charge.success', {
          reference: 'PSK_dva_ref_3',
          channel: 'dedicated_nuban',
          amount: 100_000,
          customer: { customer_code: 'CUS_unknown' },
        }),
      );

      expect(prisma.donation.create).not.toHaveBeenCalled();
      expect(notifications.createNotification).not.toHaveBeenCalled();
    });

    it('no-ops when the payload has no customer_code', async () => {
      prisma.donation.findUnique.mockResolvedValue(null);

      await processor.process(
        fakeJob('charge.success', {
          reference: 'PSK_dva_ref_4',
          channel: 'dedicated_nuban',
          amount: 100_000,
        }),
      );

      expect(prisma.campaign.findUnique).not.toHaveBeenCalled();
      expect(prisma.donation.create).not.toHaveBeenCalled();
    });

    it('is idempotent: skips creating a duplicate donation on webhook redelivery', async () => {
      // First call: no existing donation by reference (checked twice — once in
      // handleChargeSuccess, once in handleDedicatedAccountCharge)
      prisma.donation.findUnique
        .mockResolvedValueOnce(null) // handleChargeSuccess's initial lookup
        .mockResolvedValueOnce({ id: 'don_dva_1' } as any); // already exists
      prisma.campaign.findUnique.mockResolvedValue(campaign);

      await processor.process(
        fakeJob('charge.success', {
          reference: 'PSK_dva_ref_1',
          channel: 'dedicated_nuban',
          amount: 500_000,
          customer: { customer_code: 'CUS_1' },
        }),
      );

      expect(prisma.donation.create).not.toHaveBeenCalled();
    });

    it('does not treat a non-dedicated_nuban charge with no matching donation as a DVA charge', async () => {
      prisma.donation.findUnique.mockResolvedValue(null);

      await processor.process(
        fakeJob('charge.success', {
          reference: 'PSK_card_ref',
          channel: 'card',
          amount: 100_000,
          customer: { customer_code: 'CUS_1' },
        }),
      );

      expect(prisma.campaign.findUnique).not.toHaveBeenCalled();
      expect(prisma.donation.create).not.toHaveBeenCalled();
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
    it('marks the matching withdrawal FAILED and alerts SUPER_ADMINs', async () => {
      prisma.withdrawal.findFirst.mockResolvedValue({
        id: 'wd_1',
        campaignId: 'cmp_1',
        amountKobo: 2_500_000n,
        campaign: { id: 'cmp_1', title: 'Ramadan Relief', slug: 'ramadan-relief' },
      } as any);
      prisma.user.findMany.mockResolvedValue([
        { id: 'sa_1', email: 'super@infaq.ng', firstName: 'Yusuf' },
      ] as any);

      await processor.process(
        fakeJob('transfer.failed', { transfer_code: 'TRF_2', reason: 'Insufficient balance' }),
      );

      expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith({
        where: { transferRef: 'TRF_2' },
        data: { status: WithdrawalStatus.FAILED },
      });
      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: 'sa_1',
          type: NotificationType.TRANSFER_FAILED,
          metadata: expect.objectContaining({
            transferCode: 'TRF_2',
            withdrawalId: 'wd_1',
            reason: 'Insufficient balance',
          }),
        }),
      );
      expect(notifications.enqueueEmailBatch).toHaveBeenCalledWith([
        expect.objectContaining({
          type: EmailJobType.TRANSFER_FAILED,
          to: 'super@infaq.ng',
        }),
      ]);
    });
  });
});
