import { Controller, Get, Post, Patch, Delete, Param, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { JwtPayload, UserRole } from '@infaq/types';

import { RamadanService } from './ramadan.service';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import {
  AssignRamadanCampaignDto,
  CreateRamadanCampaignTypeDto,
  CreateRamadanSeasonDto,
  CreateRamadanWebinarDto,
  ReorderRamadanCampaignsDto,
  UpdateRamadanCampaignTypeDto,
  UpdateRamadanSeasonDto,
  UpdateRamadanWebinarDto,
} from './dto/ramadan.dto';

@ApiTags('Ramadan')
@Controller()
export class RamadanController {
  constructor(private readonly ramadanService: RamadanService) {}

  // ── Public endpoints ──────────────────────────────────────────────────────

  @Public()
  @Get('ramadan/active')
  @ApiOperation({
    summary:
      'Get active published Ramadan season with approved live campaigns, badges, goal, raised milestone, and webinars. Returns { active: false, season: null } when no season is published.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          active: true,
          season: {
            id: 'cuid_season',
            year: 2027,
            name: 'Ramadan 1448 AH (2027)',
            slug: 'ramadan-2027',
            status: 'PUBLISHED',
            currency: 'NGN',
            goalAmountKobo: '5000000000',
            totalRaisedKobo: '1250000000',
            percentFunded: 25,
            donorCount: 142,
            campaignCount: 6,
          },
          campaigns: [],
          webinars: [],
        },
      },
    },
  })
  getActiveSeason() {
    return this.ramadanService.getActiveSeason();
  }

  @Public()
  @Get('ramadan/seasons')
  @ApiOperation({ summary: 'List published and archived Ramadan seasons with their totals' })
  listPublicSeasons() {
    return this.ramadanService.listPublicSeasons();
  }

  @Public()
  @Get('ramadan/seasons/:slug')
  @ApiOperation({ summary: 'Get a published or archived Ramadan season by slug' })
  getPublicSeasonBySlug(@Param('slug') slug: string) {
    return this.ramadanService.getPublicSeasonBySlug(slug);
  }

  // ── Admin: Seasons ────────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Get('admin/ramadan/seasons')
  @ApiOperation({ summary: 'List all Ramadan seasons (DRAFT, PUBLISHED, ARCHIVED)' })
  adminListSeasons() {
    return this.ramadanService.adminListSeasons();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Post('admin/ramadan/seasons')
  @ApiOperation({ summary: 'Create a yearly Ramadan season' })
  adminCreateSeason(
    @Body() dto: CreateRamadanSeasonDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.adminCreateSeason(dto, actor, clientInfo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Get('admin/ramadan/seasons/:id')
  @ApiOperation({ summary: 'Get full admin detail for a Ramadan season' })
  adminGetSeason(@Param('id') id: string) {
    return this.ramadanService.adminGetSeason(id);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Patch('admin/ramadan/seasons/:id')
  @ApiOperation({
    summary: 'Update a Ramadan season or change its status (DRAFT/PUBLISHED/ARCHIVED)',
  })
  adminUpdateSeason(
    @Param('id') id: string,
    @Body() dto: UpdateRamadanSeasonDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.adminUpdateSeason(id, dto, actor, clientInfo);
  }

  // ── Admin: Campaign Assignment & Display Order ────────────────────────────

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Post('admin/ramadan/seasons/:id/campaigns')
  @ApiOperation({
    summary: 'Assign an existing campaign to a Ramadan season with optional badge and order',
  })
  assignCampaign(
    @Param('id') seasonId: string,
    @Body() dto: AssignRamadanCampaignDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.assignCampaign(seasonId, dto, actor, clientInfo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Patch('admin/ramadan/seasons/:id/campaigns/reorder')
  @ApiOperation({
    summary: 'Reorder assigned campaigns (and optionally update badges) within a season',
  })
  reorderCampaigns(
    @Param('id') seasonId: string,
    @Body() dto: ReorderRamadanCampaignsDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.reorderCampaigns(seasonId, dto, actor, clientInfo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Delete('admin/ramadan/seasons/:id/campaigns/:campaignId')
  @ApiOperation({
    summary: 'Unassign a campaign from a Ramadan season (preserves past donation attribution)',
  })
  unassignCampaign(
    @Param('id') seasonId: string,
    @Param('campaignId') campaignId: string,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.unassignCampaign(seasonId, campaignId, actor, clientInfo);
  }

  // ── Admin: Campaign Types (Badges) ────────────────────────────────────────

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Get('admin/ramadan/campaign-types')
  @ApiOperation({ summary: 'List all Ramadan campaign types / badges' })
  listCampaignTypes() {
    return this.ramadanService.listCampaignTypes();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Post('admin/ramadan/campaign-types')
  @ApiOperation({ summary: 'Create a Ramadan campaign type / badge (e.g. Ramadan Waqf, Iftar)' })
  createCampaignType(
    @Body() dto: CreateRamadanCampaignTypeDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.createCampaignType(dto, actor, clientInfo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Patch('admin/ramadan/campaign-types/:id')
  @ApiOperation({ summary: 'Update a Ramadan campaign type / badge' })
  updateCampaignType(
    @Param('id') id: string,
    @Body() dto: UpdateRamadanCampaignTypeDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.updateCampaignType(id, dto, actor, clientInfo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Delete('admin/ramadan/campaign-types/:id')
  @ApiOperation({ summary: 'Delete a Ramadan campaign type / badge' })
  deleteCampaignType(
    @Param('id') id: string,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.deleteCampaignType(id, actor, clientInfo);
  }

  // ── Admin: Webinars ───────────────────────────────────────────────────────

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Post('admin/ramadan/seasons/:id/webinars')
  @ApiOperation({ summary: 'Add an optional webinar event to a Ramadan season' })
  createWebinar(
    @Param('id') seasonId: string,
    @Body() dto: CreateRamadanWebinarDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.createWebinar(seasonId, dto, actor, clientInfo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Patch('admin/ramadan/webinars/:id')
  @ApiOperation({ summary: 'Update a Ramadan webinar event' })
  updateWebinar(
    @Param('id') id: string,
    @Body() dto: UpdateRamadanWebinarDto,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.updateWebinar(id, dto, actor, clientInfo);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('access-token')
  @Delete('admin/ramadan/webinars/:id')
  @ApiOperation({ summary: 'Delete a Ramadan webinar event' })
  deleteWebinar(
    @Param('id') id: string,
    @CurrentUser() actor: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.ramadanService.deleteWebinar(id, actor, clientInfo);
  }
}
