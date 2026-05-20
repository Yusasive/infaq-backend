import { Module } from '@nestjs/common';
import { CampaignVerificationController } from './campaign-verification.controller';
import { CampaignVerificationService } from './campaign-verification.service';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [NotificationsModule, PaymentsModule],
  controllers: [CampaignVerificationController],
  providers: [CampaignVerificationService, PrismaService, RedisService],
  exports: [CampaignVerificationService],
})
export class CampaignVerificationModule {}
