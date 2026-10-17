import { Logger } from '@nestjs/common';
import { DonationStatus, PrismaClient } from '@prisma/client';

const logger = new Logger('Milestones');

// Stamps reachedAt on every milestone the campaign's successful total has now crossed.
// Idempotent (only touches milestones with reachedAt still null), so it's safe to call after
// any change to a campaign's total. Never throws — milestone bookkeeping must not fail the
// payment flow that called it. A total that later drops (negative adjustment) leaves
// reachedAt in place: it records that the milestone was reached, not that it still is.
export async function recordReachedMilestones(
  prisma: Pick<PrismaClient, 'donation' | 'campaignMilestone'>,
  campaignId: string,
): Promise<void> {
  try {
    const raised = await prisma.donation.aggregate({
      where: { campaignId, status: DonationStatus.SUCCESSFUL },
      _sum: { amountKobo: true },
    });
    const total = raised._sum.amountKobo ?? 0n;
    await prisma.campaignMilestone.updateMany({
      where: { campaignId, reachedAt: null, targetKobo: { lte: total } },
      data: { reachedAt: new Date() },
    });
  } catch (err) {
    logger.warn(
      `Failed to record reached milestones for campaign ${campaignId}: ${(err as Error).message}`,
    );
  }
}
