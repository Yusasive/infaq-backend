import { Module } from '@nestjs/common';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { CampaignVerificationModule } from '../campaign-verification/campaign-verification.module';

@Module({
  imports: [NotificationsModule, PaymentsModule, CampaignVerificationModule],
  controllers: [CampaignsController],
  providers: [CampaignsService, PrismaService, RedisService],
  exports: [CampaignsService],
})
export class CampaignsModule {}
