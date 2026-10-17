import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { WithdrawalStatus } from '@prisma/client';

import { WithdrawalsService } from './withdrawals.service';
import {
  CreateWithdrawalDto,
  ApproveWithdrawalDto,
  RejectWithdrawalDto,
  MarkWithdrawalDisbursedDto,
} from './dto/withdrawal.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { UserRole, JwtPayload } from '@infaq/types';

@ApiTags('Withdrawals')
@Controller('admin/withdrawals')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class WithdrawalsController {
  constructor(private readonly withdrawalsService: WithdrawalsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create withdrawal request for a campaign' })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', status: 'PENDING', amountKobo: 500000 },
      },
    },
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateWithdrawalDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.withdrawalsService.create(user.sub, dto, clientInfo);
  }

  @Get()
  @ApiOperation({ summary: 'List all withdrawal requests (filterable by status)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              status: 'PENDING',
              amountKobo: 500000,
              campaign: { title: '1000 Quran Donation Rally' },
            },
          ],
          total: 1,
        },
      },
    },
  })
  findAll(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('status') status?: WithdrawalStatus,
  ) {
    return this.withdrawalsService.findAll(Number(page), Number(limit), status);
  }

  @Patch(':id/approve')
  @ApiOperation({
    summary:
      'Approve withdrawal. Legacy campaigns are paid by Paystack transfer; subaccount campaigns ' +
      'stay APPROVED until a SUPER_ADMIN settles them and calls PATCH /withdrawals/:id/disburse',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', status: 'APPROVED', transferRef: 'TRF_xxxxxxxxxxxx' },
      },
    },
  })
  approve(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: ApproveWithdrawalDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.withdrawalsService.approve(id, user.sub, user.role, dto, clientInfo);
  }

  @Patch(':id/disburse')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary:
      'Confirm an approved subaccount withdrawal was settled manually in the Paystack dashboard',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', status: 'DISBURSED', transferRef: 'STL_xxxxxxxx' },
      },
    },
  })
  markDisbursed(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: MarkWithdrawalDisbursedDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.withdrawalsService.markDisbursed(id, user.sub, dto, clientInfo);
  }

  @Patch(':id/reject')
  @ApiOperation({ summary: 'Reject withdrawal request' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', status: 'REJECTED' },
      },
    },
  })
  reject(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: RejectWithdrawalDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.withdrawalsService.reject(id, user.sub, dto, clientInfo);
  }

  @Get(':id/audit-log')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Get immutable audit trail for a withdrawal (SUPER_ADMIN only)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_1',
            action: 'CREATED',
            previousStatus: 'PENDING',
            newStatus: 'PENDING',
            actorId: 'cuid_admin',
            createdAt: '2026-05-20T12:00:00.000Z',
          },
          {
            id: 'cuid_2',
            action: 'APPROVED',
            previousStatus: 'PENDING',
            newStatus: 'APPROVED',
            actorId: 'cuid_superadmin',
            createdAt: '2026-05-20T14:00:00.000Z',
          },
        ],
      },
    },
  })
  getAuditLog(@Param('id') id: string) {
    return this.withdrawalsService.getAuditLog(id);
  }
}
