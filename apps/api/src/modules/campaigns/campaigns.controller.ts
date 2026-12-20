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
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiQuery,
} from '@nestjs/swagger';
import { CampaignStatus, CauseType, GivingType, RecipientType } from '@prisma/client';
import { CampaignSortBy } from './dto/query-campaigns.dto';
import { Throttle } from '@nestjs/throttler';

import { CampaignsService } from './campaigns.service';
import { CreateCampaignDto } from './dto/create-campaign.dto';
import { UpdateCampaignDto, AddBankDetailDto, AddDocumentDto } from './dto/update-campaign.dto';
import { PostCampaignUpdateDto } from '../admin/dto/admin-campaign.dto';
import { QueryCampaignsDto } from './dto/query-campaigns.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { IsCampaignerGuard } from '../auth/guards/is-campaigner.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { JwtPayload } from '@infaq/types';

@ApiTags('Campaigns')
@Controller()
@UseGuards(JwtAuthGuard)
export class CampaignsController {
  constructor(private readonly campaignsService: CampaignsService) {}

  // ── Public endpoints ──────────────────────────────────────────────────────

  @Public()
  @Get('campaigns')
  @ApiOperation({ summary: 'List live, paused, and completed campaigns (paginated, cached 30s)' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 12 })
  @ApiQuery({ name: 'sort', required: false, enum: CampaignSortBy, example: CampaignSortBy.RECENT })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: [CampaignStatus.LIVE, CampaignStatus.PAUSED, CampaignStatus.COMPLETED],
  })
  @ApiQuery({ name: 'causeType', required: false, enum: CauseType })
  @ApiQuery({ name: 'givingType', required: false, enum: GivingType })
  @ApiQuery({ name: 'recipientType', required: false, enum: RecipientType })
  @ApiQuery({ name: 'isFeatured', required: false, type: Boolean })
  @ApiQuery({ name: 'isZakatEligible', required: false, type: Boolean })
  @ApiQuery({ name: 'isRamadan', required: false, type: Boolean })
  @ApiQuery({ name: 'tag', required: false, type: String })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              title: '1000 Quran Donation Rally',
              slug: 'ab3it',
              tagline: 'Help distribute Qurans to underserved communities.',
              causeType: 'EDUCATION',
              givingType: 'SADAQAH',
              urgencyLevel: 'HIGH',
              amountRaisedKobo: '25000000',
              goalAmountKobo: 250000000,
              currency: 'NGN',
              coverImages: ['/images/quran.png'],
              status: 'LIVE',
            },
          ],
          total: 5,
          page: 1,
          limit: 12,
        },
      },
    },
  })
  findAll(@Query() query: QueryCampaignsDto) {
    return this.campaignsService.findAll(query);
  }

  @Public()
  @Get('campaigns/ramadan/stats')
  @ApiOperation({ summary: 'Aggregate stats for Raise for Ramadan campaigns (cached 60s)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          totalRaisedKobo: '150000000',
          goalTotalKobo: '500000000',
          activeCampaigns: 8,
          completedCampaigns: 2,
          totalCampaigns: 10,
          donorCount: 245,
        },
      },
    },
  })
  getRamadanStats() {
    return this.campaignsService.getRamadanStats();
  }

  @Public()
  @Get('campaigns/:id/updates')
  @ApiOperation({ summary: 'List published campaign updates (public)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_1',
            title: 'First 250 Qurans distributed!',
            body: '<p>Alhamdulillah...</p>',
            imageUrl: null,
            createdAt: '2026-05-20T12:00:00.000Z',
          },
        ],
      },
    },
  })
  getCampaignUpdates(@Param('id') id: string) {
    return this.campaignsService.getCampaignUpdates(id);
  }

  @Public()
  @Get('campaigns/:slug')
  @ApiOperation({ summary: 'Get campaign by slug with stats' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          title: '1000 Quran Donation Rally',
          slug: 'ab3it',
          tagline: 'Help distribute Qurans to underserved communities.',
          story: '<p>Campaign story HTML...</p>',
          causeType: 'EDUCATION',
          givingType: 'SADAQAH',
          isZakatEligible: false,
          goalAmountKobo: 250000000,
          currency: 'NGN',
          status: 'LIVE',
          urgencyLevel: 'HIGH',
          coverImages: ['/images/quran.png'],
          milestones: [{ id: 'cuid', label: '250 Qurans', targetKobo: 62500000, reachedAt: null }],
          stats: {
            totalRaisedKobo: '25000000',
            donorCount: 42,
            daysLeft: 14,
            percentFunded: 10,
          },
        },
      },
    },
  })
  findBySlug(@Param('slug') slug: string) {
    return this.campaignsService.findBySlug(slug);
  }

  @Public()
  @Post('campaigns/:id/share')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Increment share counter for a campaign (deduplicated per IP/hour)' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { shares: 42 } } },
  })
  recordShare(@Param('id') id: string, @ClientInfo() clientInfo?: ClientInfo) {
    return this.campaignsService.recordShare(id, clientInfo?.ipAddress);
  }

  @Public()
  @Get('stats')
  @ApiOperation({ summary: 'Platform-wide stats (cached 300s)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          activeCampaigns: 10,
          totalCampaigns: 32,
          donorCount: 250,
          totalRaisedKobo: 1500000000,
        },
      },
    },
  })
  getPlatformStats() {
    return this.campaignsService.getPlatformStats();
  }

  @Public()
  @Get('causes/stats')
  @ApiOperation({ summary: 'Active campaign count by cause type (cached 600s)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { EDUCATION: 3, HEALTH: 2, EMERGENCY: 1, HUMANITARIAN: 1, ORPHAN: 1, MASJID: 1 },
      },
    },
  })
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
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', slug: 'k9m2q', status: 'DRAFT' },
      },
    },
  })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateCampaignDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.campaignsService.create(user.sub, dto, clientInfo);
  }

  @Patch('campaigns/:id')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Update DRAFT or REJECTED campaign' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', slug: 'k9m2q', status: 'DRAFT' },
      },
    },
  })
  update(@Param('id') id: string, @CurrentUser() user: JwtPayload, @Body() dto: UpdateCampaignDto) {
    return this.campaignsService.update(id, user.sub, dto);
  }

  @Post('campaigns/:id/bank-details')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Add/update bank details for campaign (account validated via Paystack)',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          campaignId: 'cuid_example',
          bankName: 'First Bank of Nigeria',
          accountName: 'INFAQ CHARITY FOUNDATION',
          accountNumber: '[encrypted]',
        },
      },
    },
  })
  upsertBankDetails(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AddBankDetailDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.campaignsService.upsertBankDetails(id, user.sub, dto, clientInfo);
  }

  @Post('campaigns/:id/documents')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Add a supporting document to campaign (max 10)' })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          campaignId: 'cuid_campaign',
          url: 'https://res.cloudinary.com/ddxssowqb/raw/upload/campaigns/documents/private/doc.pdf',
          publicId: 'campaigns/documents/private/doc',
          fileType: 'pdf',
          label: 'Registration Certificate',
        },
      },
    },
  })
  addDocument(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: AddDocumentDto,
  ) {
    return this.campaignsService.addDocument(id, user.sub, dto);
  }

  @Post('campaigns/:id/reopen')
  @UseGuards(IsCampaignerGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Reopen rejected campaign back to DRAFT for editing (REJECTED → DRAFT)',
  })
  @ApiOkResponse({
    schema: { example: { success: true, data: { status: 'DRAFT' } } },
  })
  reopen(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.reopen(id, user.sub);
  }

  @Post('campaigns/:id/updates')
  @UseGuards(IsCampaignerGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Campaigner submits a campaign update for admin approval (LIVE campaigns only)',
  })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          status: 'PENDING',
          title: 'First batch distributed!',
        },
      },
    },
  })
  submitUpdate(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: PostCampaignUpdateDto,
  ) {
    return this.campaignsService.submitCampaignUpdate(id, user.sub, dto);
  }

  @Post('campaigns/:id/submit')
  @UseGuards(IsCampaignerGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Submit campaign for review (DRAFT → PENDING_REVIEW)' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { status: 'PENDING_REVIEW' } } },
  })
  submit(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.submit(id, user.sub);
  }

  @Get('me/campaigns')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: "List authenticated campaigner's campaigns" })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 12 })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              title: 'Help Rebuild Masjid Al-Noor',
              slug: 'k9m2q',
              status: 'LIVE',
              amountRaisedKobo: '0',
              goalAmountKobo: 5000000000,
            },
          ],
          total: 1,
        },
      },
    },
  })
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
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          title: 'Help Rebuild Masjid Al-Noor',
          slug: 'k9m2q',
          status: 'UNDER_REVIEW',
          lastReviewLog: {
            action: 'STARTED',
            note: 'Review started.',
            createdAt: '2026-05-20T12:00:00.000Z',
          },
        },
      },
    },
  })
  findMyOne(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.findMyOne(id, user.sub);
  }

  @Get('me/campaigns/:id/milestones')
  @UseGuards(IsCampaignerGuard)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get milestones for owned campaign' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          { id: 'cuid_1', label: '250 Qurans', targetKobo: 62500000, reachedAt: null },
          { id: 'cuid_2', label: '500 Qurans', targetKobo: 125000000, reachedAt: null },
        ],
      },
    },
  })
  getMyMilestones(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.getMyMilestones(id, user.sub);
  }

  @Delete('campaigns/:id')
  @UseGuards(IsCampaignerGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Soft-delete a DRAFT or REJECTED campaign' })
  @ApiNoContentResponse({ description: 'Campaign soft-deleted successfully.' })
  remove(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.campaignsService.remove(id, user.sub);
  }
}
