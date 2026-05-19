import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';

import { DonationsService } from './donations.service';
import { InitiateDonationDto } from './dto/initiate-donation.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { IdempotencyInterceptor } from '../../common/interceptors/idempotency.interceptor';
import { JwtPayload } from '@infaq/types';

@ApiTags('Donations')
@Controller()
@UseGuards(JwtAuthGuard)
export class DonationsController {
  constructor(private readonly donationsService: DonationsService) {}

  @Public()
  @Post('donations/initiate')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ donation: { limit: 10, ttl: 60000 } })
  @UseInterceptors(IdempotencyInterceptor)
  @ApiOperation({ summary: 'Initiate a donation and get payment access code' })
  initiate(@Body() dto: InitiateDonationDto, @Req() req: Request & { user?: JwtPayload }) {
    const ip = (req.headers['x-forwarded-for'] as string) ?? req.ip ?? '';
    const donorId = req.user?.sub ?? null;
    return this.donationsService.initiate(dto, donorId, ip);
  }

  @Public()
  @Post('donations/verify/:reference')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify payment with gateway (server-side)' })
  verify(@Param('reference') reference: string) {
    return this.donationsService.verify(reference);
  }

  @Public()
  @Get('campaigns/:id/donations')
  @ApiOperation({ summary: 'Public donation feed for a campaign (respects visibility)' })
  getDonationFeed(@Param('id') id: string, @Query('page') page = 1, @Query('limit') limit = 20) {
    return this.donationsService.getDonationFeed(id, Number(page), Number(limit));
  }

  @Get('me/donations')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Authenticated donor donation history' })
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
  getMyStats(@CurrentUser() user: JwtPayload) {
    return this.donationsService.getMyStats(user.sub);
  }

  @Get('me/recurring')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List all recurring donation plans for the authenticated donor' })
  getMyPlans(@CurrentUser() user: JwtPayload) {
    return this.donationsService.getMyPlans(user.sub);
  }

  @Patch('me/recurring/:planId')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Pause, resume, or cancel recurring donation plan' })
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
  getReceiptToken(@Param('id') id: string, @CurrentUser() user: JwtPayload) {
    return this.donationsService.getReceiptToken(id, user.sub);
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
  getReceipt(
    @Param('id') id: string,
    @Query('token') token: string | undefined,
    @Req() req: Request & { user?: JwtPayload },
  ) {
    const donorId = req.user?.sub ?? null;
    return this.donationsService.getReceipt(id, donorId, token ?? null);
  }
}
