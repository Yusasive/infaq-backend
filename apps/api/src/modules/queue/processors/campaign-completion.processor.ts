import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Injectable } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrismaService } from '../../../common/services/prisma.service';
import { QUEUE_NAMES } from '../queue.constants';
import { CampaignStatus, ReviewAction } from '@prisma/client';

export interface CampaignCompletionJob {
  scheduledAt: string;
}

@Injectable()
@Processor(QUEUE_NAMES.CAMPAIGN_COMPLETION)
export class CampaignCompletionProcessor extends WorkerHost {
  private readonly logger = new Logger(CampaignCompletionProcessor.name);

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(_job: Job<CampaignCompletionJob>): Promise<void> {
    this.logger.log('Running daily campaign completion check...');

    const now = new Date();

    // Find live campaigns with expired end dates
    const expiredCampaigns = await this.prisma.campaign.findMany({
      where: {
        status: CampaignStatus.LIVE,
        endDate: { lt: now },
        deletedAt: null,
      },
    });

    let completed = 0;
    for (const campaign of expiredCampaigns) {
      await this.prisma.$transaction([
        this.prisma.campaign.update({
          where: { id: campaign.id },
          data: { status: CampaignStatus.COMPLETED },
        }),
        this.prisma.campaignReviewLog.create({
          data: {
            campaignId: campaign.id,
            actorId: campaign.createdById,
            action: ReviewAction.COMPLETED,
            fromStatus: CampaignStatus.LIVE,
            toStatus: CampaignStatus.COMPLETED,
            note: 'Automatically completed — end date reached',
          },
        }),
      ]);
      completed++;
    }

    this.logger.log(`Completed ${completed} campaigns`);
  }
}
