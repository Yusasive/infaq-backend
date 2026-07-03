import { Global, Module } from '@nestjs/common';
import { AuditLogsController } from './audit-logs.controller';
import { AdminAuditLogsController } from './admin-audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';
import { PrismaService } from '../../common/services/prisma.service';

// Global: many feature services (auth, admin, campaign-verification, withdrawals, kyc)
// need to write audit entries, so AuditLogsService is exported platform-wide instead of
// requiring every module to import AuditLogsModule individually.
@Global()
@Module({
  controllers: [AuditLogsController, AdminAuditLogsController],
  providers: [AuditLogsService, PrismaService],
  exports: [AuditLogsService],
})
export class AuditLogsModule {}
