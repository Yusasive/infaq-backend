import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { CampaignVerificationModule } from '../campaign-verification/campaign-verification.module';
import { CampaignsModule } from '../campaigns/campaigns.module';

@Module({
  imports: [CampaignVerificationModule, CampaignsModule],
  controllers: [AdminController],
  providers: [AdminService, PrismaService, RedisService],
})
export class AdminModule {}
