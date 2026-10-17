import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { CampaignsService } from '../campaigns.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';

const actor = { sub: 'admin_1', email: 'admin@infaq.ng', role: 'ADMIN' } as any;
const DAY = 86400000;

function campaign(overrides: Record<string, any> = {}) {
  return {
    id: 'cmp_1',
    slug: 'abc123',
    title: 'Test Campaign',
    status: 'LIVE',
    recipientType: 'INDIVIDUAL',
    endDate: new Date(Date.now() + DAY),
    deletedAt: null,
    ...overrides,
  } as any;
}

describe('CampaignsService.adminUpdate — end date handling', () => {
  let service: CampaignsService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;
  let verification: DeepMockProxy<CampaignVerificationService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    verification = mockDeep<CampaignVerificationService>();
    const auditLogs = mockDeep<AuditLogsService>();
    auditLogs.log.mockResolvedValue(undefined as any);
    redis.del.mockResolvedValue(undefined as any);
    redis.delPattern.mockResolvedValue(undefined as any);
    prisma.campaignOrganizationDetail.findUnique.mockResolvedValue(null);

    service = new CampaignsService(
      prisma as any,
      redis,
      mockDeep<NotificationsService>(),
      mockDeep<ConfigService>(),
      mockDeep<PaystackService>(),
      auditLogs,
      verification,
    );
  });

  it('reopens a COMPLETED campaign when the admin extends its end date', async () => {
    const newEnd = new Date(Date.now() + 30 * DAY).toISOString();
    prisma.campaign.findFirst.mockResolvedValue(
      campaign({ status: 'COMPLETED', endDate: new Date(Date.now() - DAY) }),
    );
    prisma.campaign.update.mockResolvedValue(campaign({ status: 'COMPLETED' }));
    verification.resume.mockResolvedValue(campaign({ status: 'LIVE' }));

    const result = await service.adminUpdate('cmp_1', { endDate: newEnd }, actor);

    expect(prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: 'cmp_1' },
      data: { endDate: new Date(newEnd) },
    });
    expect(verification.resume).toHaveBeenCalledWith(
      'cmp_1',
      'admin_1',
      'Reopened — end date extended by admin',
    );
    expect(result.status).toBe('LIVE');
  });

  it('reopens a COMPLETED campaign when the admin removes its end date', async () => {
    prisma.campaign.findFirst.mockResolvedValue(campaign({ status: 'COMPLETED' }));
    prisma.campaign.update.mockResolvedValue(campaign({ status: 'COMPLETED', endDate: null }));
    verification.resume.mockResolvedValue(campaign({ status: 'LIVE', endDate: null }));

    await service.adminUpdate('cmp_1', { endDate: null }, actor);

    expect(verification.resume).toHaveBeenCalled();
  });

  it('stores null (not 1970-01-01) when the end date is cleared', async () => {
    prisma.campaign.findFirst.mockResolvedValue(campaign());
    prisma.campaign.update.mockResolvedValue(campaign({ endDate: null }));

    await service.adminUpdate('cmp_1', { endDate: null }, actor);

    expect(prisma.campaign.update).toHaveBeenCalledWith({
      where: { id: 'cmp_1' },
      data: { endDate: null },
    });
  });

  it('does not touch status when a LIVE campaign end date is extended', async () => {
    prisma.campaign.findFirst.mockResolvedValue(campaign());
    prisma.campaign.update.mockResolvedValue(campaign());

    await service.adminUpdate(
      'cmp_1',
      { endDate: new Date(Date.now() + 10 * DAY).toISOString() },
      actor,
    );

    expect(verification.resume).not.toHaveBeenCalled();
  });

  it('does not reopen a COMPLETED campaign for edits that leave the end date alone', async () => {
    prisma.campaign.findFirst.mockResolvedValue(campaign({ status: 'COMPLETED' }));
    prisma.campaign.update.mockResolvedValue(campaign({ status: 'COMPLETED' }));

    await service.adminUpdate('cmp_1', { title: 'New title' }, actor);

    expect(verification.resume).not.toHaveBeenCalled();
  });

  it('rejects an end date in the past', async () => {
    prisma.campaign.findFirst.mockResolvedValue(campaign({ status: 'COMPLETED' }));

    await expect(
      service.adminUpdate('cmp_1', { endDate: new Date(Date.now() - DAY).toISOString() }, actor),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.campaign.update).not.toHaveBeenCalled();
  });

  it('invalidates the campaign list cache so the change shows immediately', async () => {
    prisma.campaign.findFirst.mockResolvedValue(campaign());
    prisma.campaign.update.mockResolvedValue(campaign());

    await service.adminUpdate('cmp_1', { title: 'New title' }, actor);

    expect(redis.del).toHaveBeenCalledWith('campaign:stats:abc123');
    expect(redis.delPattern).toHaveBeenCalledWith('campaign:list:*');
  });
});
