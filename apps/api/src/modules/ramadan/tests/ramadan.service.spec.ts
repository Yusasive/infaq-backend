import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { RamadanSeasonStatus } from '@prisma/client';
import { JwtPayload, UserRole } from '@infaq/types';

import { RamadanService, RAMADAN_ACTIVE_CACHE_KEY } from '../ramadan.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

const ADMIN_ACTOR: JwtPayload = {
  sub: 'admin_1',
  email: 'admin@infaq.ng',
  role: UserRole.ADMIN,
  isCampaigner: false,
  jti: 'jti_1',
};

describe('RamadanService', () => {
  let service: RamadanService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    auditLogs = mockDeep<AuditLogsService>();

    (redis.getJson as any).mockResolvedValue(null);
    (redis.setJson as any).mockResolvedValue(undefined);
    (redis.del as any).mockResolvedValue(undefined);
    (redis.delPattern as any).mockResolvedValue(undefined);
    auditLogs.log.mockResolvedValue(undefined as any);

    service = new RamadanService(prisma as any, redis, auditLogs);
  });

  describe('getActiveSeason', () => {
    it('returns a clear inactive state when no season is published', async () => {
      prisma.ramadanSeason.findFirst.mockResolvedValue(null);

      const res = await service.getActiveSeason();

      expect(res).toEqual({
        active: false,
        season: null,
        campaigns: [],
        webinars: [],
      });
      expect(redis.setJson).toHaveBeenCalledWith(RAMADAN_ACTIVE_CACHE_KEY, res, 30);
    });

    it('returns active season with ordered live campaigns, badges, accurate milestone, and webinars', async () => {
      prisma.ramadanSeason.findFirst.mockResolvedValue({
        id: 'season_2027',
        year: 2027,
        name: 'Ramadan 1448 AH (2027)',
        slug: 'ramadan-2027',
        description: 'Give this Ramadan',
        startDate: new Date('2027-02-08T00:00:00Z'),
        endDate: new Date('2027-03-10T23:59:59Z'),
        goalAmountKobo: 10_000_000n,
        currency: 'NGN',
        status: RamadanSeasonStatus.PUBLISHED,
        publishedAt: new Date('2027-02-01T00:00:00Z'),
        campaigns: [
          {
            id: 'assign_1',
            displayOrder: 0,
            campaignType: { id: 'type_1', name: 'Iftar', slug: 'iftar' },
            campaign: {
              id: 'cmp_1',
              slug: 'iftar-packs',
              title: 'Iftar Packs',
              tagline: 'Feed families',
              status: 'LIVE',
              causeType: 'HUMANITARIAN',
              givingType: 'SADAQAH',
              isZakatEligible: false,
              goalAmountKobo: 5_000_000n,
              currency: 'NGN',
              recipientType: 'CHARITY',
              location: 'Lagos',
              urgencyLevel: 'HIGH',
              endDate: null,
              coverImages: ['https://res.cloudinary.com/demo/image/upload/a.jpg'],
              isRamadan: true,
              tags: ['iftar'],
              targetReachedAt: null,
              verifiedAt: new Date(),
              createdAt: new Date(),
              createdBy: { id: 'u1', firstName: 'Amina', lastName: 'Bello', avatarUrl: null },
              organizationDetail: { organizationName: 'Al-Noor Relief', organizationType: 'NGO' },
              _count: { donations: 12 },
            },
          },
        ],
        webinars: [
          {
            id: 'web_1',
            title: 'Last 10 Nights Reflections',
            description: 'Join live',
            scheduledAt: new Date('2027-02-28T19:00:00Z'),
            endAt: new Date('2027-02-28T20:00:00Z'),
            speakers: ['Sheikh Abdullah'],
            attendanceUrl: 'https://zoom.us/j/123',
            displayOrder: 0,
          },
        ],
      } as any);

      prisma.$transaction.mockResolvedValue([
        { _sum: { amountKobo: 2_500_000n } },
        [{ donorEmail: 'a@test.com' }, { donorEmail: 'b@test.com' }],
        3,
      ] as any);
      (prisma.donation.groupBy as any).mockResolvedValue([
        { campaignId: 'cmp_1', _sum: { amountKobo: 2_500_000n } },
      ]);

      const res: any = await service.getActiveSeason();

      expect(res.active).toBe(true);
      expect(res.season.totalRaisedKobo).toBe('2500000');
      expect(res.season.goalAmountKobo).toBe('10000000');
      expect(res.season.percentFunded).toBe(25);
      expect(res.season.donorCount).toBe(5);
      expect(res.campaigns[0].badge).toEqual({ id: 'type_1', name: 'Iftar', slug: 'iftar' });
      expect(res.campaigns[0].campaign.organizerName).toBe('Al-Noor Relief');
      expect(res.webinars).toHaveLength(1);
      expect(res.webinars[0].attendanceUrl).toBe('https://zoom.us/j/123');
    });
  });

  describe('adminCreateSeason', () => {
    it('rejects endDate on or before startDate', async () => {
      await expect(
        service.adminCreateSeason(
          {
            year: 2027,
            name: 'Ramadan 2027',
            startDate: '2027-03-10T00:00:00Z',
            endDate: '2027-02-08T00:00:00Z',
            goalAmountKobo: 5_000_000,
          },
          ADMIN_ACTOR,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('prevents publishing a second season while one is already PUBLISHED', async () => {
      prisma.ramadanSeason.findFirst.mockResolvedValue({
        id: 'season_2026',
        name: 'Ramadan 2026',
        year: 2026,
      } as any);

      await expect(
        service.adminCreateSeason(
          {
            year: 2027,
            name: 'Ramadan 2027',
            startDate: '2027-02-08T00:00:00Z',
            endDate: '2027-03-10T00:00:00Z',
            goalAmountKobo: 5_000_000,
            status: RamadanSeasonStatus.PUBLISHED,
          },
          ADMIN_ACTOR,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('computeSeasonMetrics', () => {
    it('clamps negative net adjustment totals to 0 and computes percentFunded accurately', async () => {
      prisma.$transaction.mockResolvedValue([{ _sum: { amountKobo: -50_000n } }, [], 0] as any);

      const metrics = await service.computeSeasonMetrics('season_2027', 1_000_000n);

      expect(metrics).toEqual({
        totalRaisedKobo: '0',
        percentFunded: 0,
        donorCount: 0,
      });
    });
  });

  describe('unassignCampaign', () => {
    it('removes the season assignment without modifying Donation attribution rows', async () => {
      prisma.ramadanSeasonCampaign.findUnique.mockResolvedValue({ id: 'assign_1' } as any);
      prisma.ramadanSeasonCampaign.delete.mockResolvedValue({ id: 'assign_1' } as any);

      const res = await service.unassignCampaign('season_2027', 'cmp_1', ADMIN_ACTOR);

      expect(res).toEqual({ unassigned: true });
      expect(prisma.ramadanSeasonCampaign.delete).toHaveBeenCalledWith({
        where: { seasonId_campaignId: { seasonId: 'season_2027', campaignId: 'cmp_1' } },
      });
      expect(prisma.donation.updateMany).not.toHaveBeenCalled();
    });
  });
});
