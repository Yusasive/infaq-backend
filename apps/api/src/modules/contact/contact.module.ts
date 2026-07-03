import { Module } from '@nestjs/common';
import { ContactService } from './contact.service';
import { ContactController, AdminContactController } from './contact.controller';
import { PrismaService } from '../../common/services/prisma.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  controllers: [ContactController, AdminContactController],
  providers: [ContactService, PrismaService],
})
export class ContactModule {}
