import { Logger } from '@nestjs/common';
import { DonationStatus, NotificationType, UserRole } from '@prisma/client';
import { EmailJobType } from '@infaq/types';
import { PrismaService } from '../services/prisma.service';
import { NotificationsService } from '../../modules/notifications/notifications.service';
import { formatKoboToNaira } from './money.util';

const logger = new Logger('CampaignAlerts');

/**
 * Checks whether a campaign has reached or exceeded 100% of its funding goal and,
 * if this is the first time (guarded atomically via `targetReachedAt IS NULL`),
 * alerts all active ADMIN and SUPER_ADMIN users via in-app notification + email.
 *
 * Concurrency-safe across multiple ECS tasks and simultaneous donations:
 * `updateMany({ where: { id, targetReachedAt: null } })` guarantees exactly-once
 * alerting even when two webhooks race on the final donation.
 */
export async function checkAndNotifyCampaignTargetReached(
  prisma: PrismaService,
  notifications: NotificationsService,
  campaignId: string,
  appUrl: string,
): Promise<boolean> {
  try {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
      select: {
        id: true,
        slug: true,
        title: true,
        goalAmountKobo: true,
        targetReachedAt: true,
        deletedAt: true,
      },
    });

    if (
      !campaign ||
      campaign.deletedAt ||
      campaign.targetReachedAt ||
      campaign.goalAmountKobo <= 0n
    ) {
      return false;
    }

    const agg = await prisma.donation.aggregate({
      where: { campaignId, status: DonationStatus.SUCCESSFUL },
      _sum: { amountKobo: true },
    });

    const totalRaised = agg._sum.amountKobo ?? 0n;
    if (totalRaised < campaign.goalAmountKobo) {
      return false;
    }

    // Atomic claim: only the caller that transitions targetReachedAt from NULL -> NOW alerts admins.
    const claimed = await prisma.campaign.updateMany({
      where: { id: campaignId, targetReachedAt: null },
      data: { targetReachedAt: new Date() },
    });

    if (claimed.count === 0) {
      return false;
    }

    const admins =
      (await prisma.user.findMany({
        where: {
          role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] },
          deletedAt: null,
        },
        select: { id: true, email: true, firstName: true },
      })) ?? [];

    if (admins.length === 0) {
      return true;
    }

    const formattedRaised = formatKoboToNaira(totalRaised);
    const formattedGoal = formatKoboToNaira(campaign.goalAmountKobo);
    const dashboardUrl = `${appUrl.replace(/\/$/, '')}/admin/campaigns/${campaign.id}`;

    await Promise.all([
      ...admins.map((admin) =>
        notifications.createNotification({
          userId: admin.id,
          type: NotificationType.CAMPAIGN_TARGET_REACHED,
          title: 'Campaign reached 100% target!',
          body: `"${campaign.title}" has raised ${formattedRaised} of its ${formattedGoal} goal.`,
          metadata: {
            campaignId: campaign.id,
            campaignSlug: campaign.slug,
            totalRaisedKobo: totalRaised.toString(),
            goalAmountKobo: campaign.goalAmountKobo.toString(),
          },
        }),
      ),
      notifications.enqueueEmailBatch(
        admins.map((admin) => ({
          type: EmailJobType.CAMPAIGN_TARGET_REACHED,
          to: admin.email,
          payload: {
            name: admin.firstName ?? 'Admin',
            campaignTitle: campaign.title,
            totalRaised: formattedRaised,
            goalAmount: formattedGoal,
            dashboardUrl,
          },
        })),
      ),
    ]);

    return true;
  } catch (err) {
    // Alerting must never fail or roll back a successful donation flow.
    logger.error(
      `Failed to process target-reached alert for campaign ${campaignId}: ${(err as Error).message}`,
    );
    return false;
  }
}
