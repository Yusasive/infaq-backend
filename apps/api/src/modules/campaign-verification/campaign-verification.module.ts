import { Module } from '@nestjs/common';
import { CampaignVerificationController } from './campaign-verification.controller';
import { CampaignVerificationService } from './campaign-verification.service';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  controllers: [CampaignVerificationController],
  providers: [CampaignVerificationService, PrismaService, RedisService],
  exports: [CampaignVerificationService],
})
export class CampaignVerificationModule {}
