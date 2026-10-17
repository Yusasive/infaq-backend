import { describe, it, expect } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { PrismaClient } from '@prisma/client';

import { recordReachedMilestones } from '../milestone.util';

describe('recordReachedMilestones', () => {
  it('stamps only unreached milestones at or below the successful total', async () => {
    const prisma = mockDeep<PrismaClient>();
    prisma.donation.aggregate.mockResolvedValue({ _sum: { amountKobo: 500n } } as any);

    await recordReachedMilestones(prisma, 'cmp_1');

    expect(prisma.donation.aggregate).toHaveBeenCalledWith({
      where: { campaignId: 'cmp_1', status: 'SUCCESSFUL' },
      _sum: { amountKobo: true },
    });
    expect(prisma.campaignMilestone.updateMany).toHaveBeenCalledWith({
      where: { campaignId: 'cmp_1', reachedAt: null, targetKobo: { lte: 500n } },
      data: { reachedAt: expect.any(Date) },
    });
  });

  it('never throws into the payment flow that called it', async () => {
    const prisma = mockDeep<PrismaClient>();
    prisma.donation.aggregate.mockRejectedValue(new Error('db down'));

    await expect(recordReachedMilestones(prisma, 'cmp_1')).resolves.toBeUndefined();
  });
});
