import { Logger } from '@nestjs/common';
import { RamadanSeasonStatus } from '@prisma/client';
import { PrismaService } from '../services/prisma.service';

const logger = new Logger('RamadanAttribution');

/**
 * Resolves the currently PUBLISHED RamadanSeason ID for a campaign, if the campaign
 * is assigned to that season. Called once at donation creation time and stored
 * immutably on `Donation.ramadanSeasonId` so later campaign edits or reassignments
 * can never alter historical season totals.
 */
export async function resolveActiveRamadanSeasonId(
  prisma: PrismaService,
  campaignId: string,
): Promise<string | null> {
  try {
    const assignment = await prisma.ramadanSeasonCampaign?.findFirst?.({
      where: {
        campaignId,
        season: { status: RamadanSeasonStatus.PUBLISHED },
      },
      select: { seasonId: true },
    });
    return assignment?.seasonId ?? null;
  } catch (err) {
    // Attribution lookup must never block a donation from completing
    logger.warn(
      `Failed to resolve active Ramadan season for campaign ${campaignId}: ${(err as Error).message}`,
    );
    return null;
  }
}
