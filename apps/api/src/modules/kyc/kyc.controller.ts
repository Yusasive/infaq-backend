import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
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
  ApiNoContentResponse,
  ApiQuery,
} from '@nestjs/swagger';
import { KycStatus } from '@prisma/client';

import { KycService } from './kyc.service';
import { SubmitKycDto, DeclineKycDto, UpdateKycSubmissionDto } from './dto/kyc.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { IsCampaignerGuard } from '../auth/guards/is-campaigner.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { UserRole, JwtPayload } from '@infaq/types';

// ── Campaigner routes ─────────────────────────────────────────────────────────

@ApiTags('KYC')
@Controller('kyc')
@UseGuards(JwtAuthGuard, IsCampaignerGuard)
@ApiBearerAuth('access-token')
export class KycController {
  constructor(private readonly kycService: KycService) {}

  @Post('submit')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Submit a KYC application (campaigner)' })
  @ApiCreatedResponse()
  submit(
    @CurrentUser() user: JwtPayload,
    @Body() dto: SubmitKycDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.kycService.submit(user.sub, dto, clientInfo);
  }

  @Get('status')
  @ApiOperation({ summary: 'Get your current KYC tier and submission history' })
  @ApiOkResponse()
  getMyStatus(@CurrentUser() user: JwtPayload) {
    return this.kycService.getMyStatus(user.sub);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Withdraw your own pending KYC submission' })
  @ApiNoContentResponse()
  withdraw(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.kycService.withdraw(id, user.sub, clientInfo);
  }
}

// ── Admin routes ──────────────────────────────────────────────────────────────

@ApiTags('Admin')
@Controller('admin/kyc')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class AdminKycController {
  constructor(private readonly kycService: KycService) {}

  @Get('queue')
  @ApiOperation({ summary: 'List pending KYC submissions' })
  @ApiOkResponse()
  getQueue(@Query('page') page = 1, @Query('limit') limit = 20) {
    return this.kycService.getPendingQueue(+page, +limit);
  }

  @Get()
  @ApiOperation({
    summary:
      'List KYC submissions, optionally filtered by status (e.g. APPROVED/DECLINED) — unlike ' +
      '/queue this includes reviewed submissions, so approved/declined KYC stays visible',
  })
  @ApiQuery({ name: 'status', enum: KycStatus, required: false })
  @ApiOkResponse()
  getSubmissions(
    @Query('status') status?: KycStatus,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
  ) {
    return this.kycService.getSubmissions(status, +page, +limit);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single KYC submission' })
  @ApiOkResponse()
  getOne(@Param('id') id: string) {
    return this.kycService.getSubmission(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: "Correct a PENDING submission's fields before deciding it" })
  @ApiOkResponse()
  update(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: UpdateKycSubmissionDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.kycService.adminUpdate(id, admin.sub, dto, clientInfo);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve a KYC submission and upgrade campaigner tier' })
  @ApiOkResponse()
  approve(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.kycService.approve(id, admin.sub, clientInfo);
  }

  @Post(':id/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline a KYC submission with a reason' })
  @ApiOkResponse()
  decline(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: DeclineKycDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.kycService.decline(id, admin.sub, dto, clientInfo);
  }
}
