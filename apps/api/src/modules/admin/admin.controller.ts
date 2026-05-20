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
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiProduces,
} from '@nestjs/swagger';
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
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          totalCampaigns: 10,
          liveCampaigns: 4,
          totalDonors: 250,
          totalRaisedKobo: 1500000000,
          pendingWithdrawals: 2,
          pendingReviews: 1,
        },
      },
    },
  })
  getDashboardStats() {
    return this.adminService.getDashboardStats();
  }

  @Get('donations/recent')
  @ApiOperation({ summary: 'Last 20 donations across all campaigns' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_example',
            amountKobo: 500000,
            status: 'SUCCESSFUL',
            donorName: 'Yusuf A.',
            campaign: { title: '1000 Quran Donation Rally' },
            createdAt: '2026-05-20T12:00:00.000Z',
          },
        ],
      },
    },
  })
  getRecentDonations() {
    return this.adminService.getRecentDonations();
  }

  // ── Campaigns ──────────────────────────────────────────────────────────────

  @Get('campaigns/:id')
  @ApiOperation({ summary: 'Get single campaign by ID (admin view)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          title: '1000 Quran Donation Rally',
          slug: '1000-quran-donation-rally',
          status: 'LIVE',
          raisedKobo: 25000000,
          goalAmountKobo: 250000000,
          subaccountCode: 'ACCT_xxxxxxxxxxxx',
          createdBy: { email: 'campaigner@infaq.ng' },
        },
      },
    },
  })
  getCampaignById(@Param('id') id: string) {
    return this.adminService.getCampaignById(id);
  }

  @Get('campaigns')
  @ApiOperation({ summary: 'List all campaigns with optional status filter' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              title: '1000 Quran Donation Rally',
              status: 'LIVE',
              raisedKobo: 25000000,
            },
          ],
          total: 10,
        },
      },
    },
  })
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
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', slug: 'help-rebuild-masjid-al-noor', status: 'DRAFT' },
      },
    },
  })
  createAdminCampaign(@CurrentUser() user: JwtPayload, @Body() dto: AdminCreateCampaignDto) {
    return this.campaignsService.create(user.sub, dto);
  }

  @Post('campaigns/:id/publish')
  @ApiOperation({ summary: 'Publish admin-created campaign directly to LIVE' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { status: 'LIVE' } } },
  })
  publishAdminCampaign(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.adminService.publishAdminCampaign(id, user.sub);
  }

  @Patch('campaigns/:id')
  @ApiOperation({ summary: 'Update any campaign field (admin override)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', slug: 'help-rebuild-masjid-al-noor', status: 'LIVE' },
      },
    },
  })
  updateCampaign(
    @Param('id') id: string,
    @Body() dto: UpdateCampaignDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.campaignsService.update(id, user.sub, dto);
  }

  @Post('campaigns/:id/pause')
  @ApiOperation({ summary: 'Pause a live campaign' })
  @ApiOkResponse({ schema: { example: { success: true, data: { status: 'PAUSED' } } } })
  pauseCampaign(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AdminActionNoteDto,
  ) {
    return this.adminService.pauseCampaign(id, user.sub, dto.note);
  }

  @Post('campaigns/:id/resume')
  @ApiOperation({ summary: 'Resume a paused campaign' })
  @ApiOkResponse({ schema: { example: { success: true, data: { status: 'LIVE' } } } })
  resumeCampaign(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AdminActionNoteDto,
  ) {
    return this.adminService.resumeCampaign(id, user.sub, dto.note);
  }

  @Post('campaigns/:id/archive')
  @ApiOperation({ summary: 'Archive a campaign (any status)' })
  @ApiOkResponse({ schema: { example: { success: true, data: { status: 'ARCHIVED' } } } })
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
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          campaignId: 'cuid_campaign',
          title: 'First 250 Qurans distributed!',
          body: '<p>Alhamdulillah, we have distributed the first batch...</p>',
          createdAt: '2026-05-20T12:00:00.000Z',
        },
      },
    },
  })
  postCampaignUpdate(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: PostCampaignUpdateDto,
  ) {
    return this.adminService.postCampaignUpdate(id, user.sub, dto);
  }

  @Get('campaigns/:id/donors/export')
  @ApiOperation({ summary: 'Export donor list as CSV' })
  @ApiProduces('text/csv')
  @ApiOkResponse({ description: 'CSV file download with donor list.' })
  async exportDonors(@Param('id') id: string, @Res() res: Response) {
    const csv = await this.adminService.exportDonorsCSV(id);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="donors-${id}.csv"`);
    res.send(csv);
  }
}
