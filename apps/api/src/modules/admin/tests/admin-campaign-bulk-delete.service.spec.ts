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
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const OWNER_ID = 'user_owner_001';

const actor = {
  sub: 'super_admin_001',
  email: 'super@infaq.ng',
  role: UserRole.SUPER_ADMIN,
} as any;

const REASON = 'Bulk removal of spam submissions flagged 2026-07-27';

function makeCampaign(id: string, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id,
    slug: `slug-${id}`,
    title: `Campaign ${id}`,
    status: 'DRAFT',
    deletedAt: null,
    createdById: OWNER_ID,
    ...overrides,
  } as any;
}

// ─── Suite ───────────────────────────────────────────────────────────────────

describe('AdminService.bulkHardDeleteCampaigns', () => {
  let service: AdminService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;
  let notifications: DeepMockProxy<NotificationsService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    notifications = mockDeep<NotificationsService>();
    auditLogs = mockDeep<AuditLogsService>();

    redis.del.mockResolvedValue(undefined as any);
    notifications.createNotification.mockResolvedValue(undefined as any);
    auditLogs.log.mockResolvedValue(undefined as any);

    (prisma.$transaction as any).mockImplementation((cb: any) => cb(prisma));

    prisma.donation.count.mockResolvedValue(0 as any);
    prisma.withdrawal.count.mockResolvedValue(0 as any);
    prisma.recurringPlan.count.mockResolvedValue(0 as any);

    service = new AdminService(
      prisma as any,
      redis,
      mockDeep<CampaignVerificationService>(),
      mockDeep<AuthService>(),
      notifications,
      mockDeep<ConfigService>(),
      mockDeep<any>(), // PaystackService — not used by this suite
      auditLogs,
    );
  });

  // ── All succeed ─────────────────────────────────────────────────────────────

  describe('all campaigns deletable', () => {
    it('deletes every campaign and reports full success', async () => {
      const ids = ['cmp_1', 'cmp_2', 'cmp_3'];
      prisma.campaign.findFirst.mockImplementation(
        ({ where }: any) => makeCampaign(where.id) as any,
      );

      const result = await service.bulkHardDeleteCampaigns(ids, REASON, actor);

      expect(result.total).toBe(3);
      expect(result.deletedCount).toBe(3);
      expect(result.failedCount).toBe(0);
      expect(result.results).toEqual([
        { campaignId: 'cmp_1', deleted: true },
        { campaignId: 'cmp_2', deleted: true },
        { campaignId: 'cmp_3', deleted: true },
      ]);
      expect(prisma.campaign.delete).toHaveBeenCalledTimes(3);
    });

    it('writes one summary audit log for the whole batch', async () => {
      const ids = ['cmp_1', 'cmp_2'];
      prisma.campaign.findFirst.mockImplementation(
        ({ where }: any) => makeCampaign(where.id) as any,
      );

      await service.bulkHardDeleteCampaigns(ids, REASON, actor);

      // 2 per-campaign logs (from hardDeleteCampaign) + 1 batch summary log
      expect(auditLogs.log).toHaveBeenCalledTimes(3);
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'CAMPAIGN_BULK_HARD_DELETED',
          description: expect.stringContaining('2/2'),
          metadata: expect.objectContaining({ deletedCount: 2, failedCount: 0 }),
        }),
      );
    });

    it('notifies each campaign owner individually', async () => {
      const ids = ['cmp_1', 'cmp_2'];
      prisma.campaign.findFirst.mockImplementation(
        ({ where }: any) => makeCampaign(where.id) as any,
      );

      await service.bulkHardDeleteCampaigns(ids, REASON, actor);

      expect(notifications.createNotification).toHaveBeenCalledTimes(2);
    });
  });

  // ── Partial failure ─────────────────────────────────────────────────────────

  describe('mixed batch — one campaign has donation history, one does not exist', () => {
    it('deletes the eligible campaign and reports per-item failures without throwing', async () => {
      const ids = ['cmp_ok', 'cmp_has_donations', 'cmp_missing'];

      prisma.campaign.findFirst.mockImplementation(({ where }: any) => {
        if (where.id === 'cmp_missing') return null as any;
        return makeCampaign(where.id) as any;
      });
      prisma.donation.count.mockImplementation(
        ({ where }: any) => (where.campaignId === 'cmp_has_donations' ? 1 : 0) as any,
      );

      const result = await service.bulkHardDeleteCampaigns(ids, REASON, actor);

      expect(result.total).toBe(3);
      expect(result.deletedCount).toBe(1);
      expect(result.failedCount).toBe(2);

      const byId = Object.fromEntries(result.results.map((r) => [r.campaignId, r]));
      expect(byId['cmp_ok']).toEqual({ campaignId: 'cmp_ok', deleted: true });
      expect(byId['cmp_has_donations'].deleted).toBe(false);
      expect(byId['cmp_has_donations'].error).toMatch(/donation, withdrawal, or recurring-plan/);
      expect(byId['cmp_missing'].deleted).toBe(false);
      expect(byId['cmp_missing'].error).toMatch(/not found/i);
    });

    it('does not roll back the successful deletions when another item fails', async () => {
      const ids = ['cmp_ok', 'cmp_has_donations'];

      prisma.campaign.findFirst.mockImplementation(({ where }: any) => makeCampaign(where.id));
      prisma.donation.count.mockImplementation(
        ({ where }: any) => (where.campaignId === 'cmp_has_donations' ? 1 : 0) as any,
      );

      await service.bulkHardDeleteCampaigns(ids, REASON, actor);

      expect(prisma.campaign.delete).toHaveBeenCalledTimes(1);
      expect(prisma.campaign.delete).toHaveBeenCalledWith({ where: { id: 'cmp_ok' } });
    });
  });

  // ── De-duplication ───────────────────────────────────────────────────────────

  describe('duplicate IDs in the request', () => {
    it('only processes each unique campaign ID once', async () => {
      prisma.campaign.findFirst.mockImplementation(({ where }: any) => makeCampaign(where.id));

      const result = await service.bulkHardDeleteCampaigns(
        ['cmp_1', 'cmp_1', 'cmp_1'],
        REASON,
        actor,
      );

      expect(result.total).toBe(1);
      expect(prisma.campaign.delete).toHaveBeenCalledTimes(1);
    });
  });
});
