import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { Response } from 'express';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiQuery,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiProduces,
  ApiBody,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';

import { DonationsService } from './donations.service';
import { InitiateDonationDto } from './dto/initiate-donation.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { JwtPayload } from '@infaq/types';
import { UpsertNotificationPreferenceDto } from './dto/notification-preference.dto';

@ApiTags('Donations')
@Controller()
@UseGuards(JwtAuthGuard)
export class DonationsController {
  constructor(private readonly donationsService: DonationsService) {}

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Post('donations/initiate')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ donation: { limit: 10, ttl: 60000 } })
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Initiate a donation and get payment access code' })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          donationId: 'cuid_example',
          reference: 'INF-abc123xyz456',
          authorizationUrl: 'https://checkout.paystack.com/abc123xyz456',
          accessCode: 'abc123xyz456',
        },
      },
    },
  })
  initiate(@Body() dto: InitiateDonationDto, @Req() req: Request & { user?: JwtPayload }) {
    const ip = (req.headers['x-forwarded-for'] as string) ?? req.ip ?? '';
    const donorId = req.user?.sub ?? null;
    return this.donationsService.initiate(dto, donorId, ip);
  }

  @Public()
  @Post('donations/verify/:reference')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify payment with gateway (server-side)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          status: 'SUCCESSFUL',
          amountKobo: 500000,
          netAmountKobo: 500000,
          currency: 'NGN',
          gatewayReference: 'INF-abc123xyz456',
        },
      },
    },
  })
  verify(@Param('reference') reference: string) {
    return this.donationsService.verify(reference);
  }

  @Public()
  @Get('campaigns/:id/donations')
  @ApiOperation({
    summary: 'Public donation feed for a campaign',
    description:
      'Returns total raised, goal, percent funded, donor count, and paginated donation history. Respects donor visibility settings.',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          summary: {
            totalRaisedKobo: 25000000,
            goalAmountKobo: 250000000,
            percentFunded: 10,
            donorCount: 12,
            currency: 'NGN',
          },
          items: [
            {
              id: 'cuid_example',
              donorName: 'Yusuf A.',
              amountKobo: 500000,
              message: 'May Allah accept it.',
              createdAt: '2026-05-20T12:00:00.000Z',
            },
            {
              id: 'cuid_example2',
              donorName: 'Anonymous',
              amountKobo: 1000000,
              message: null,
              createdAt: '2026-05-19T10:00:00.000Z',
            },
          ],
          total: 12,
          page: 1,
          limit: 20,
        },
      },
    },
  })
  getDonationFeed(@Param('id') id: string, @Query('page') page = 1, @Query('limit') limit = 20) {
    return this.donationsService.getDonationFeed(id, Number(page), Number(limit));
  }

  @Get('me/donations')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Authenticated donor donation history' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [
            {
              id: 'cuid_example',
              amountKobo: 500000,
              status: 'SUCCESSFUL',
              campaign: { title: '1000 Quran Donation Rally', slug: '1000-quran-donation-rally' },
              createdAt: '2026-05-20T12:00:00.000Z',
            },
          ],
          total: 1,
        },
      },
    },
  })
  getMyDonations(
    @CurrentUser() user: JwtPayload,
    @Query('page') page = 1,
    @Query('limit') limit = 20,
  ) {
    return this.donationsService.getMyDonations(user.sub, Number(page), Number(limit));
  }

  @Get('me/donations/stats')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Get donation statistics for authenticated donor' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { totalDonatedKobo: 1500000, donationCount: 3, campaignCount: 2 },
      },
    },
  })
  getMyStats(@CurrentUser() user: JwtPayload) {
    return this.donationsService.getMyStats(user.sub);
  }

  @Get('me/recurring')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List all recurring donation plans for the authenticated donor' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_example',
            amountKobo: 500000,
            status: 'ACTIVE',
            campaign: { title: '1000 Quran Donation Rally', slug: '1000-quran-donation-rally' },
            createdAt: '2026-05-20T12:00:00.000Z',
          },
        ],
      },
    },
  })
  getMyPlans(@CurrentUser() user: JwtPayload) {
    return this.donationsService.getMyPlans(user.sub);
  }

  @Patch('me/recurring/:planId')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Pause, resume, or cancel recurring donation plan' })
  @ApiBody({
    schema: {
      properties: {
        action: { type: 'string', enum: ['pause', 'resume', 'cancel'], example: 'pause' },
      },
      required: ['action'],
    },
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', status: 'PAUSED' },
      },
    },
  })
  manageRecurring(
    @Param('planId') planId: string,
    @CurrentUser() user: JwtPayload,
    @Body('action') action: 'pause' | 'resume' | 'cancel',
  ) {
    return this.donationsService.manageRecurringPlan(planId, user.sub, action);
  }

  @Get('me/donations/:id/receipt-token')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Generate a time-limited receipt access token' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' },
      },
    },
  })
  getReceiptToken(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.donationsService.getReceiptToken(id, user.sub);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('donations/receipt/:id/pdf')
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary: 'Download donation receipt as PDF — Bearer token or ?token= signed URL',
  })
  @ApiQuery({ name: 'token', required: false })
  async getReceiptPdf(
    @Param('id') id: string,
    @Query('token') token: string | undefined,
    @Req() req: Request & { user?: JwtPayload },
    @Res() res: Response,
  ) {
    const donorId = (req as unknown as { user?: JwtPayload }).user?.sub ?? null;
    const pdfBuffer = await this.donationsService.getReceiptPdf(id, donorId, token ?? null);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="receipt-${id}.pdf"`);
    res.send(pdfBuffer);
  }

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('donations/receipt/:id')
  @ApiOperation({
    summary: 'Get donation receipt — authenticated via Bearer token or ?token= signed URL',
  })
  @ApiQuery({
    name: 'token',
    required: false,
    description: '15-minute signed token from receipt email',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          reference: 'INF-abc123xyz456',
          amountKobo: 500000,
          netAmountKobo: 500000,
          currency: 'NGN',
          status: 'SUCCESSFUL',
          donorName: 'Yusuf Abdullahi',
          donorEmail: 'donor@example.com',
          message: 'May Allah accept it.',
          campaign: { title: '1000 Quran Donation Rally', slug: '1000-quran-donation-rally' },
          createdAt: '2026-05-20T12:00:00.000Z',
        },
      },
    },
  })
  getReceipt(
    @Param('id') id: string,
    @Query('token') token: string | undefined,
    @Req() req: Request & { user?: JwtPayload },
  ) {
    const donorId = req.user?.sub ?? null;
    return this.donationsService.getReceipt(id, donorId, token ?? null);
  }

  @Get('me/donations/export')
  @ApiBearerAuth('access-token')
  @ApiProduces('application/pdf')
  @ApiOperation({ summary: 'Export all donation history as PDF' })
  async exportMyDonations(@CurrentUser() user: JwtPayload, @Res() res: Response) {
    const pdfBuffer = await this.donationsService.getMyDonationsExport(user.sub);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="donation-history.pdf"');
    res.send(pdfBuffer);
  }

  @Get('me/notification-preferences')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List notification preferences for the authenticated user' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          { id: 'cuid_example', campaignId: null, type: 'DONATION_RECEIPT', enabled: true },
          {
            id: 'cuid_example2',
            campaignId: 'cuid_campaign',
            type: 'CAMPAIGN_UPDATE',
            enabled: false,
          },
        ],
      },
    },
  })
  getNotificationPreferences(@CurrentUser() user: JwtPayload) {
    return this.donationsService.getNotificationPreferences(user.sub);
  }

  @Patch('me/notification-preferences')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Upsert a notification preference for the authenticated user' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', campaignId: null, type: 'DONATION_RECEIPT', enabled: false },
      },
    },
  })
  upsertNotificationPreference(
    @CurrentUser() user: JwtPayload,
    @Body() dto: UpsertNotificationPreferenceDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.donationsService.upsertNotificationPreference(user.sub, dto, clientInfo);
  }
}
