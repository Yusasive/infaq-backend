import { Module } from '@nestjs/common';
import { DonationsController } from './donations.controller';
import { DonationsService } from './donations.service';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';

@Module({
  imports: [NotificationsModule, PaymentsModule],
  controllers: [DonationsController],
  providers: [DonationsService, PrismaService, RedisService, IdempotencyInterceptor],
  exports: [DonationsService],
})
export class DonationsModule {}
