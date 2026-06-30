import { Module } from '@nestjs/common';
import { TicketsService } from './tickets.service';
import { TicketsController, AdminTicketsController } from './tickets.controller';
import { PrismaService } from '../../common/services/prisma.service';

@Module({
  controllers: [TicketsController, AdminTicketsController],
  providers: [TicketsService, PrismaService],
})
export class TicketsModule {}
