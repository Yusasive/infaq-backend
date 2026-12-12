import { Module } from '@nestjs/common';
import { RamadanController } from './ramadan.controller';
import { RamadanService } from './ramadan.service';
import { PrismaService } from '../../common/services/prisma.service';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';

@Module({
  imports: [AuditLogsModule],
  controllers: [RamadanController],
  providers: [RamadanService, PrismaService],
  exports: [RamadanService],
})
export class RamadanModule {}
