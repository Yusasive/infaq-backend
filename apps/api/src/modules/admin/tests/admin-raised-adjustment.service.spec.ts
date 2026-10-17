import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentGateway, DonationStatus, DonorVisibility } from '@prisma/client';

import { AdminService } from '../admin.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';
import { AuthService } from '../../auth/auth.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const ACTOR_ID = 'admin_actor_001';
const CAMPAIGN_ID = 'cmp_abc123';
const CAMPAIGN_SLUG = 'save-kareemah-heart-surgery';

const liveCampaign = {
  id: CAMPAIGN_ID,
  slug: CAMPAIGN_SLUG,
  title: 'Help Save the Life of Our Sister Kareemah',
  status: 'LIVE',
  deletedAt: null,
  goalAmountKobo: 1_500_000_000n,
} as any;

function makeDonation(amountKobo: bigint, ref: string) {
  return {
    id: 'don_adj_001',
    campaignId: CAMPAIGN_ID,
    amountKobo,
    netAmountKobo: amountKobo,
    feeCoveredKobo: 0n,
    gatewayReference: ref,
    paymentGateway: PaymentGateway.MANUAL,
    status: DonationStatus.SUCCESSFUL,
    visibility: DonorVisibility.ANONYMOUS,
    donorName: 'Admin Adjustment',
    message: 'Offline bank transfer received on 2026-07-01',
  } as any;
}

// ─── Suite ───────────────────────────────────────────────────────────────────

