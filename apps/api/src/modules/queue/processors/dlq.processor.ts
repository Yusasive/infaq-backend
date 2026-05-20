import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Injectable } from '@nestjs/common';
import { Job } from 'bullmq';
import { QUEUE_NAMES } from '../queue.constants';

export interface DlqJob {
  originalQueue: string;
  jobId?: string;
  jobName: string;
  data: unknown;
  error: string;
  exhaustedAt: string;
}

@Injectable()
@Processor(QUEUE_NAMES.DLQ)
export class DlqProcessor extends WorkerHost {
  private readonly logger = new Logger(DlqProcessor.name);

  async process(job: Job<DlqJob>): Promise<void> {
    const { originalQueue, jobId, jobName, data, error, exhaustedAt } = job.data;

    this.logger.error(
      `[DLQ] Dead-letter job — queue: "${originalQueue}", name: "${jobName}", ` +
        `id: ${jobId ?? 'unknown'}, exhausted: ${exhaustedAt}`,
    );
    this.logger.error(`[DLQ] Failure reason: ${error}`);
    this.logger.error(`[DLQ] Job data: ${JSON.stringify(data).slice(0, 500)}`);

    // TODO: Enqueue a SUPER_ADMIN alert email once the notifications module
    // can be injected here without a circular dependency.
  }
}
