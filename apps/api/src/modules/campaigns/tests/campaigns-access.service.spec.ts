import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { CampaignsService } from '../campaigns.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';

const OWNER = 'owner_1';
const actor = { sub: 'admin_1', email: 'admin@infaq.ng', role: 'ADMIN' } as any;
const bankDto = {
  accountNumber: '0123456789',
  bankCode: '044',
  bankName: 'Access Bank',
} as any;

function campaign(overrides: Record<string, any> = {}) {
  return {
    id: 'cmp_1',
    slug: 'abc123',
    title: 'Test Campaign',
    status: 'DRAFT',
    recipientType: 'INDIVIDUAL',
    createdById: OWNER,
    subaccountCode: null,
    deletedAt: null,
    ...overrides,
  } as any;
}

describe('CampaignsService — access and integrity guards', () => {
  let service: CampaignsService;
  let prisma: DeepMockProxy<PrismaService>;
  let paystack: DeepMockProxy<PaystackService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    paystack = mockDeep<PaystackService>();
    const redis = mockDeep<RedisService>();
    redis.getJson.mockResolvedValue(null);
    const config = mockDeep<ConfigService>();
    config.getOrThrow.mockReturnValue('a'.repeat(64));
    const auditLogs = mockDeep<AuditLogsService>();
    auditLogs.log.mockResolvedValue(undefined as any);
    paystack.resolveAccountNumber.mockResolvedValue({ accountName: 'OWNER NAME' } as any);

    service = new CampaignsService(
      prisma as any,
      redis,
      mockDeep<NotificationsService>(),
      config,
      paystack,
      auditLogs,
      mockDeep<CampaignVerificationService>(),
    );
  });

  describe('public campaign page (findBySlug)', () => {
    it('only resolves publicly visible statuses', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(service.findBySlug('draft-slug')).rejects.toThrow(NotFoundException);
      expect(prisma.campaign.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: { in: ['LIVE', 'PAUSED', 'COMPLETED'] },
          }),
        }),
      );
    });

    it('selects an explicit allow-list — no internal fields, no document URLs, no org contact', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await service.findBySlug('abc123').catch(() => undefined);

      const { select } = (prisma.campaign.findFirst as any).mock.calls[0][0];
      expect(select).toBeDefined();
      for (const field of [
        'subaccountCode',
        'donationAccountCustomerCode',
        'donationAccountId',
        'rejectionReason',
        'reviewedById',
        'createdById',
      ]) {
        expect(select[field]).toBeUndefined();
      }
      expect(select.documents).toEqual({ select: { id: true, label: true, fileType: true } });
      expect(select.organizationDetail).toEqual({
        select: { organizationName: true, organizationType: true },
      });
      expect(select.updates.where).toEqual({ status: 'PUBLISHED' });
    });
  });

  describe('campaigner bank details', () => {
    it.each(['PENDING_REVIEW', 'UNDER_REVIEW', 'LIVE', 'PAUSED'])(
      'refuses to change the payout account once the campaign is %s',
      async (status) => {
        prisma.campaign.findFirst.mockResolvedValue(campaign({ status }));

        await expect(service.upsertBankDetails('cmp_1', OWNER, bankDto)).rejects.toThrow(
          ForbiddenException,
        );
        expect(prisma.campaignBankDetail.upsert).not.toHaveBeenCalled();
      },
    );

    it('allows it on a draft', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaign());
      prisma.campaignBankDetail.upsert.mockResolvedValue({} as any);

      await service.upsertBankDetails('cmp_1', OWNER, bankDto);

      expect(prisma.campaignBankDetail.upsert).toHaveBeenCalled();
    });
  });

  describe('admin bank details', () => {
    it('updates the Paystack subaccount before the DB so payouts follow the new account', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        campaign({ status: 'LIVE', subaccountCode: 'ACCT_1' }),
      );
      prisma.campaignBankDetail.upsert.mockResolvedValue({} as any);

      await service.adminUpsertBankDetails('cmp_1', bankDto, actor);

      expect(paystack.updateSubaccount).toHaveBeenCalledWith('ACCT_1', {
        bankCode: '044',
        accountNumber: '0123456789',
      });
      const paystackOrder = (paystack.updateSubaccount as any).mock.invocationCallOrder[0];
      const dbOrder = (prisma.campaignBankDetail.upsert as any).mock.invocationCallOrder[0];
      expect(paystackOrder).toBeLessThan(dbOrder);
    });

    it('leaves the DB untouched if Paystack rejects the new account', async () => {
      prisma.campaign.findFirst.mockResolvedValue(
        campaign({ status: 'LIVE', subaccountCode: 'ACCT_1' }),
      );
      paystack.updateSubaccount.mockRejectedValue(new Error('Invalid account'));

      await expect(service.adminUpsertBankDetails('cmp_1', bankDto, actor)).rejects.toThrow(
        'Invalid account',
      );
      expect(prisma.campaignBankDetail.upsert).not.toHaveBeenCalled();
    });
  });

  describe('campaigner documents', () => {
    it('refuses new documents once the campaign has been submitted', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaign({ status: 'UNDER_REVIEW' }));

      await expect(
        service.addDocument('cmp_1', OWNER, { url: 'u', publicId: 'p', fileType: 'pdf' } as any),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.campaignDocument.create).not.toHaveBeenCalled();
    });
  });

  describe('milestones', () => {
    it('rejects milestone ids that belong to another campaign without touching anything', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaign());
      prisma.campaign.update.mockResolvedValue(campaign());
      prisma.campaignMilestone.findMany.mockResolvedValue([{ id: 'ms_mine' }] as any);

      await expect(
        service.update('cmp_1', OWNER, {
          milestones: [
            { id: 'ms_mine', label: 'Mine', targetKobo: 100 },
            { id: 'ms_someone_elses', label: 'Hijack', targetKobo: 1 },
          ],
        } as any),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.campaignMilestone.deleteMany).not.toHaveBeenCalled();
      expect(prisma.campaignMilestone.update).not.toHaveBeenCalled();
    });

    it('scopes milestone updates to the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(campaign());
      prisma.campaign.update.mockResolvedValue(campaign());
      prisma.campaignMilestone.findMany.mockResolvedValue([{ id: 'ms_mine' }] as any);
      prisma.$transaction.mockResolvedValue([] as any);
      prisma.campaignOrganizationDetail.findUnique.mockResolvedValue(null);

      await service.update('cmp_1', OWNER, {
        milestones: [{ id: 'ms_mine', label: 'Mine', targetKobo: 100 }],
      } as any);

      expect(prisma.campaignMilestone.update).toHaveBeenCalledWith({
        where: { id: 'ms_mine', campaignId: 'cmp_1' },
        data: { label: 'Mine', targetKobo: 100n },
      });
    });
  });
});