describe('AdminService.adjustRaisedAmount', () => {
  let service: AdminService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;
  let capturedData: Record<string, any>;

  beforeEach(() => {
    capturedData = {};
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    redis.del.mockResolvedValue(undefined);

    // Capture the data passed to donation.create so we can assert on it
    (prisma.donation.create as any).mockImplementation(async (args: any) => {
      capturedData = args.data;
      return makeDonation(args.data.amountKobo, args.data.gatewayReference);
    });

    service = new AdminService(
      prisma as any,
      redis,
      mockDeep<CampaignVerificationService>(),
      mockDeep<AuthService>(),
      mockDeep<NotificationsService>(),
      mockDeep<ConfigService>(),
      mockDeep<any>(), // PaystackService — not used by this test suite
      mockDeep<AuditLogsService>(),
    );
  });

  // ── Happy path ─────────────────────────────────────────────────────────────

  describe('positive adjustment (offline donation received)', () => {
    it('creates a MANUAL SUCCESSFUL donation and returns correct summary', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);
      const amountNaira = 50_000;

      const result = await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        amountNaira,
        'Offline bank transfer received on 2026-07-01',
        ACTOR_ID,
      );

      expect(result.amountNaira).toBe(amountNaira);
      expect(result.amountKobo).toBe(String(amountNaira * 100));
      expect(result.campaignId).toBe(CAMPAIGN_ID);
      expect(result.donationId).toBe('don_adj_001');
    });

    it('saves MANUAL payment gateway on the donation record', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        5_000,
        'Correction for offline transfer',
        ACTOR_ID,
      );

      expect(capturedData.paymentGateway).toBe(PaymentGateway.MANUAL);
      expect(capturedData.status).toBe(DonationStatus.SUCCESSFUL);
      expect(capturedData.visibility).toBe(DonorVisibility.PUBLIC_ALL);
    });

    it('stores the reason as the donation message for audit trail', async () => {
      const reason = 'Correcting historical figure from old Paystack shop';
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(CAMPAIGN_ID, 1_000, reason, ACTOR_ID);

      expect(capturedData.message).toBe(reason);
    });

    it('sets donorName to "Admin Adjustment" to distinguish it from real donations', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(CAMPAIGN_ID, 1_000, 'Audit correction entry', ACTOR_ID);

      expect(capturedData.donorName).toBe('Admin Adjustment');
    });

    it('generates a unique gatewayReference with ADMIN_ADJ_ prefix', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(CAMPAIGN_ID, 1_000, 'Test adjustment entry', ACTOR_ID);

      expect(capturedData.gatewayReference).toMatch(/^ADMIN_ADJ_[a-z0-9]+$/i);
    });

    it('sets donorId to null (not linked to any user account)', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(CAMPAIGN_ID, 1_000, 'Audit correction entry', ACTOR_ID);

      expect(capturedData.donorId).toBeNull();
    });
  });

  describe('negative adjustment (correction / refund)', () => {
    it('creates a donation with negative amountKobo', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        -5_000,
        'Reversing duplicate seed entry from 2026-06-30',
        ACTOR_ID,
      );

      expect(capturedData.amountKobo).toBe(-500_000n);
    });

    it('sets netAmountKobo equal to amountKobo for adjustments', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        -2_000,
        'Removing erroneous seed entry test',
        ACTOR_ID,
      );

      expect(capturedData.netAmountKobo).toBe(capturedData.amountKobo);
    });
  });

  describe('kobo conversion accuracy', () => {
    it('correctly converts whole naira amounts to kobo', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        1_337_936,
        'Backfilling Kareemah campaign historical total',
        ACTOR_ID,
      );

      expect(capturedData.amountKobo).toBe(133_793_600n);
    });

    it('rounds fractional kobo correctly (Math.round)', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        500.499,
        'Testing rounding behaviour for fractions',
        ACTOR_ID,
      );

      expect(capturedData.amountKobo).toBe(50_050n); // Math.round(500.499 * 100) = 50050
    });

    it('sets feeCoveredKobo to zero (no gateway fee for manual entries)', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(CAMPAIGN_ID, 1_000, 'Audit correction entry', ACTOR_ID);

      expect(capturedData.feeCoveredKobo).toBe(0n);
    });
  });

  // ── Cache invalidation ─────────────────────────────────────────────────────

  describe('cache invalidation', () => {
    it('invalidates the campaign slug cache after adjustment', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        1_000,
        'Checking cache clearing here',
        ACTOR_ID,
      );

      // Keyed by slug under campaign:stats: — the key GET /campaigns/:slug actually caches.
      expect(redis.del).toHaveBeenCalledWith(`campaign:stats:${CAMPAIGN_SLUG}`);
    });

    it('invalidates the platform stats cache after adjustment', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        1_000,
        'Checking platform stats cache',
        ACTOR_ID,
      );

      expect(redis.del).toHaveBeenCalledWith('platform:stats');
    });

    it('invalidates the admin dashboard stats cache after adjustment', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        1_000,
        'Checking admin dashboard stats cache',
        ACTOR_ID,
      );

      expect(redis.del).toHaveBeenCalledWith('admin:dashboard:stats');
    });

    it('invalidates the public campaign list cache', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(
        CAMPAIGN_ID,
        1_000,
        'Checking list cache clearing',
        ACTOR_ID,
      );

      expect(redis.delPattern).toHaveBeenCalledWith('campaign:list:*');
    });

    it('gives two adjustments made in the same millisecond distinct references', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);
      const refs: string[] = [];
      prisma.donation.create.mockImplementation(((args: any) => {
        refs.push(args.data.gatewayReference);
        return Promise.resolve({ id: `don_${refs.length}`, ...args.data });
      }) as any);
      const now = Date.now();
      const spy = vi.spyOn(Date, 'now').mockReturnValue(now);

      await service.adjustRaisedAmount(CAMPAIGN_ID, 1_000, 'First same-ms adjustment', ACTOR_ID);
      await service.adjustRaisedAmount(CAMPAIGN_ID, 1_000, 'Second same-ms adjustment', ACTOR_ID);
      spy.mockRestore();

      expect(refs[0]).not.toBe(refs[1]);
    });
  });

  // ── Validation errors ──────────────────────────────────────────────────────

  describe('validation — zero amount', () => {
    it('throws BadRequestException when amountNaira is 0', async () => {
      await expect(
        service.adjustRaisedAmount(CAMPAIGN_ID, 0, 'This should fail validation', ACTOR_ID),
      ).rejects.toThrow(BadRequestException);
    });

    it('does NOT call prisma when amount is zero (fails fast)', async () => {
      await expect(
        service.adjustRaisedAmount(CAMPAIGN_ID, 0, 'Should fail early before DB', ACTOR_ID),
      ).rejects.toThrow();

      expect(prisma.campaign.findUnique).not.toHaveBeenCalled();
      expect(prisma.donation.create).not.toHaveBeenCalled();
    });
  });

  describe('validation — campaign not found', () => {
    it('throws NotFoundException when campaign does not exist', async () => {
      prisma.campaign.findUnique.mockResolvedValue(null);

      await expect(
        service.adjustRaisedAmount('non_existent_id', 5_000, 'Campaign does not exist', ACTOR_ID),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws NotFoundException for a soft-deleted campaign', async () => {
      prisma.campaign.findUnique.mockResolvedValue(null);

      await expect(
        service.adjustRaisedAmount(CAMPAIGN_ID, 5_000, 'Deleted campaign adjustment', ACTOR_ID),
      ).rejects.toThrow(NotFoundException);
    });

    it('does NOT create a donation when campaign is not found', async () => {
      prisma.campaign.findUnique.mockResolvedValue(null);

      await expect(
        service.adjustRaisedAmount('ghost_id', 5_000, 'Campaign missing from DB', ACTOR_ID),
      ).rejects.toThrow();

      expect(prisma.donation.create).not.toHaveBeenCalled();
    });
  });

  // ── Multiple adjustments accumulate ───────────────────────────────────────

  describe('multiple adjustments accumulate correctly', () => {
    it('each call creates a separate donation row (not overwriting the previous)', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      await service.adjustRaisedAmount(CAMPAIGN_ID, 10_000, 'First adjustment batch', ACTOR_ID);
      await service.adjustRaisedAmount(CAMPAIGN_ID, 5_000, 'Second adjustment batch', ACTOR_ID);

      expect(prisma.donation.create).toHaveBeenCalledTimes(2);
    });

    it('generates distinct gatewayReferences across sequential calls', async () => {
      prisma.campaign.findUnique.mockResolvedValue(liveCampaign);

      const refs: string[] = [];
      (prisma.donation.create as any).mockImplementation(async (args: any) => {
        refs.push(args.data.gatewayReference);
        return makeDonation(args.data.amountKobo, args.data.gatewayReference);
      });

      await service.adjustRaisedAmount(CAMPAIGN_ID, 10_000, 'First adjustment entry', ACTOR_ID);
      await new Promise((r) => setTimeout(r, 2));
      await service.adjustRaisedAmount(CAMPAIGN_ID, 5_000, 'Second adjustment entry', ACTOR_ID);

      expect(refs[0]).not.toBe(refs[1]);
    });
  });
});
