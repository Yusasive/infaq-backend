import { Processor, WorkerHost, OnWorkerEvent, InjectQueue } from '@nestjs/bullmq';
import { Logger, Injectable } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { PrismaService } from '../../../common/services/prisma.service';
import { QUEUE_NAMES } from '../queue.constants';
import { DlqJob } from './dlq.processor';

export interface RecurringChargeJob {
  planId: string;
}

@Injectable()
@Processor(QUEUE_NAMES.RECURRING)
export class RecurringChargeProcessor extends WorkerHost {
  private readonly logger = new Logger(RecurringChargeProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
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
        originalQueue: QUEUE_NAMES.RECURRING,
        jobId: String(job.id),
        jobName: job.name,
        data: job.data,
        error: error.message,
        exhaustedAt: new Date().toISOString(),
      } satisfies DlqJob)
      .catch((e: Error) => this.logger.error('Failed to publish to DLQ:', e.message));
  }

  async process(job: Job<RecurringChargeJob>): Promise<void> {
    const { planId } = job.data;
    this.logger.log(`Processing recurring charge for plan: ${planId}`);

    const plan = await this.prisma.recurringPlan.findUnique({ where: { id: planId } });
    if (!plan || plan.status !== 'ACTIVE') return;

    // Paystack handles recurring charges via subscriptions automatically.
    // This job updates nextChargeDate based on frequency.
    const next = new Date(plan.nextChargeDate);
    if (plan.frequency === 'WEEKLY') {
      next.setDate(next.getDate() + 7);
    } else {
      next.setMonth(next.getMonth() + 1);
    }

    await this.prisma.recurringPlan.update({
      where: { id: planId },
      data: { nextChargeDate: next },
    });
  }
}
