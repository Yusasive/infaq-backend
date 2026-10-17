import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@infaq/types';

import { AdminService } from '../admin.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';
import { AuthService } from '../../auth/auth.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

const CAMPAIGN_ID = 'cmp_1';
const actor = { sub: 'super_1', email: 'super@infaq.ng', role: UserRole.SUPER_ADMIN } as any;

describe('AdminService — campaign integrity fixes', () => {
  let service: AdminService;
  let prisma: DeepMockProxy<PrismaService>;
  let paystack: DeepMockProxy<PaystackService>;
  let notifications: DeepMockProxy<NotificationsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    paystack = mockDeep<PaystackService>();
    notifications = mockDeep<NotificationsService>();
    const config = mockDeep<ConfigService>();
    config.get.mockImplementation(((key: string) =>
      key === 'APP_URL' ? 'https://infaq.ng' : undefined) as any);
    (prisma.$transaction as any).mockImplementation((cb: any) => cb(prisma));

    service = new AdminService(
      prisma as any,
      mockDeep<RedisService>(),
      mockDeep<CampaignVerificationService>(),
      mockDeep<AuthService>(),
      notifications,
      config,
      paystack,
      mockDeep<AuditLogsService>(),
    );
  });

  describe('hardDeleteCampaign', () => {
    beforeEach(() => {
      prisma.donation.count.mockResolvedValue(0 as any);
      prisma.withdrawal.count.mockResolvedValue(0 as any);
      prisma.recurringPlan.count.mockResolvedValue(0 as any);
    });

    it('removes the organisation detail row (RESTRICT FK) before the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        id: CAMPAIGN_ID,
        slug: 's',
        title: 'Org Campaign',
        createdById: 'owner',
        donationAccountId: null,
      } as any);

      await service.hardDeleteCampaign(CAMPAIGN_ID, 'Duplicate organisation campaign', actor);

      expect(prisma.campaignOrganizationDetail.deleteMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
      });
      const orgOrder = (prisma.campaignOrganizationDetail.deleteMany as any).mock
        .invocationCallOrder[0];
      const campaignOrder = (prisma.campaign.delete as any).mock.invocationCallOrder[0];
      expect(orgOrder).toBeLessThan(campaignOrder);
    });

    it('deactivates the donation account after deleting', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        id: CAMPAIGN_ID,
        slug: 's',
        title: 'Campaign',
        createdById: 'owner',
        donationAccountId: 'dva_1',
      } as any);

      await service.hardDeleteCampaign(CAMPAIGN_ID, 'Duplicate campaign with an account', actor);

      expect(paystack.deactivateDedicatedAccount).toHaveBeenCalledWith('dva_1');
    });

    it('does not deactivate anything when the delete is blocked', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        id: CAMPAIGN_ID,
        donationAccountId: 'dva_1',
      } as any);
      prisma.donation.count.mockResolvedValue(3 as any);

      await expect(
        service.hardDeleteCampaign(CAMPAIGN_ID, 'Has donations so must not delete', actor),
      ).rejects.toThrow();
      expect(paystack.deactivateDedicatedAccount).not.toHaveBeenCalled();
    });
  });

  describe('campaign update recipients', () => {
    function pendingUpdate() {
      prisma.campaignUpdate.findUnique.mockResolvedValue({
        id: 'upd_1',
        campaignId: CAMPAIGN_ID,
        title: 'Week 1 progress',
        status: 'PENDING',
      } as any);
      prisma.campaign.findUnique.mockResolvedValue({ title: 'Campaign', slug: 'abc' } as any);
      prisma.user.findMany.mockImplementation(((args: any) =>
        Promise.resolve(
          args.where.id.in.map((id: string) => ({ id, email: `${id}@x.com`, firstName: id })),
        )) as any);
    }

    function emailedUsers(): string[] {
      const batch = (notifications.enqueueEmailBatch as any).mock.calls[0]?.[0] ?? [];
      return batch.map((e: any) => e.to.replace('@x.com', '')).sort();
    }

    it("emails this campaign's donors and explicit followers, not every opted-in user", async () => {
      pendingUpdate();
      prisma.donation.findMany.mockResolvedValue([{ donorId: 'donor_a' }] as any);
      prisma.notificationPreference.findMany.mockResolvedValue([
        { userId: 'donor_a', campaignId: null, enabled: true },
        { userId: 'follower_b', campaignId: CAMPAIGN_ID, enabled: true },
      ] as any);

      await service.approveUpdate('upd_1', 'admin_1');

      expect(emailedUsers()).toEqual(['donor_a', 'follower_b']);
      // Global preferences are only fetched for this campaign's donors.
      expect(prisma.notificationPreference.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [{ campaignId: CAMPAIGN_ID }, { campaignId: null, userId: { in: ['donor_a'] } }],
          }),
        }),
      );
    });

    it('a per-campaign opt-out beats an enabled global preference', async () => {
      pendingUpdate();
      prisma.donation.findMany.mockResolvedValue([{ donorId: 'donor_a' }] as any);
      prisma.notificationPreference.findMany.mockResolvedValue([
        { userId: 'donor_a', campaignId: null, enabled: true },
        { userId: 'donor_a', campaignId: CAMPAIGN_ID, enabled: false },
      ] as any);

      await service.approveUpdate('upd_1', 'admin_1');

      expect(notifications.enqueueEmailBatch).not.toHaveBeenCalled();
    });

    it('donors with no preferences at all get the default (enabled) and an absolute link', async () => {
      pendingUpdate();
      prisma.donation.findMany.mockResolvedValue([{ donorId: 'donor_a' }] as any);
      prisma.notificationPreference.findMany.mockResolvedValue([]);

      await service.approveUpdate('upd_1', 'admin_1');

      expect(emailedUsers()).toEqual(['donor_a']);
      const [email] = (notifications.enqueueEmailBatch as any).mock.calls[0][0];
      expect(email.payload.campaignUrl).toBe('https://infaq.ng/campaigns/abc');
    });
  });

  describe('exportDonorsCSV', () => {
    it('escapes quotes and neutralises spreadsheet formulas', async () => {
      prisma.donation.findMany.mockResolvedValue([
        {
          id: 'd1',
          donorName: '=HYPERLINK("http://evil","x")',
          donorEmail: 'a@b.com',
          visibility: 'PUBLIC_ALL',
          amountKobo: 100n,
          currency: 'NGN',
          createdAt: new Date('2026-01-01T00:00:00Z'),
          gatewayReference: 'INF-1',
        },
      ] as any);

      const csv = await service.exportDonorsCSV(CAMPAIGN_ID);
      const row = csv.split('\n')[1];

      expect(row).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`);
    });
  });

  describe('reconcilePaystackDonations — bank transfers', () => {
    it('matches a metadata-less transfer to its campaign by the donation account customer', async () => {
      paystack.listTransactions.mockResolvedValue({
        data: [
          {
            reference: 'DVA_REF_1',
            amount: 500_000,
            currency: 'NGN',
            status: 'success',
            createdAt: '2026-10-01T10:00:00Z',
            customer: { email: 'donation+cmp_1-ab12@infaq.ng', customerCode: 'CUS_dva' },
            metadata: {},
          },
        ],
        meta: { total: 1, page: 1, pageCount: 1 },
      } as any);
      prisma.donation.findUnique.mockResolvedValue(null);
      prisma.campaign.findUnique.mockImplementation(((args: any) =>
        Promise.resolve(
          args.where.donationAccountCustomerCode === 'CUS_dva'
            ? { id: CAMPAIGN_ID }
            : { slug: 'abc' },
        )) as any);

      const result = await service.reconcilePaystackDonations(false);

      expect(result.newCreated).toBe(1);
      expect(result.skipped).toBe(0);
      expect(prisma.donation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          campaignId: CAMPAIGN_ID,
          gatewayReference: 'DVA_REF_1',
          amountKobo: 500_000n,
          netAmountKobo: 500_000n,
          // never the synthetic donation+...@infaq.ng customer email
          donorEmail: null,
        }),
      });
    });
  });
});
