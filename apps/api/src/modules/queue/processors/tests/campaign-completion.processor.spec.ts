import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { Job, Queue } from 'bullmq';

import { CampaignCompletionProcessor } from '../campaign-completion.processor';
import { PrismaService } from '../../../../common/services/prisma.service';
import { CampaignVerificationService } from '../../../campaign-verification/campaign-verification.service';
import { DlqJob } from '../dlq.processor';

describe('CampaignCompletionProcessor', () => {
  let processor: CampaignCompletionProcessor;
  let prisma: DeepMockProxy<PrismaService>;
  let verification: DeepMockProxy<CampaignVerificationService>;
  const job = { data: { scheduledAt: new Date().toISOString() } } as Job<any>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    verification = mockDeep<CampaignVerificationService>();
    processor = new CampaignCompletionProcessor(
      prisma as any,
      verification,
      mockDeep<Queue<DlqJob>>() as any,
    );
  });

  it('completes expired LIVE campaigns through the verification service', async () => {
    prisma.campaign.findMany.mockResolvedValue([{ id: 'cmp_1', createdById: 'owner_1' }] as any);
    verification.complete.mockResolvedValue({} as any);

    await processor.process(job);

    expect(prisma.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: 'LIVE', deletedAt: null }),
      }),
    );
    expect(verification.complete).toHaveBeenCalledWith(
      'cmp_1',
      'owner_1',
      'Automatically completed — end date reached',
    );
    // No raw status write that would skip the deactivation/notification side effects.
    expect(prisma.campaign.update).not.toHaveBeenCalled();
  });

  it('keeps going when one campaign fails to complete', async () => {
    prisma.campaign.findMany.mockResolvedValue([
      { id: 'cmp_1', createdById: 'owner_1' },
      { id: 'cmp_2', createdById: 'owner_2' },
    ] as any);
    verification.complete.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({} as any);

    await expect(processor.process(job)).resolves.toBeUndefined();
    expect(verification.complete).toHaveBeenCalledTimes(2);
  });
});
