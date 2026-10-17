import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { ConfigService } from '@nestjs/config';
import { CauseType, GivingType, RecipientType } from '@prisma/client';

import { CampaignsService } from '../campaigns.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';

const USER_ID = 'user_123';

const dto = {
  title: 'Help Rebuild Masjid Al-Noor',
  tagline: 'Support the reconstruction of our community masjid after the fire.',
  story: 'A'.repeat(120),
  causeType: CauseType.MASJID,
  givingType: GivingType.SADAQAH,
  goalAmountKobo: 10_000_000,
  recipientType: RecipientType.CHARITY,
  coverImages: ['https://res.cloudinary.com/x/y.jpg'],
} as any;

describe('CampaignsService.create — abuse-investigation audit trail', () => {
  let service: CampaignsService;
  let prisma: DeepMockProxy<PrismaService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    auditLogs = mockDeep<AuditLogsService>();

    prisma.user.findUnique.mockResolvedValue({ campaignerTier: 'BASIC' } as any);
    prisma.campaign.create.mockResolvedValue({
      id: 'cmp_new',
      slug: 'help-rebuild-masjid-al-noor',
      title: dto.title,
    } as any);
    prisma.user.update.mockResolvedValue({} as any);
    auditLogs.log.mockResolvedValue(undefined as any);

    service = new CampaignsService(
      prisma as any,
      mockDeep<RedisService>(),
      mockDeep<NotificationsService>(),
      mockDeep<ConfigService>(),
      mockDeep<PaystackService>(),
      auditLogs,
      mockDeep<CampaignVerificationService>(),
    );
  });

  it('writes a CAMPAIGN_CREATED audit log entry with the actor and campaign identity', async () => {
    await service.create(USER_ID, dto);

    expect(auditLogs.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: USER_ID,
        action: 'CAMPAIGN_CREATED',
        targetType: 'Campaign',
        targetId: 'cmp_new',
      }),
    );
  });

  it('includes the IP and user agent when clientInfo is provided', async () => {
    await service.create(USER_ID, dto, { ipAddress: '203.0.113.7', userAgent: 'curl/8.0' });

    expect(auditLogs.log).toHaveBeenCalledWith(
      expect.objectContaining({ ipAddress: '203.0.113.7', userAgent: 'curl/8.0' }),
    );
  });

  it('still creates the campaign and does not throw when clientInfo is omitted', async () => {
    const result = await service.create(USER_ID, dto);

    expect(result.id).toBe('cmp_new');
    expect(auditLogs.log).toHaveBeenCalled();
  });
});

describe('CampaignsService.create — optional campaigner phone', () => {
  let service: CampaignsService;
  let prisma: DeepMockProxy<PrismaService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();

    prisma.user.findUnique.mockResolvedValue({ campaignerTier: 'BASIC' } as any);
    prisma.campaign.create.mockResolvedValue({
      id: 'cmp_new',
      slug: 'help-rebuild-masjid-al-noor',
      title: dto.title,
    } as any);
    prisma.user.update.mockResolvedValue({} as any);
    prisma.user.updateMany.mockResolvedValue({ count: 1 } as any);

    service = new CampaignsService(
      prisma as any,
      mockDeep<RedisService>(),
      mockDeep<NotificationsService>(),
      mockDeep<ConfigService>(),
      mockDeep<PaystackService>(),
      mockDeep<AuditLogsService>(),
      mockDeep<CampaignVerificationService>(),
    );
  });

  it('does not touch the phone field when none is provided', async () => {
    await service.create(USER_ID, dto);

    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('saves the phone only if the user does not already have one on file', async () => {
    await service.create(USER_ID, { ...dto, phone: '+2348012345678' });

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: USER_ID, phone: null },
      data: { phone: '+2348012345678' },
    });
  });
});
