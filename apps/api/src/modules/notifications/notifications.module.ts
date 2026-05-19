import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { NotificationsService } from './notifications.service';
import { QUEUE_NAMES } from '../queue/queue.module';

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_NAMES.EMAIL })],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
