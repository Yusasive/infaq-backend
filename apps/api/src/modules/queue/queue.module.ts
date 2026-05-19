import { Module, Global } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { EmailProcessor } from './processors/email.processor';
import { WebhookProcessor } from './processors/webhook.processor';
import { RecurringChargeProcessor } from './processors/recurring-charge.processor';
import { CampaignCompletionProcessor } from './processors/campaign-completion.processor';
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
      useFactory: (config: ConfigService) => ({
        connection: {
          host: new URL(config.getOrThrow<string>('REDIS_URL').replace('redis://', 'http://'))
            .hostname,
          port: parseInt(
            new URL(config.getOrThrow<string>('REDIS_URL').replace('redis://', 'http://')).port ||
              '6379',
          ),
        },
      }),
    }),
    BullModule.registerQueue(
      { name: QUEUE_NAMES.EMAIL, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.WEBHOOK, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.RECURRING, defaultJobOptions: DEFAULT_JOB_OPTIONS },
      { name: QUEUE_NAMES.CAMPAIGN_COMPLETION, defaultJobOptions: DEFAULT_JOB_OPTIONS },
    ),
  ],
  providers: [
    PrismaService,
    RedisService,
    EmailProcessor,
    WebhookProcessor,
    RecurringChargeProcessor,
    CampaignCompletionProcessor,
  ],
  exports: [BullModule],
})
export class QueueModule {}
