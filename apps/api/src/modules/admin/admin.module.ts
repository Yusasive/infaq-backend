import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { CampaignVerificationModule } from '../campaign-verification/campaign-verification.module';
import { CampaignsModule } from '../campaigns/campaigns.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    ConfigModule,
    CampaignVerificationModule,
    CampaignsModule,
    AuthModule,
    NotificationsModule,
  ],
  controllers: [AdminController],
  providers: [AdminService, PrismaService, RedisService],
})
export class AdminModule {}
