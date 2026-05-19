import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Response } from 'express';
import { CampaignStatus } from '@prisma/client';

import { AdminService } from './admin.service';
import { CampaignsService } from '../campaigns/campaigns.service';
import {
  PostCampaignUpdateDto,
  AdminActionNoteDto,
  AdminCreateCampaignDto,
} from './dto/admin-campaign.dto';
import { UpdateCampaignDto } from '../campaigns/dto/update-campaign.dto';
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
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly campaignsService: CampaignsService,
  ) {}

  // ── Dashboard ──────────────────────────────────────────────────────────────

  @Get('dashboard/stats')
  @ApiOperation({ summary: 'Admin dashboard KPIs (cached 60s)' })
  getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('donations/recent')
  @ApiOperation({ summary: 'Last 20 donations across all campaigns' })
  getRecentDonations() {
    return this.adminService.getRecentDonations();
  }

  // ── Campaigns ──────────────────────────────────────────────────────────────

  @Get('campaigns/:id')
  @ApiOperation({ summary: 'Get single campaign by ID (admin view)' })
  getCampaignById(@Param('id') id: string) {
    return this.adminService.getCampaignById(id);
  }

  @Get('campaigns')
  @ApiOperation({ summary: 'List all campaigns with optional status filter' })
  listAllCampaigns(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('status') status?: CampaignStatus,
  ) {
    return this.adminService.listAllCampaigns(Number(page), Number(limit), status);
  }

  @Post('campaigns')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Admin-direct campaign creation (source=ADMIN)' })
  createAdminCampaign(@CurrentUser() user: JwtPayload, @Body() dto: AdminCreateCampaignDto) {
    return this.campaignsService.create(user.sub, dto);
  }

  @Post('campaigns/:id/publish')
  @ApiOperation({ summary: 'Publish admin-created campaign directly to LIVE' })
  publishAdminCampaign(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.adminService.publishAdminCampaign(id, user.sub);
  }

  @Patch('campaigns/:id')
  @ApiOperation({ summary: 'Update any campaign field (admin override)' })
  updateCampaign(
    @Param('id') id: string,
    @Body() dto: UpdateCampaignDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.campaignsService.update(id, user.sub, dto);
  }

  @Post('campaigns/:id/pause')
  @ApiOperation({ summary: 'Pause a live campaign' })
  pauseCampaign(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AdminActionNoteDto,
  ) {
    return this.adminService.pauseCampaign(id, user.sub, dto.note);
  }

  @Post('campaigns/:id/resume')
  @ApiOperation({ summary: 'Resume a paused campaign' })
  resumeCampaign(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AdminActionNoteDto,
  ) {
    return this.adminService.resumeCampaign(id, user.sub, dto.note);
  }

  @Post('campaigns/:id/archive')
  @ApiOperation({ summary: 'Archive a campaign (any status)' })
  archiveCampaign(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AdminActionNoteDto,
  ) {
    return this.adminService.archiveCampaign(id, user.sub, dto.note);
  }

  @Post('campaigns/:id/updates')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Post a campaign update (notifies opted-in donors)' })
  postCampaignUpdate(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: PostCampaignUpdateDto,
  ) {
    return this.adminService.postCampaignUpdate(id, user.sub, dto);
  }

  @Get('campaigns/:id/donors/export')
  @ApiOperation({ summary: 'Export donor list as CSV' })
  async exportDonors(@Param('id') id: string, @Res() res: Response) {
    const csv = await this.adminService.exportDonorsCSV(id);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="donors-${id}.csv"`);
    res.send(csv);
  }
}
