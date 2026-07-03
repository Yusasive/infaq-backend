import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';

import { AuditLogsService } from './audit-logs.service';
import { AdminAuditLogQueryDto } from './dto/query-audit-log.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { UserRole } from '@infaq/types';

@ApiTags('Audit Logs')
@Controller('admin/audit-logs')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class AdminAuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get()
  @ApiOperation({ summary: 'List all system-wide audit log entries (SUPER_ADMIN only)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_example',
            actorId: 'cuid_admin',
            actorEmail: 'admin@infaq.ng',
            actorRole: 'SUPER_ADMIN',
            category: 'WITHDRAWAL',
            action: 'WITHDRAWAL_APPROVED',
            status: 'SUCCESS',
            targetType: 'Withdrawal',
            targetId: 'cuid_withdrawal',
            description: 'Approved withdrawal of ₦50,000 for campaign "1000 Quran Rally"',
            createdAt: '2026-07-02T12:00:00.000Z',
          },
        ],
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      },
    },
  })
  findAll(@Query() query: AdminAuditLogQueryDto) {
    return this.auditLogsService.findAll(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single audit log entry by id (SUPER_ADMIN only)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          actorId: 'cuid_admin',
          category: 'WITHDRAWAL',
          action: 'WITHDRAWAL_APPROVED',
          status: 'SUCCESS',
          description: 'Approved withdrawal of ₦50,000 for campaign "1000 Quran Rally"',
          createdAt: '2026-07-02T12:00:00.000Z',
        },
      },
    },
  })
  findOne(@Param('id') id: string) {
    return this.auditLogsService.findOne(id);
  }
}
