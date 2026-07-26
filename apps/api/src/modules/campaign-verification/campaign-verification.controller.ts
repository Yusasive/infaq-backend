import { Controller, Get, Post, Body, Param, UseGuards, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiOkResponse, ApiQuery } from '@nestjs/swagger';

import { CampaignVerificationService } from './campaign-verification.service';
import { ApproveDto, RejectDto } from './dto/review.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole, JwtPayload } from '@infaq/types';

@ApiTags('Admin')
@Controller('admin')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class CampaignVerificationController {
  constructor(private readonly verificationService: CampaignVerificationService) {}

  @Get('campaigns/review-queue')
  @ApiOperation({ summary: 'Get campaigns awaiting review (oldest first)' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Matches campaign title or id',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              title: 'Help Rebuild Masjid Al-Noor',
              status: 'PENDING_REVIEW',
              submittedAt: '2026-05-20T12:00:00.000Z',
              createdBy: { email: 'campaigner@infaq.ng' },
            },
          ],
          total: 1,
        },
      },
    },
  })
  getReviewQueue(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('search') search?: string,
  ) {
    return this.verificationService.getReviewQueue(Number(page), Number(limit), search);
  }

  @Post('campaigns/:id/review/start')
  @ApiOperation({ summary: 'Assign campaign to current admin (PENDING → UNDER_REVIEW)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { status: 'UNDER_REVIEW', reviewerId: 'cuid_admin' },
      },
    },
  })
  startReview(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.verificationService.startReview(id, user.sub);
  }

  @Post('campaigns/:id/review/approve')
  @ApiOperation({ summary: 'Approve campaign (UNDER_REVIEW → LIVE). Creates Paystack subaccount.' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { status: 'LIVE', subaccountCode: 'ACCT_xxxxxxxxxxxx' },
      },
    },
  })
  approve(@Param('id') id: string, @CurrentUser() user: JwtPayload, @Body() dto: ApproveDto) {
    return this.verificationService.approve(id, user.sub, dto.note);
  }

  @Post('campaigns/:id/review/reject')
  @ApiOperation({ summary: 'Reject campaign with reason (UNDER_REVIEW → REJECTED)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { status: 'REJECTED' },
      },
    },
  })
  reject(@Param('id') id: string, @CurrentUser() user: JwtPayload, @Body() dto: RejectDto) {
    return this.verificationService.reject(id, user.sub, dto.rejectionReason, dto.note);
  }

  @Get('campaigns/:id/review-log')
  @ApiOperation({ summary: 'Get full immutable review history for a campaign' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_1',
            action: 'STARTED',
            fromStatus: 'PENDING_REVIEW',
            toStatus: 'UNDER_REVIEW',
            note: 'Review started.',
            reviewer: { email: 'admin@infaq.ng' },
            createdAt: '2026-05-20T12:00:00.000Z',
          },
          {
            id: 'cuid_2',
            action: 'APPROVED',
            fromStatus: 'UNDER_REVIEW',
            toStatus: 'LIVE',
            note: 'Campaign verified.',
            reviewer: { email: 'admin@infaq.ng' },
            createdAt: '2026-05-20T13:00:00.000Z',
          },
        ],
      },
    },
  })
  getReviewLog(@Param('id') id: string) {
    return this.verificationService.getReviewLog(id);
  }
}
