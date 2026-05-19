import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { EmailJob, EmailJobType } from '@infaq/types';
import { QUEUE_NAMES } from '../queue/queue.module';

const HIGH_PRIORITY = 1;
const NORMAL_PRIORITY = 5;

const HIGH_PRIORITY_TYPES = new Set([
  EmailJobType.DONATION_RECEIPT,
  EmailJobType.CAMPAIGN_SUBMITTED,
  EmailJobType.CAMPAIGN_APPROVED,
  EmailJobType.CAMPAIGN_REJECTED,
  EmailJobType.CAMPAIGN_RESUBMITTED,
  EmailJobType.RECURRING_CONFIRMED,
  EmailJobType.EMAIL_VERIFICATION,
  EmailJobType.PASSWORD_RESET,
  EmailJobType.WITHDRAWAL_REQUESTED,
]);

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(@InjectQueue(QUEUE_NAMES.EMAIL) private readonly emailQueue: Queue<EmailJob>) {}

  async enqueueEmail(job: EmailJob): Promise<void> {
    const priority = HIGH_PRIORITY_TYPES.has(job.type) ? HIGH_PRIORITY : NORMAL_PRIORITY;

    try {
      await this.emailQueue.add(job.type, job, { priority });
      this.logger.debug(`Enqueued email: ${job.type} → ${job.to}`);
    } catch (err) {
      this.logger.error(`Failed to enqueue email ${job.type}:`, (err as Error).message);
      // Email failures must NOT block the calling flow
    }
  }

  async enqueueEmailBatch(jobs: EmailJob[]): Promise<void> {
    const bulk = jobs.map((job) => ({
      name: job.type,
      data: job,
      opts: {
        priority: HIGH_PRIORITY_TYPES.has(job.type) ? HIGH_PRIORITY : NORMAL_PRIORITY,
      },
    }));

    try {
      await this.emailQueue.addBulk(bulk);
    } catch (err) {
      this.logger.error('Failed to enqueue email batch:', (err as Error).message);
    }
  }
}
