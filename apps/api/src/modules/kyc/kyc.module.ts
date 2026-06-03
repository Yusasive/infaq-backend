import { Module } from '@nestjs/common';
import { KycService } from './kyc.service';
import { KycController, AdminKycController } from './kyc.controller';
import { NotificationsModule } from '../notifications/notifications.module';
import { PrismaService } from '../../common/services/prisma.service';

@Module({
  imports: [NotificationsModule],
  controllers: [KycController, AdminKycController],
  providers: [KycService, PrismaService],
  exports: [KycService],
})
export class KycModule {}
