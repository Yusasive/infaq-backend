import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { ConfigService } from '@nestjs/config';
import { CampaignStatus } from '@prisma/client';

import { CampaignsService } from '../campaigns.service';
import { CampaignSortBy } from '../dto/query-campaigns.dto';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';

describe('CampaignsService — Discovery & Shares (INF-201)', () => {
  let service: CampaignsService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;
  let redisSetMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    redisSetMock = vi.fn().mockResolvedValue('OK');

    (redis.getJson as any).mockResolvedValue(null);
    (redis.setJson as any).mockResolvedValue(undefined);
    (redis.del as any).mockResolvedValue(undefined);
    (redis.getClient as any).mockReturnValue({ set: redisSetMock });

    service = new CampaignsService(
      prisma as any,
      redis,
      mockDeep<NotificationsService>(),
      mockDeep<ConfigService>(),
      mockDeep<PaystackService>(),
      mockDeep<AuditLogsService>(),
      mockDeep<CampaignVerificationService>(),
    );
  });

  describe('recordShare', () => {
    it('increments shareCount in Postgres on first share from an IP and invalidates stats cache', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        id: 'cmp_1',
        slug: 'ramadan-water',
        shareCount: 4,
      } as any);
      prisma.campaign.update.mockResolvedValue({ shareCount: 5 } as any);

      const res = await service.recordShare('cmp_1', '1.2.3.4');

      expect(res).toEqual({ shares: 5 });
      expect(redisSetMock).toHaveBeenCalledWith(
        'share:dedupe:cmp_1:1.2.3.4',
        '1',
        'EX',
        3600,
        'NX',
      );
      expect(prisma.campaign.update).toHaveBeenCalledWith({
        where: { id: 'cmp_1' },
        data: { shareCount: { increment: 1 } },
        select: { shareCount: true },
      });
      expect(redis.del).toHaveBeenCalledWith('campaign:stats:ramadan-water');
    });

    it('deduplicates repeated shares from the same IP within the hour without hitting DB update', async () => {
      redisSetMock.mockResolvedValue(null);
      prisma.campaign.findFirst.mockResolvedValue({
        id: 'cmp_1',
        slug: 'ramadan-water',
        shareCount: 5,
      } as any);

      const res = await service.recordShare('cmp_1', '1.2.3.4');

      expect(res).toEqual({ shares: 5 });
      expect(prisma.campaign.update).not.toHaveBeenCalled();
    });
  });

  describe('findAll SQL search & advanced sorts', () => {
    it('executes SQL search/sort path for q + sort=trending and returns enriched results', async () => {
      prisma.$queryRaw
        .mockResolvedValueOnce([{ id: 'cmp_1' }] as any)
        .mockResolvedValueOnce([{ count: 1n }] as any);
      prisma.campaign.findMany.mockResolvedValue([
        {
          id: 'cmp_1',
          slug: 'borehole',
          title: 'Clean Water Borehole',
          recipientType: 'CHARITY',
          status: CampaignStatus.LIVE,
          isFeatured: true,
          shareCount: 12,
          createdBy: { firstName: 'Amina', lastName: 'Bello' },
          organizationDetail: null,
        },
      ] as any);
      (prisma.donation.groupBy as any).mockResolvedValue([
        { campaignId: 'cmp_1', _sum: { amountKobo: 2_500_000n } },
      ]);

      const res: any = await service.findAll({
        q: 'borehole',
        sort: CampaignSortBy.TRENDING,
        isFeatured: true,
        page: 1,
        limit: 12,
      });

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
      expect(res.data).toHaveLength(1);
      expect(res.data[0].amountRaisedKobo).toBe('2500000');
      expect(res.data[0].shareCount).toBe(12);
      expect(res.meta.total).toBe(1);
    });
  });
});
