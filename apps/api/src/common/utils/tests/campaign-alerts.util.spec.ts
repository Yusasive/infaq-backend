import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationType } from '@prisma/client';
import { EmailJobType } from '@infaq/types';
import { checkAndNotifyCampaignTargetReached } from '../campaign-alerts.util';
import type { PrismaService } from '../../services/prisma.service';
import type { NotificationsService } from '../../../modules/notifications/notifications.service';

describe('checkAndNotifyCampaignTargetReached', () => {
  let prisma: {
    campaign: {
      findUnique: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    donation: { aggregate: ReturnType<typeof vi.fn> };
    user: { findMany: ReturnType<typeof vi.fn> };
  };
  let notifications: {
    createNotification: ReturnType<typeof vi.fn>;
    enqueueEmailBatch: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prisma = {
      campaign: {
        findUnique: vi.fn(),
        updateMany: vi.fn(),
      },
      donation: {
        aggregate: vi.fn(),
      },
      user: {
        findMany: vi.fn(),
      },
    };
    notifications = {
      createNotification: vi.fn().mockResolvedValue(undefined),
      enqueueEmailBatch: vi.fn().mockResolvedValue(undefined),
    };
  });

  it('alerts all admins once when campaign reaches 100% of goal', async () => {
    prisma.campaign.findUnique.mockResolvedValue({
      id: 'cmp_1',
      slug: 'ramadan-food',
      title: 'Ramadan Iftar Packs',
      goalAmountKobo: 5_000_000n,
      targetReachedAt: null,
      deletedAt: null,
    });
    prisma.donation.aggregate.mockResolvedValue({ _sum: { amountKobo: 5_500_000n } });
    prisma.campaign.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findMany.mockResolvedValue([
      { id: 'adm_1', email: 'admin1@infaq.ng', firstName: 'Aisha' },
      { id: 'adm_2', email: 'super@infaq.ng', firstName: 'Yusuf' },
    ]);

    const notified = await checkAndNotifyCampaignTargetReached(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      'cmp_1',
      'https://infaq.ng',
    );

    expect(notified).toBe(true);
    expect(prisma.campaign.updateMany).toHaveBeenCalledWith({
      where: { id: 'cmp_1', targetReachedAt: null },
      data: { targetReachedAt: expect.any(Date) },
    });
    expect(notifications.createNotification).toHaveBeenCalledTimes(2);
    expect(notifications.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'adm_1',
        type: NotificationType.CAMPAIGN_TARGET_REACHED,
        metadata: expect.objectContaining({ campaignId: 'cmp_1', campaignSlug: 'ramadan-food' }),
      }),
    );
    expect(notifications.enqueueEmailBatch).toHaveBeenCalledWith([
      expect.objectContaining({
        type: EmailJobType.CAMPAIGN_TARGET_REACHED,
        to: 'admin1@infaq.ng',
        payload: expect.objectContaining({
          dashboardUrl: 'https://infaq.ng/admin/campaigns/cmp_1',
        }),
      }),
      expect.objectContaining({
        type: EmailJobType.CAMPAIGN_TARGET_REACHED,
        to: 'super@infaq.ng',
      }),
    ]);
  });

  it('does not alert when total raised is below goal', async () => {
    prisma.campaign.findUnique.mockResolvedValue({
      id: 'cmp_1',
      slug: 'ramadan-food',
      title: 'Ramadan Iftar Packs',
      goalAmountKobo: 5_000_000n,
      targetReachedAt: null,
      deletedAt: null,
    });
    prisma.donation.aggregate.mockResolvedValue({ _sum: { amountKobo: 4_999_999n } });

    const notified = await checkAndNotifyCampaignTargetReached(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      'cmp_1',
      'https://infaq.ng',
    );

    expect(notified).toBe(false);
    expect(prisma.campaign.updateMany).not.toHaveBeenCalled();
    expect(notifications.createNotification).not.toHaveBeenCalled();
  });

  it('does not double-alert when another concurrent request already claimed targetReachedAt', async () => {
    prisma.campaign.findUnique.mockResolvedValue({
      id: 'cmp_1',
      slug: 'ramadan-food',
      title: 'Ramadan Iftar Packs',
      goalAmountKobo: 5_000_000n,
      targetReachedAt: null,
      deletedAt: null,
    });
    prisma.donation.aggregate.mockResolvedValue({ _sum: { amountKobo: 5_000_000n } });
    prisma.campaign.updateMany.mockResolvedValue({ count: 0 });

    const notified = await checkAndNotifyCampaignTargetReached(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      'cmp_1',
      'https://infaq.ng',
    );

    expect(notified).toBe(false);
    expect(notifications.createNotification).not.toHaveBeenCalled();
    expect(notifications.enqueueEmailBatch).not.toHaveBeenCalled();
  });

  it('exits early if targetReachedAt is already set', async () => {
    prisma.campaign.findUnique.mockResolvedValue({
      id: 'cmp_1',
      slug: 'ramadan-food',
      title: 'Ramadan Iftar Packs',
      goalAmountKobo: 5_000_000n,
      targetReachedAt: new Date('2026-12-01T00:00:00Z'),
      deletedAt: null,
    });

    const notified = await checkAndNotifyCampaignTargetReached(
      prisma as unknown as PrismaService,
      notifications as unknown as NotificationsService,
      'cmp_1',
      'https://infaq.ng',
    );

    expect(notified).toBe(false);
    expect(prisma.donation.aggregate).not.toHaveBeenCalled();
  });
});
