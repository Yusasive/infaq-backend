import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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
});
