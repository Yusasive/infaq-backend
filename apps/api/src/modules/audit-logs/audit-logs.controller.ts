import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';

import { AuditLogsService } from './audit-logs.service';
import { AuditLogQueryDto } from './dto/query-audit-log.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload } from '@infaq/types';

@ApiTags('Audit Logs')
@Controller('audit-logs')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('access-token')
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get my own activity log' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_example',
            category: 'AUTH',
            action: 'AUTH_LOGIN',
            status: 'SUCCESS',
            description: 'Logged in successfully',
            createdAt: '2026-07-02T12:00:00.000Z',
          },
        ],
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      },
    },
  })
  getMine(@CurrentUser() user: JwtPayload, @Query() query: AuditLogQueryDto) {
    return this.auditLogsService.findMine(user.sub, query);
  }
}
