import { Controller, Get, Post, Body, Param, UseGuards, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';

import { CampaignVerificationService } from './campaign-verification.service';
import { ApproveDto, RejectDto } from './dto/review.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminMfaGuard } from '../auth/guards/admin-mfa.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole, JwtPayload } from '@infaq/types';

@ApiTags('Admin')
@Controller('admin')
@UseGuards(JwtAuthGuard, AdminMfaGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class CampaignVerificationController {
  constructor(private readonly verificationService: CampaignVerificationService) {}

  @Get('campaigns/review-queue')
  @ApiOperation({ summary: 'Get campaigns awaiting review (oldest first)' })
  getReviewQueue(@Query('page') page = 1, @Query('limit') limit = 20) {
    return this.verificationService.getReviewQueue(Number(page), Number(limit));
  }

  @Post('campaigns/:id/review/start')
  @ApiOperation({ summary: 'Assign campaign to current admin (PENDING → UNDER_REVIEW)' })
  startReview(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.verificationService.startReview(id, user.sub);
  }

  @Post('campaigns/:id/review/approve')
  @ApiOperation({ summary: 'Approve campaign (UNDER_REVIEW → LIVE)' })
  approve(@Param('id') id: string, @CurrentUser() user: JwtPayload, @Body() dto: ApproveDto) {
    return this.verificationService.approve(id, user.sub, dto.note);
  }

  @Post('campaigns/:id/review/reject')
  @ApiOperation({ summary: 'Reject campaign with reason (UNDER_REVIEW → REJECTED)' })
  reject(@Param('id') id: string, @CurrentUser() user: JwtPayload, @Body() dto: RejectDto) {
    return this.verificationService.reject(id, user.sub, dto.rejectionReason, dto.note);
  }

  @Get('campaigns/:id/review-log')
  @ApiOperation({ summary: 'Get full immutable review history for a campaign' })
  getReviewLog(@Param('id') id: string) {
    return this.verificationService.getReviewLog(id);
  }
}
