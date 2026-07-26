import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { ConflictException, NotFoundException } from '@nestjs/common';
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

const CAMPAIGN_ID = 'cmp_delete_target';
const CAMPAIGN_SLUG = 'duplicate-submission';
const OWNER_ID = 'user_owner_001';

const actor = {
  sub: 'super_admin_001',
  email: 'super@infaq.ng',
  role: UserRole.SUPER_ADMIN,
} as any;

const deletableCampaign = {
  id: CAMPAIGN_ID,
  slug: CAMPAIGN_SLUG,
  title: 'Duplicate Test Campaign',
  status: 'DRAFT',
  deletedAt: null,
  createdById: OWNER_ID,
} as any;

const REASON = 'Duplicate submission of an already-published campaign';

// ─── Suite ───────────────────────────────────────────────────────────────────

describe('AdminService.hardDeleteCampaign', () => {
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

    // Interactive transactions run the callback against the same mocked client.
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

  // ── Happy path ─────────────────────────────────────────────────────────────

  describe('campaign with no financial history', () => {
    it('deletes the campaign and returns { deleted: true, campaignId }', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);

      const result = await service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor);

      expect(result).toEqual({ deleted: true, campaignId: CAMPAIGN_ID });
      expect(prisma.campaign.delete).toHaveBeenCalledWith({ where: { id: CAMPAIGN_ID } });
    });

    it('deletes all non-financial child rows before deleting the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);

      await service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor);

      expect(prisma.campaignReviewLog.deleteMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
      });
      expect(prisma.notificationPreference.deleteMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
      });
      expect(prisma.campaignDocument.deleteMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
      });
      expect(prisma.campaignMilestone.deleteMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
      });
      expect(prisma.campaignUpdate.deleteMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
      });
      expect(prisma.campaignBankDetail.deleteMany).toHaveBeenCalledWith({
        where: { campaignId: CAMPAIGN_ID },
      });
    });

    it('notifies the campaign owner with the reason', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);

      await service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor);

      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: OWNER_ID,
          metadata: expect.objectContaining({ reason: REASON }),
        }),
      );
    });

    it('writes an audit log entry with the reason and actor', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);

      await service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor);

      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: actor.sub,
          targetType: 'Campaign',
          targetId: CAMPAIGN_ID,
          description: expect.stringContaining(REASON),
        }),
      );
    });

    it('invalidates campaign and platform caches', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);

      await service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor);

      expect(redis.del).toHaveBeenCalledWith(`campaign:${CAMPAIGN_SLUG}`);
      expect(redis.del).toHaveBeenCalledWith(`campaign:stats:${CAMPAIGN_SLUG}`);
      expect(redis.del).toHaveBeenCalledWith('platform:stats');
      expect(redis.del).toHaveBeenCalledWith('admin:dashboard:stats');
    });
  });

  // ── Guard: financial history must block hard delete ───────────────────────

  describe('campaign with donation history', () => {
    it('throws ConflictException and does not delete the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);
      prisma.donation.count.mockResolvedValue(1 as any);

      await expect(service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor)).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.campaign.delete).not.toHaveBeenCalled();
    });
  });

  describe('campaign with withdrawal history', () => {
    it('throws ConflictException and does not delete the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);
      prisma.withdrawal.count.mockResolvedValue(1 as any);

      await expect(service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor)).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.campaign.delete).not.toHaveBeenCalled();
    });
  });

  describe('campaign with an active recurring plan', () => {
    it('throws ConflictException and does not delete the campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(deletableCampaign);
      prisma.recurringPlan.count.mockResolvedValue(1 as any);

      await expect(service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor)).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.campaign.delete).not.toHaveBeenCalled();
    });
  });

  // ── Not found ───────────────────────────────────────────────────────────────

  describe('campaign not found', () => {
    it('throws NotFoundException when the campaign does not exist', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(service.hardDeleteCampaign('ghost_id', REASON, actor)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws NotFoundException for an already soft-deleted campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(service.hardDeleteCampaign(CAMPAIGN_ID, REASON, actor)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('does not start a transaction when the campaign is not found', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(service.hardDeleteCampaign('ghost_id', REASON, actor)).rejects.toThrow();

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });
});
