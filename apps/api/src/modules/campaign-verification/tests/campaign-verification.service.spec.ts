import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { CampaignVerificationService } from '../campaign-verification.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

const mockCampaign = {
  id: 'cmp_123',
  slug: 'test-campaign',
  title: 'Test Campaign',
  status: 'PENDING_REVIEW' as const,
  createdById: 'user_123',
  submittedById: 'user_123',
  reviewedById: null,
  resubmissionCount: 0,
  deletedAt: null,
  goalAmountKobo: 1000000n,
  rejectionReason: null,
} as any;

describe('CampaignVerificationService', () => {
  let service: CampaignVerificationService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;
  let notifications: DeepMockProxy<NotificationsService>;
  let config: DeepMockProxy<ConfigService>;
  let paystack: DeepMockProxy<PaystackService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    notifications = mockDeep<NotificationsService>();
    config = mockDeep<ConfigService>();
    paystack = mockDeep<PaystackService>();
    auditLogs = mockDeep<AuditLogsService>();
    auditLogs.buildData.mockImplementation((...args: any[]) => args[0]);
    prisma.recurringPlan.findMany.mockResolvedValue([]);
    redis.acquireLock.mockResolvedValue('lock-token');
    redis.releaseLock.mockResolvedValue(undefined);

    config.get.mockReturnValue(3);
    config.getOrThrow.mockReturnValue('http://localhost:3000');

    service = new CampaignVerificationService(
      prisma as any,
      redis,
      notifications,
      config,
      paystack,
      auditLogs,
    );
  });

  describe('transitionStatus', () => {
    it('transitions PENDING_REVIEW → UNDER_REVIEW', async () => {
      prisma.campaign.findFirst.mockResolvedValue(mockCampaign);
      prisma.$transaction.mockResolvedValue([
        { ...mockCampaign, status: 'UNDER_REVIEW', reviewedById: 'admin_1' },
      ]);
      redis.del.mockResolvedValue(undefined);
      redis.delPattern.mockResolvedValue(undefined);
      prisma.user.findUnique.mockResolvedValue(null);

      const result = await service.transitionStatus('cmp_123', 'admin_1', 'UNDER_REVIEW' as any);
      expect(result.status).toBe('UNDER_REVIEW');
    });

    it('throws BadRequestException for invalid transition', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ ...mockCampaign, status: 'DRAFT' });

      await expect(service.transitionStatus('cmp_123', 'admin_1', 'LIVE' as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException when rejecting without reason', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ ...mockCampaign, status: 'UNDER_REVIEW' });

      await expect(
        service.transitionStatus('cmp_123', 'admin_1', 'REJECTED' as any, {}),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException when campaign already under review by another admin', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...mockCampaign,
        status: 'UNDER_REVIEW',
        reviewedById: 'other_admin',
      });

      await expect(
        service.transitionStatus('cmp_123', 'admin_1', 'UNDER_REVIEW' as any),
      ).rejects.toThrow(ConflictException);
    });

    it('throws NotFoundException for non-existent campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(
        service.transitionStatus('non_existent', 'admin_1', 'UNDER_REVIEW' as any),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('resubmission limits', () => {
    it('auto-archives on max resubmissions reached', async () => {
      const campaign = { ...mockCampaign, status: 'UNDER_REVIEW', resubmissionCount: 2 };
      prisma.campaign.findFirst.mockResolvedValue(campaign);
      prisma.$transaction.mockResolvedValue([{ ...campaign, status: 'ARCHIVED' }]);
      redis.del.mockResolvedValue(undefined);
      redis.delPattern.mockResolvedValue(undefined);
      prisma.user.findUnique.mockResolvedValue(null);

      const result = await service.transitionStatus('cmp_123', 'admin_1', 'REJECTED' as any, {
        rejectionReason: 'This is the rejection reason for auto archive test',
      });
      expect(result.status).toBe('ARCHIVED');
    });
  });

  // ── Donation account: backfill ─────────────────────────────────────────────

  describe('provisionDonationAccountForCampaign', () => {
    const liveCampaign = {
      ...mockCampaign,
      status: 'LIVE',
      subaccountCode: 'ACCT_1',
      donationAccountNumber: null,
    };
    const actor = { sub: 'super_1', email: 'super@infaq.ng', role: 'SUPER_ADMIN' } as any;

    beforeEach(() => {
      paystack.createCustomer.mockResolvedValue({ customerCode: 'CUS_new' } as any);
      paystack.createDedicatedAccount.mockResolvedValue({
        accountId: 'DVA_1',
        accountNumber: '1234567890',
        accountName: 'A Campaign',
        bankName: 'Wema Bank',
      } as any);
      redis.del.mockResolvedValue(undefined);
    });

    it('provisions a donation account and persists it on the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(liveCampaign);
      prisma.campaign.update.mockResolvedValue({
        ...liveCampaign,
        donationAccountNumber: '1234567890',
      } as any);

      const result = await service.provisionDonationAccountForCampaign('cmp_123', actor);

      expect(paystack.createDedicatedAccount).toHaveBeenCalledWith(
        expect.objectContaining({ customerCode: 'CUS_new', subaccountCode: 'ACCT_1' }),
      );
      expect(prisma.campaign.update).toHaveBeenCalledWith({
        where: { id: 'cmp_123' },
        data: expect.objectContaining({
          donationAccountId: 'DVA_1',
          donationAccountNumber: '1234567890',
          donationAccountBank: 'Wema Bank',
          donationAccountCustomerCode: 'CUS_new',
        }),
      });
      expect(result.donationAccountNumber).toBe('1234567890');
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'CAMPAIGN_DONATION_ACCOUNT_PROVISIONED' }),
      );
    });

    it('throws ConflictException when the campaign already has a donation account', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...liveCampaign,
        donationAccountNumber: '9999999999',
      });

      await expect(service.provisionDonationAccountForCampaign('cmp_123', actor)).rejects.toThrow(
        ConflictException,
      );
      expect(paystack.createCustomer).not.toHaveBeenCalled();
    });

    it('throws BadRequestException when the campaign has no subaccount yet', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ ...liveCampaign, subaccountCode: null });

      await expect(service.provisionDonationAccountForCampaign('cmp_123', actor)).rejects.toThrow(
        BadRequestException,
      );
      expect(paystack.createCustomer).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the campaign does not exist', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(service.provisionDonationAccountForCampaign('ghost', actor)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  // ── Donation account: rotation ──────────────────────────────────────────────

  describe('regenerateDonationAccount', () => {
    const campaignWithAccount = {
      ...mockCampaign,
      status: 'LIVE',
      subaccountCode: 'ACCT_1',
      donationAccountNumber: '1111111111',
      donationAccountId: 'DVA_OLD',
    };
    const actor = { sub: 'super_1', email: 'super@infaq.ng', role: 'SUPER_ADMIN' } as any;
    const REASON = 'Account details were exposed publicly and need to be reissued';

    beforeEach(() => {
      paystack.createCustomer.mockResolvedValue({ customerCode: 'CUS_new' } as any);
      paystack.createDedicatedAccount.mockResolvedValue({
        accountId: 'DVA_NEW',
        accountNumber: '2222222222',
        accountName: 'A Campaign',
        bankName: 'Wema Bank',
      } as any);
      paystack.deactivateDedicatedAccount.mockResolvedValue(undefined as any);
      redis.del.mockResolvedValue(undefined);
      notifications.createNotification.mockResolvedValue(undefined as any);
    });

    it('creates the new account before deactivating the old one', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaignWithAccount);
      prisma.campaign.update.mockResolvedValue({
        ...campaignWithAccount,
        donationAccountNumber: '2222222222',
      } as any);

      const callOrder: string[] = [];
      paystack.createDedicatedAccount.mockImplementation(async () => {
        callOrder.push('create');
        return {
          accountId: 'DVA_NEW',
          accountNumber: '2222222222',
          accountName: 'A Campaign',
          bankName: 'Wema Bank',
        } as any;
      });
      paystack.deactivateDedicatedAccount.mockImplementation(async () => {
        callOrder.push('deactivate');
      });

      await service.regenerateDonationAccount('cmp_123', REASON, actor);

      expect(callOrder).toEqual(['create', 'deactivate']);
      expect(paystack.deactivateDedicatedAccount).toHaveBeenCalledWith('DVA_OLD');
    });

    it('persists the new account details on the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaignWithAccount);
      prisma.campaign.update.mockResolvedValue({
        ...campaignWithAccount,
        donationAccountNumber: '2222222222',
      } as any);

      const result = await service.regenerateDonationAccount('cmp_123', REASON, actor);

      expect(prisma.campaign.update).toHaveBeenCalledWith({
        where: { id: 'cmp_123' },
        data: expect.objectContaining({
          donationAccountId: 'DVA_NEW',
          donationAccountNumber: '2222222222',
          donationAccountCustomerCode: 'CUS_new',
        }),
      });
      expect(result.donationAccountNumber).toBe('2222222222');
    });

    it('notifies the campaign owner with old and new account numbers', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaignWithAccount);
      prisma.campaign.update.mockResolvedValue(campaignWithAccount as any);

      await service.regenerateDonationAccount('cmp_123', REASON, actor);

      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: campaignWithAccount.createdById,
          metadata: expect.objectContaining({
            oldAccountNumber: '1111111111',
            newAccountNumber: '2222222222',
          }),
        }),
      );
    });

    it('logs the reason and old/new account numbers in the audit trail', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaignWithAccount);
      prisma.campaign.update.mockResolvedValue(campaignWithAccount as any);

      await service.regenerateDonationAccount('cmp_123', REASON, actor);

      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CAMPAIGN_DONATION_ACCOUNT_REGENERATED',
          description: expect.stringContaining(REASON),
          metadata: expect.objectContaining({
            oldAccountNumber: '1111111111',
            newAccountNumber: '2222222222',
            reason: REASON,
          }),
        }),
      );
    });

    it('does not fail the request if deactivating the old account errors', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaignWithAccount);
      prisma.campaign.update.mockResolvedValue({
        ...campaignWithAccount,
        donationAccountNumber: '2222222222',
      } as any);
      paystack.deactivateDedicatedAccount.mockRejectedValue(new Error('Paystack timeout'));

      const result = await service.regenerateDonationAccount('cmp_123', REASON, actor);

      expect(result.donationAccountNumber).toBe('2222222222');
    });

    it('throws BadRequestException when the campaign has no donation account to regenerate', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...campaignWithAccount,
        donationAccountNumber: null,
        donationAccountId: null,
      });

      await expect(service.regenerateDonationAccount('cmp_123', REASON, actor)).rejects.toThrow(
        BadRequestException,
      );
      expect(paystack.createCustomer).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the campaign does not exist', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(service.regenerateDonationAccount('ghost', REASON, actor)).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('end date and reopening', () => {
    const completedCampaign = {
      ...mockCampaign,
      status: 'COMPLETED',
      subaccountCode: 'ACCT_1',
      donationAccountNumber: '1111111111',
      donationAccountId: 'dva_old',
      endDate: new Date(Date.now() + 7 * 86400000),
    };

    beforeEach(() => {
      redis.del.mockResolvedValue(undefined);
      redis.delPattern.mockResolvedValue(undefined);
      prisma.user.findUnique.mockResolvedValue(null);
      paystack.createCustomer.mockResolvedValue({ customerCode: 'CUS_new' } as any);
      paystack.createDedicatedAccount.mockResolvedValue({
        accountId: 'dva_new',
        accountNumber: '2222222222',
        accountName: 'Test Campaign',
        bankName: 'Wema Bank',
      } as any);
    });

    it('reopens a COMPLETED campaign with a future end date, with a fresh donation account', async () => {
      prisma.campaign.findFirst.mockResolvedValue(completedCampaign);
      prisma.$transaction.mockResolvedValue([{ ...completedCampaign, status: 'LIVE' }]);

      const result = await service.resume('cmp_123', 'admin_1');

      expect(result.status).toBe('LIVE');
      expect(paystack.createDedicatedAccount).toHaveBeenCalled();
      // The legacy auto-completion never deactivated the old account — make sure it's off.
      expect(paystack.deactivateDedicatedAccount).toHaveBeenCalledWith('dva_old');
      expect(prisma.campaignReviewLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ action: 'RESUMED', fromStatus: 'COMPLETED' }),
        }),
      );
    });

    it('still reopens if the old donation account is already inactive', async () => {
      prisma.campaign.findFirst.mockResolvedValue(completedCampaign);
      prisma.$transaction.mockResolvedValue([{ ...completedCampaign, status: 'LIVE' }]);
      paystack.deactivateDedicatedAccount.mockRejectedValue(new Error('already inactive'));

      const result = await service.resume('cmp_123', 'admin_1');

      expect(result.status).toBe('LIVE');
    });

    it('refuses to make a campaign LIVE while its end date is in the past', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...completedCampaign,
        endDate: new Date(Date.now() - 86400000),
      });

      await expect(service.resume('cmp_123', 'admin_1')).rejects.toThrow('extend the end date');
      expect(paystack.createDedicatedAccount).not.toHaveBeenCalled();
    });

    it('applies the same end-date guard when resuming a PAUSED campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...completedCampaign,
        status: 'PAUSED',
        endDate: new Date(Date.now() - 86400000),
      });

      await expect(service.resume('cmp_123', 'admin_1')).rejects.toThrow(BadRequestException);
    });

    it('complete() deactivates the donation account and logs as a system action', async () => {
      const live = { ...completedCampaign, status: 'LIVE' };
      prisma.campaign.findFirst.mockResolvedValue(live);
      prisma.$transaction.mockResolvedValue([{ ...live, status: 'COMPLETED' }]);

      await service.complete('cmp_123', 'user_123', 'end date reached');

      expect(paystack.deactivateDedicatedAccount).toHaveBeenCalledWith('dva_old');
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ actorId: undefined }),
        }),
      );
      expect(prisma.campaignReviewLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ action: 'COMPLETED' }) }),
      );
      expect(redis.delPattern).toHaveBeenCalledWith('campaign:list:*');
    });
  });

  describe('recurring plans follow the campaign', () => {
    const liveCampaign = {
      ...mockCampaign,
      status: 'LIVE',
      subaccountCode: 'ACCT_1',
      donationAccountNumber: '1111111111',
      donationAccountId: 'dva_1',
      endDate: null,
    };

    beforeEach(() => {
      redis.del.mockResolvedValue(undefined);
      redis.delPattern.mockResolvedValue(undefined);
      prisma.user.findUnique.mockResolvedValue(null);
    });

    it('pauses ACTIVE plans and marks them pausedByCampaign when the campaign completes', async () => {
      prisma.campaign.findFirst.mockResolvedValue(liveCampaign);
      prisma.$transaction.mockResolvedValue([{ ...liveCampaign, status: 'COMPLETED' }]);
      prisma.recurringPlan.findMany.mockResolvedValue([
        { id: 'plan_1', gatewayPlanId: 'SUB_1', status: 'ACTIVE' },
      ] as any);

      await service.complete('cmp_123', 'user_123');

      expect(paystack.pauseSubscription).toHaveBeenCalledWith('SUB_1');
      expect(prisma.recurringPlan.update).toHaveBeenCalledWith({
        where: { id: 'plan_1' },
        data: { status: 'PAUSED', pausedByCampaign: true },
      });
    });

    it('keeps going when one plan fails to pause', async () => {
      prisma.campaign.findFirst.mockResolvedValue(liveCampaign);
      prisma.$transaction.mockResolvedValue([{ ...liveCampaign, status: 'PAUSED' }]);
      prisma.recurringPlan.findMany.mockResolvedValue([
        { id: 'plan_1', gatewayPlanId: 'SUB_1', status: 'ACTIVE' },
        { id: 'plan_2', gatewayPlanId: 'SUB_2', status: 'ACTIVE' },
      ] as any);
      paystack.pauseSubscription.mockRejectedValueOnce(new Error('Paystack down'));

      await service.pause('cmp_123', 'admin_1');

      expect(prisma.recurringPlan.update).toHaveBeenCalledTimes(1);
      expect(prisma.recurringPlan.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'plan_2' } }),
      );
    });

    it('resumes only campaign-paused plans when the campaign reopens', async () => {
      const paused = { ...liveCampaign, status: 'PAUSED' };
      prisma.campaign.findFirst.mockResolvedValue(paused);
      prisma.$transaction.mockResolvedValue([{ ...paused, status: 'LIVE' }]);
      paystack.createCustomer.mockResolvedValue({ customerCode: 'CUS_new' } as any);
      paystack.createDedicatedAccount.mockResolvedValue({
        accountId: 'dva_new',
        accountNumber: '2222222222',
        accountName: 'Test',
        bankName: 'Wema Bank',
      } as any);
      prisma.recurringPlan.findMany.mockResolvedValue([
        { id: 'plan_1', gatewayPlanId: 'SUB_1', status: 'PAUSED', pausedByCampaign: true },
      ] as any);
      paystack.resumeSubscription.mockResolvedValue('SUB_1b');

      await service.resume('cmp_123', 'admin_1');

      expect(prisma.recurringPlan.findMany).toHaveBeenCalledWith({
        where: { campaignId: 'cmp_123', status: 'PAUSED', pausedByCampaign: true },
      });
      expect(prisma.recurringPlan.update).toHaveBeenCalledWith({
        where: { id: 'plan_1' },
        data: { status: 'ACTIVE', pausedByCampaign: false, gatewayPlanId: 'SUB_1b' },
      });
    });

    it('cancels plans when the campaign is archived, without re-disabling campaign-paused ones', async () => {
      const paused = { ...liveCampaign, status: 'PAUSED' };
      prisma.campaign.findFirst.mockResolvedValue(paused);
      prisma.$transaction.mockResolvedValue([{ ...paused, status: 'ARCHIVED' }]);
      prisma.recurringPlan.findMany.mockResolvedValue([
        { id: 'plan_1', gatewayPlanId: 'SUB_1', status: 'PAUSED', pausedByCampaign: true },
      ] as any);

      await service.archive('cmp_123', 'admin_1');

      expect(paystack.cancelSubscription).not.toHaveBeenCalled();
      expect(prisma.recurringPlan.update).toHaveBeenCalledWith({
        where: { id: 'plan_1' },
        data: { status: 'CANCELLED', pausedByCampaign: false },
      });
    });
  });

  describe('concurrency and review guards', () => {
    beforeEach(() => {
      redis.del.mockResolvedValue(undefined);
      redis.delPattern.mockResolvedValue(undefined);
      prisma.user.findUnique.mockResolvedValue(null);
    });

    it('rejects a transition while another one holds the campaign lock', async () => {
      redis.acquireLock.mockResolvedValue(null);

      await expect(service.approve('cmp_123', 'admin_1')).rejects.toThrow(ConflictException);
      expect(prisma.campaign.findFirst).not.toHaveBeenCalled();
    });

    it('releases the lock even when the transition fails', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(service.approve('cmp_123', 'admin_1')).rejects.toThrow(NotFoundException);
      expect(redis.releaseLock).toHaveBeenCalledWith('campaign:transition:cmp_123', 'lock-token');
    });

    it('updates conditionally on the status it read, and maps a lost race to 409', async () => {
      const campaign = { ...mockCampaign, status: 'LIVE' };
      prisma.campaign.findFirst.mockResolvedValue(campaign);
      prisma.$transaction.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('Record not found', {
          code: 'P2025',
          clientVersion: 'test',
        }),
      );

      await expect(service.pause('cmp_123', 'admin_1')).rejects.toThrow(ConflictException);
      expect(prisma.campaign.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'cmp_123', status: 'LIVE' } }),
      );
    });

    it("refuses to publish a campaigner's DRAFT straight to LIVE", async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...mockCampaign,
        status: 'DRAFT',
        source: 'USER',
      });

      await expect(service.approve('cmp_123', 'admin_1')).rejects.toThrow(
        'must be submitted and reviewed',
      );
    });

    it('blocks a different admin from deciding a review that is actively claimed', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...mockCampaign,
        status: 'UNDER_REVIEW',
        reviewedById: 'admin_owner',
        reviewStartedAt: new Date(),
      });

      await expect(service.approve('cmp_123', 'admin_other')).rejects.toThrow(ConflictException);
      await expect(
        service.reject('cmp_123', 'admin_other', 'Not enough supporting documentation'),
      ).rejects.toThrow(ConflictException);
    });

    it('lets another admin take over a review whose claim has gone stale', async () => {
      const stale = {
        ...mockCampaign,
        status: 'UNDER_REVIEW',
        reviewedById: 'admin_owner',
        reviewStartedAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      };
      prisma.campaign.findFirst.mockResolvedValue(stale);
      prisma.$transaction.mockResolvedValue([{ ...stale, reviewedById: 'admin_other' }]);

      await service.startReview('cmp_123', 'admin_other');

      expect(prisma.campaign.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ reviewedById: 'admin_other' }),
        }),
      );
    });

    it('logs and notifies the real outcome when a rejection auto-archives', async () => {
      const campaign = {
        ...mockCampaign,
        status: 'UNDER_REVIEW',
        reviewedById: 'admin_1',
        reviewStartedAt: new Date(),
        resubmissionCount: 2,
      };
      prisma.campaign.findFirst.mockResolvedValue(campaign);
      prisma.$transaction.mockResolvedValue([{ ...campaign, status: 'ARCHIVED' }]);
      prisma.user.findUnique.mockResolvedValue({
        id: 'user_123',
        email: 'owner@example.com',
        firstName: 'Owner',
      } as any);

      await service.reject('cmp_123', 'admin_1', 'Documents still do not match the story');

      expect(prisma.campaignReviewLog.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ toStatus: 'ARCHIVED' }) }),
      );
      expect(notifications.enqueueEmail).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'CAMPAIGN_REJECTED', to: 'owner@example.com' }),
      );
    });
  });
});
