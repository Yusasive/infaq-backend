import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { CampaignsService } from './campaigns.service';
import { CreateCampaignDto } from './dto/create-campaign.dto';
import { UpdateCampaignDto, AddBankDetailDto, AddDocumentDto } from './dto/update-campaign.dto';
import { QueryCampaignsDto } from './dto/query-campaigns.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { IsCampaignerGuard } from '../auth/guards/is-campaigner.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { JwtPayload } from '@infaq/types';

@ApiTags('Campaigns')
@Controller()
@UseGuards(JwtAuthGuard)
export class CampaignsController {
  constructor(private readonly campaignsService: CampaignsService) {}

  // ── Public endpoints ──────────────────────────────────────────────────────

  @Public()
  @Get('campaigns')
  @ApiOperation({ summary: 'List live campaigns (paginated, cached 30s)' })
  findAll(@Query() query: QueryCampaignsDto) {
    return this.campaignsService.findAll(query);
  }

  @Public()
  @Get('campaigns/:slug')
  @ApiOperation({ summary: 'Get campaign by slug with stats' })
  findBySlug(@Param('slug') slug: string) {
    return this.campaignsService.findBySlug(slug);
  }

  @Public()
  @Get('stats')
  @ApiOperation({ summary: 'Platform-wide stats (cached 300s)' })
  getPlatformStats() {
    return this.campaignsService.getPlatformStats();
  }

  @Public()
  @Get('causes/stats')
  @ApiOperation({ summary: 'Active campaign count by cause type (cached 600s)' })
  getCausesStats() {
    return this.campaignsService.getCausesStats();
  }

  // ── Campaigner endpoints ──────────────────────────────────────────────────

  @Post('campaigns')
  @UseGuards(IsCampaignerGuard)
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ submit: { limit: 3, ttl: 86400000 } })
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Create campaign as DRAFT' })
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateCampaignDto) {
    return this.campaignsService.create(user.sub, dto);
  }

  @Patch('campaigns/:id')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update DRAFT or REJECTED campaign' })
  update(@Param('id') id: string, @CurrentUser() user: JwtPayload, @Body() dto: UpdateCampaignDto) {
    return this.campaignsService.update(id, user.sub, dto);
  }

  @Post('campaigns/:id/bank-details')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Add/update bank details for campaign' })
  upsertBankDetails(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AddBankDetailDto,
  ) {
    return this.campaignsService.upsertBankDetails(id, user.sub, dto);
  }

  @Post('campaigns/:id/documents')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Add a supporting document to campaign (max 10)' })
  addDocument(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AddDocumentDto,
  ) {
    return this.campaignsService.addDocument(id, user.sub, dto);
  }

  @Post('campaigns/:id/submit')
  @UseGuards(IsCampaignerGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Submit campaign for review (DRAFT → PENDING_REVIEW)' })
  submit(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.submit(id, user.sub);
  }

  @Get('me/campaigns')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: "List authenticated campaigner's campaigns" })
  findMyCampaigns(
    @CurrentUser() user: JwtPayload,
    @Query('page') page = 1,
    @Query('limit') limit = 12,
  ) {
    return this.campaignsService.findMyCampaigns(user.sub, Number(page), Number(limit));
  }

  @Get('me/campaigns/:id')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get owned campaign detail with last review log' })
  findMyOne(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.findMyOne(id, user.sub);
  }

  @Get('me/campaigns/:id/milestones')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get milestones for owned campaign' })
  getMyMilestones(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.getMyMilestones(id, user.sub);
  }

  @Delete('campaigns/:id')
  @UseGuards(IsCampaignerGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Soft-delete a DRAFT or REJECTED campaign' })
  remove(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.remove(id, user.sub);
  }
}
