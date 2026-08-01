import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { PaystackService } from './paystack.service';
import { WebhooksController } from './webhooks.controller';
import { QUEUE_NAMES } from '../queue/queue.constants';

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.WEBHOOK })],
  controllers: [WebhooksController],
  providers: [PaystackService],
  exports: [PaystackService],
})
export class PaymentsModule {}
