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
} from './dto/withdrawal.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminMfaGuard } from '../auth/guards/admin-mfa.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole, JwtPayload } from '@infaq/types';

@ApiTags('Withdrawals')
@Controller('admin/withdrawals')
@UseGuards(JwtAuthGuard, AdminMfaGuard, RolesGuard)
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
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateWithdrawalDto) {
    return this.withdrawalsService.create(user.sub, dto);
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
  @ApiOperation({ summary: 'Approve withdrawal and initiate Paystack transfer' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', status: 'APPROVED', transferRef: 'SA-ACCT_xxxxxxxxxxxx' },
      },
    },
  })
  approve(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: ApproveWithdrawalDto,
  ) {
    return this.withdrawalsService.approve(id, user.sub, user.role, dto);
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
  ) {
    return this.withdrawalsService.reject(id, user.sub, dto);
  }
}
