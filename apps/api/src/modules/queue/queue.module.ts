import { Module, Global } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { EmailProcessor } from './processors/email.processor';
import { WebhookProcessor } from './processors/webhook.processor';
import { RecurringChargeProcessor } from './processors/recurring-charge.processor';
import { CampaignCompletionProcessor } from './processors/campaign-completion.processor';
import { DlqProcessor } from './processors/dlq.processor';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { QUEUE_NAMES } from './queue.constants';

export { QUEUE_NAMES } from './queue.constants';

const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 5000 },
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 500 },
};

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const redisUrl = config.getOrThrow<string>('REDIS_URL');
        const isTls = redisUrl.startsWith('rediss://');
        const url = new URL(redisUrl.replace(/^redis(s?):/, 'http$1:'));
        return {
          connection: {
            host: url.hostname,
            port: parseInt(url.port || '6379', 10),
            password: url.password || undefined,
            tls: isTls ? { rejectUnauthorized: false } : undefined,
            enableReadyCheck: false,
            retryStrategy: (times: number) => Math.min(times * 500, 5000),
            db: 1,
          },
        };
      },
    }),
    BullModule.registerQueue(
      { name: QUEUE_NAMES.EMAIL, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.WEBHOOK, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.RECURRING, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.CAMPAIGN_COMPLETION, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      // Dead-letter queue — no retries; failed jobs arrive here already exhausted
      { name: QUEUE_NAMES.DLQ, defaultJobOptions: { attempts: 1, removeOnFail: { count: 1000 } } },
    ),
  ],
  providers: [
    PrismaService,
    RedisService,
    EmailProcessor,
    WebhookProcessor,
    RecurringChargeProcessor,
    CampaignCompletionProcessor,
    DlqProcessor,
  ],
  exports: [BullModule],
})
export class QueueModule {}
