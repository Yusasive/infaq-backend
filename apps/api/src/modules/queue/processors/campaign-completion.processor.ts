import { Processor, WorkerHost, OnWorkerEvent, InjectQueue } from '@nestjs/bullmq';
import { Logger, Injectable } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { PrismaService } from '../../../common/services/prisma.service';
import { QUEUE_NAMES } from '../queue.constants';
import { CampaignStatus } from '@prisma/client';
import { DlqJob } from './dlq.processor';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';

export interface CampaignCompletionJob {
  scheduledAt: string;
}

@Injectable()
@Processor(QUEUE_NAMES.CAMPAIGN_COMPLETION)
export class CampaignCompletionProcessor extends WorkerHost {
  private readonly logger = new Logger(CampaignCompletionProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly verification: CampaignVerificationService,
    @InjectQueue(QUEUE_NAMES.DLQ) private readonly dlqQueue: Queue<DlqJob>,
  ) {
    super();
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    if (!job) return;
    const maxAttempts = (job.opts.attempts as number | undefined) ?? 3;
    if (job.attemptsMade < maxAttempts) return;

    this.dlqQueue
      .add('dead-letter', {
        originalQueue: QUEUE_NAMES.CAMPAIGN_COMPLETION,
        jobId: String(job.id),
        jobName: job.name,
        data: job.data,
        error: error.message,
        exhaustedAt: new Date().toISOString(),
      } satisfies DlqJob)
      .catch((e: Error) => this.logger.error('Failed to publish to DLQ:', e.message));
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
      select: { id: true, createdById: true },
    });

    // Goes through transitionStatus (not a raw update) so completion gets the same side
    // effects as any other move out of LIVE: the donation account is deactivated on Paystack,
    // recurring subscriptions are paused, caches are cleared, and the owner is notified.
    // The review log requires a User actor, so the owner is passed; the audit log records
    // it as a system action. Each campaign is isolated so one failure doesn't block the rest.
    let completed = 0;
    let failed = 0;
    for (const campaign of expiredCampaigns) {
      try {
        await this.verification.complete(
          campaign.id,
          campaign.createdById,
          'Automatically completed — end date reached',
        );
        completed++;
      } catch (err) {
        failed++;
        this.logger.error(
          `Failed to auto-complete campaign ${campaign.id}: ${(err as Error).message}`,
        );
      }
    }

    this.logger.log(`Completed ${completed} campaigns (${failed} failed)`);
  }
}
