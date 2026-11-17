import { Module } from '@nestjs/common';

import { AdminMessagesController } from './admin-messages.controller';
import { AdminMessagesService } from './admin-messages.service';
import { PrismaService } from '../../common/services/prisma.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  controllers: [AdminMessagesController],
  providers: [AdminMessagesService, PrismaService],
})
export class AdminMessagesModule {}
