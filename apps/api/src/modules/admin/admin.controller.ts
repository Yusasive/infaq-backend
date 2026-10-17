import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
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
  ApiQuery,
  ApiBody,
} from '@nestjs/swagger';
import { Response } from 'express';
import { CampaignStatus } from '@prisma/client';

import { AdminService } from './admin.service';
import { CampaignsService } from '../campaigns/campaigns.service';
import {
  PostCampaignUpdateDto,
  AdminActionNoteDto,
  AdminCreateCampaignDto,
  RejectUpdateDto,
  RaisedAdjustmentDto,
  DeleteCampaignDto,
  BulkDeleteCampaignsDto,
  RegenerateDonationAccountDto,
  SetDonationAccountDisplayNameDto,
  ReprovisionPaymentAccountsDto,
  BulkReprovisionPaymentAccountsDto,
  HistoricalImportDto,
} from './dto/admin-campaign.dto';
import { InviteAdminDto } from './dto/invite-admin.dto';
import { QueryUsersDto } from './dto/query-users.dto';
import { UpdateUserRoleDto } from './dto/update-user-role.dto';
import { UpdateCampaignerStatusDto } from './dto/update-campaigner-status.dto';
import {
  UpdateCampaignDto,
  AddBankDetailDto,
  AddDocumentDto,
} from '../campaigns/dto/update-campaign.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { UserRole, JwtPayload } from '@infaq/types';

@ApiTags('Admin')
@Controller('admin')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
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
          pendingReviewCount: 1,
          liveCampaignCount: 4,
          totalRaisedKobo: '1500000000',
          pendingWithdrawalsCount: 2,
          pendingWithdrawalsAmountKobo: '250000000',
          newUsersLast24h: 3,
          newCampaignsLast24h: 1,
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

  @Get('donations')
  @ApiOperation({ summary: 'List all successful donations, paginated and searchable' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description: 'Matches donor name, donor email, gateway reference, or campaign title',
  })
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
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      },
    },
  })
  listAllDonations(
    @Query('page') page = 1,
    @Query('limit') limit = 20,
    @Query('search') search?: string,
  ) {
    return this.adminService.listAllDonations(Number(page), Number(limit), search);
  }

  // ── Campaigns ──────────────────────────────────────────────────────────────

  // NOTE: literal routes like 'campaigns/updates' must be declared before
  // 'campaigns/:id', otherwise Nest/Express matches ':id' first (id='updates').
  @Get('campaigns/updates')
  @ApiOperation({ summary: 'List campaign updates pending admin approval' })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          items: [{ id: 'cuid_1', title: 'First batch done!', status: 'PENDING' }],
          total: 1,
        },
      },
    },
  })
  getPendingUpdates(@Query('page') page = 1, @Query('limit') limit = 20) {
    return this.adminService.getPendingUpdates(Number(page), Number(limit));
  }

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
          amountRaisedKobo: 25000000,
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
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 20 })
  @ApiQuery({ name: 'status', required: false, enum: CampaignStatus })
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
              title: '1000 Quran Donation Rally',
              status: 'LIVE',
              amountRaisedKobo: 25000000,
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
    @Query('search') search?: string,
  ) {
    return this.adminService.listAllCampaigns(Number(page), Number(limit), status, search);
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
    return this.campaignsService.create(user.sub, dto, undefined, 'ADMIN');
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
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.campaignsService.adminUpdate(id, dto, user, clientInfo);
  }

  @Post('campaigns/:id/bank-details')
  @ApiOperation({
    summary: 'Add/update bank details for any campaign (admin override)',
    description:
      "Unlike the campaigner's own bank-details endpoint, this works on any campaign regardless of owner.",
  })
  @ApiBody({ type: AddBankDetailDto })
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
  upsertCampaignBankDetails(
    @Param('id') id: string,
    @Body() dto: AddBankDetailDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.campaignsService.adminUpsertBankDetails(id, dto, user, clientInfo);
  }

  @Post('campaigns/:id/documents')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add a supporting document to any campaign (admin override, max 10)',
    description:
      "Unlike the campaigner's own upload endpoint, this works on any campaign regardless of " +
      'owner or status — e.g. attaching evidence a campaigner emailed in directly.',
  })
  @ApiBody({ type: AddDocumentDto })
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
  addCampaignDocument(
    @Param('id') id: string,
    @Body() dto: AddDocumentDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.campaignsService.adminAddDocument(id, dto, user, clientInfo);
  }

  @Delete('campaigns/:id/documents/:documentId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Remove a supporting document from any campaign (admin override)',
    description: "E.g. removing a document that shouldn't be public, or replacing a bad upload.",
  })
  @ApiOkResponse({ schema: { example: { success: true, data: null } } })
  removeCampaignDocument(
    @Param('id') id: string,
    @Param('documentId') documentId: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.campaignsService.adminRemoveDocument(id, documentId, user, clientInfo);
  }

  @Post('campaigns/:id/donations/adjustment')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Insert a raised-amount adjustment on a campaign (positive or negative)',
    description:
      'Creates a MANUAL donation record that adjusts the total raised. Use a positive amountNaira to add (e.g. offline bank transfer received) or a negative value to subtract (e.g. refund or correction). All adjustments are logged with the reason.',
  })
  @ApiBody({ type: RaisedAdjustmentDto })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          donationId: 'cuid_example',
          campaignId: 'cuid_example',
          amountNaira: 50000,
          amountKobo: '5000000',
          reason: 'Offline bank transfer received on 2026-07-01',
        },
      },
    },
  })
  adjustRaisedAmount(
    @Param('id') id: string,
    @Body() dto: RaisedAdjustmentDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.adjustRaisedAmount(
      id,
      dto.amountNaira,
      dto.reason,
      user.sub,
      clientInfo,
    );
  }

  @Get('campaigns/:id/donations')
  @ApiOperation({ summary: 'List all successful donations for a campaign (admin view)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_example',
            donorName: 'Yusuf Abdullahi (Admin)',
            donorEmail: null,
            amountKobo: '16915360000',
            paymentGateway: 'MANUAL',
            gatewayReference: 'ADMIN_ADJ_1751234567890_abc123',
            message: 'Offline bank transfer received',
            visibility: 'PUBLIC_ALL',
            createdAt: '2026-07-02T10:00:00.000Z',
          },
        ],
      },
    },
  })
  getCampaignDonations(@Param('id') id: string) {
    return this.adminService.getCampaignDonations(id);
  }

  @Delete('donations/:donationId')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Delete a MANUAL adjustment donation record (SUPER_ADMIN only)',
    description:
      'Permanently deletes a MANUAL-gateway donation (ADMIN_ADJ or SEED_HISTORICAL). ' +
      'Real Paystack donations are rejected with 400. Use this to remove erroneous adjustments.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { deleted: true, donationId: 'cuid_example', gatewayReference: 'ADMIN_ADJ_...' },
      },
    },
  })
  deleteManualDonation(
    @Param('donationId') donationId: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.deleteManualDonation(donationId, user, clientInfo);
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
  @ApiOperation({
    summary: 'Resume a paused campaign, or reopen a completed one whose end date was extended',
  })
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

  @Delete('campaigns/:id')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Permanently delete a campaign (SUPER_ADMIN only)',
    description:
      'Hard-deletes the campaign row and its non-financial children (documents, milestones, updates, bank details, review logs). ' +
      'Rejected with 409 if the campaign has any donation, withdrawal, or recurring-plan history — use Archive instead to preserve financial records. ' +
      'A reason is required and is stored in the audit log and sent to the campaign owner.',
  })
  @ApiBody({ type: DeleteCampaignDto })
  @ApiOkResponse({
    schema: { example: { success: true, data: { deleted: true, campaignId: 'cuid_example' } } },
  })
  deleteCampaign(
    @Param('id') id: string,
    @Body() dto: DeleteCampaignDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.hardDeleteCampaign(id, dto.reason, user, clientInfo);
  }

  @Post('campaigns/bulk-delete')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Bulk permanently delete campaigns (SUPER_ADMIN only)',
    description:
      'Hard-deletes up to 100 campaigns in one call. Each ID is processed independently — a campaign ' +
      'with donation/withdrawal/recurring-plan history or a bad ID is reported per-item in the results ' +
      'array instead of failing the whole batch. Same reason is applied to every campaign in the batch.',
  })
  @ApiBody({ type: BulkDeleteCampaignsDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          total: 3,
          deletedCount: 2,
          failedCount: 1,
          results: [
            { campaignId: 'cuid_1', deleted: true },
            { campaignId: 'cuid_2', deleted: true },
            {
              campaignId: 'cuid_3',
              deleted: false,
              error:
                'Cannot hard-delete a campaign with donation, withdrawal, or recurring-plan history. Use archive instead to preserve financial records.',
            },
          ],
        },
      },
    },
  })
  bulkDeleteCampaigns(
    @Body() dto: BulkDeleteCampaignsDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.bulkHardDeleteCampaigns(dto.campaignIds, dto.reason, user, clientInfo);
  }

  @Post('campaigns/:id/donation-account/provision')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Backfill a persistent donation account (Dedicated Virtual Account) for a campaign',
    description:
      'For campaigns that went LIVE before this feature existed, or whose automatic provisioning ' +
      'failed at approval time. Rejected with 409 if the campaign already has one — use regenerate ' +
      'to rotate it instead. Rejected with 400 if the campaign has no Paystack subaccount yet ' +
      '(must be approved to LIVE first).',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          donationAccountNumber: '9012345678',
          donationAccountBank: 'Wema Bank',
        },
      },
    },
  })
  provisionDonationAccount(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.provisionDonationAccount(id, user, clientInfo);
  }

  @Post('campaigns/:id/donation-account/regenerate')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: "Rotate a campaign's donation account (SUPER_ADMIN only)",
    description:
      'Creates a brand-new Dedicated Virtual Account and deactivates the old one once the new one ' +
      'is confirmed live — e.g. if the account details were exposed and need to be reissued. The old ' +
      'account number stops accepting transfers. The campaign owner is notified of the change. ' +
      'A reason is required and is stored in the audit log.',
  })
  @ApiBody({ type: RegenerateDonationAccountDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          donationAccountNumber: '1234567890',
          donationAccountBank: 'Wema Bank',
        },
      },
    },
  })
  regenerateDonationAccount(
    @Param('id') id: string,
    @Body() dto: RegenerateDonationAccountDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.regenerateDonationAccount(id, dto.reason, user, clientInfo);
  }

  @Patch('campaigns/:id/payment-accounts/display-name')
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: "Set a campaign's donation account display name (SUPER_ADMIN only)",
    description:
      "Sets the short name used as the Paystack customer's first name the NEXT time this " +
      "campaign's donation account is (re)provisioned — controls the human-readable part of " +
      'the bank-displayed account name (Paystack renders it as "<businessName>/<this>"). ' +
      'Does NOT rename an already-issued Dedicated Virtual Account — call the reprovision ' +
      'endpoint afterward to actually apply it to a live account.',
  })
  @ApiBody({ type: SetDonationAccountDisplayNameDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_example', donationAccountDisplayName: 'Ahmed Future Fund' },
      },
    },
  })
  setDonationAccountDisplayName(
    @Param('id') id: string,
    @Body() dto: SetDonationAccountDisplayNameDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.setDonationAccountDisplayName(id, dto.displayName, user, clientInfo);
  }

  @Post('campaigns/:id/payment-accounts/reprovision')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: "Rotate a single campaign's Paystack subaccount + donation account (SUPER_ADMIN only)",
    description:
      'Creates a brand-new Paystack subaccount AND a new donation account (Dedicated Virtual Account) ' +
      'together, then deactivates the old DVA (best-effort — expected to fail harmlessly if it belongs ' +
      'to a retired Paystack account). Use this for one campaign at a time; use the bulk endpoint below ' +
      'to sweep every LIVE campaign after a Paystack key rotation. 400 if the campaign is not LIVE. ' +
      'The campaign owner is notified that their bank transfer details changed.',
  })
  @ApiBody({ type: ReprovisionPaymentAccountsDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          subaccountCode: 'ACCT_example',
          donationAccountNumber: '1234567890',
          donationAccountBank: 'Wema Bank',
        },
      },
    },
  })
  reprovisionPaymentAccounts(
    @Param('id') id: string,
    @Body() dto: ReprovisionPaymentAccountsDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.reprovisionPaymentAccounts(id, dto.reason, user, clientInfo);
  }

  @Post('campaigns/payment-accounts/bulk-reprovision')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Bulk re-create Paystack subaccounts + donation accounts (SUPER_ADMIN only)',
    description:
      'For use after rotating Paystack API keys / switching Paystack accounts, which orphans every ' +
      'previously provisioned subaccountCode and donation account. Re-creates BOTH under the current ' +
      'keys for the given campaign IDs, or for every LIVE campaign with a subaccount code if none are ' +
      'given. Each campaign is processed independently — a bad ID or missing bank details is reported ' +
      'per-item in the results array instead of failing the whole batch. Campaign owners are notified ' +
      'that their donation account number changed.',
  })
  @ApiBody({ type: BulkReprovisionPaymentAccountsDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          total: 3,
          reprovisionedCount: 2,
          failedCount: 1,
          results: [
            { campaignId: 'cuid_1', reprovisioned: true },
            { campaignId: 'cuid_2', reprovisioned: true },
            {
              campaignId: 'cuid_3',
              reprovisioned: false,
              error: 'Campaign must have verified bank details before going LIVE',
            },
          ],
        },
      },
    },
  })
  bulkReprovisionPaymentAccounts(
    @Body() dto: BulkReprovisionPaymentAccountsDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.bulkReprovisionPaymentAccounts(
      dto.campaignIds,
      dto.reason,
      user,
      clientInfo,
    );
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

  // ── Campaign update approval queue ────────────────────────────────────────

  @Patch('campaigns/updates/:updateId/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve a campaigner-submitted update (publishes it + notifies donors)',
  })
  @ApiOkResponse({
    schema: { example: { success: true, data: { id: 'cuid_1', status: 'PUBLISHED' } } },
  })
  approveUpdate(@Param('updateId') updateId: string, @CurrentUser() user: JwtPayload) {
    return this.adminService.approveUpdate(updateId, user.sub);
  }

  @Patch('campaigns/updates/:updateId/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a campaigner-submitted update with a reason' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { id: 'cuid_1', status: 'REJECTED' } } },
  })
  rejectUpdate(
    @Param('updateId') updateId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: RejectUpdateDto,
  ) {
    return this.adminService.rejectUpdate(updateId, user.sub, dto.reason);
  }

  // ── User directory (ADMIN + SUPER_ADMIN, read-only) ───────────────────────

  @Get('users')
  @ApiOperation({
    summary: 'List users with search, role, and campaigner filters',
    description:
      'Search matches email, first name, last name, or phone (case-insensitive, partial match). ' +
      'Soft-deleted accounts are excluded unless includeDeleted=true.',
  })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, enum: UserRole })
  @ApiQuery({ name: 'isCampaigner', required: false, type: Boolean })
  @ApiQuery({ name: 'includeDeleted', required: false, type: Boolean })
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
              email: 'donor@infaq.ng',
              role: 'DONOR',
              firstName: 'Yusuf',
              lastName: 'Abdullahi',
              isCampaigner: false,
              campaignerTier: 'UNVERIFIED',
              createdAt: '2026-05-20T12:00:00.000Z',
            },
          ],
          total: 1,
        },
      },
    },
  })
  listUsers(@Query() query: QueryUsersDto) {
    return this.adminService.listUsers(query);
  }

  @Get('users/:userId')
  @ApiOperation({ summary: 'Get a single user by ID (admin view)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          email: 'donor@infaq.ng',
          role: 'DONOR',
          firstName: 'Yusuf',
          lastName: 'Abdullahi',
          isCampaigner: false,
          campaignerTier: 'UNVERIFIED',
          createdAt: '2026-05-20T12:00:00.000Z',
        },
      },
    },
  })
  getUserById(@Param('userId') userId: string) {
    return this.adminService.getUserById(userId);
  }

  // ── SUPER_ADMIN: user management ──────────────────────────────────────────

  @Post('users/invite')
  @HttpCode(HttpStatus.CREATED)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Invite a new admin user by email (SUPER_ADMIN only)' })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_example',
          email: 'newadmin@infaq.ng',
          firstName: 'Fatima',
          lastName: 'Al-Zahraa',
          role: 'ADMIN',
          createdAt: '2026-06-26T10:00:00.000Z',
        },
      },
    },
  })
  inviteAdmin(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InviteAdminDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.inviteAdmin(dto, user, clientInfo);
  }

  // ── SUPER_ADMIN: session invalidation + MFA reset ─────────────────────────

  @Post('users/:userId/sessions/invalidate')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Force-invalidate all sessions for a user (SUPER_ADMIN only)' })
  @ApiOkResponse({
    schema: { example: { success: true, data: { message: 'Sessions invalidated' } } },
  })
  invalidateUserSessions(
    @Param('userId') userId: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService
      .invalidateUserSessions(userId, user, clientInfo)
      .then(() => ({ message: 'All sessions for user have been invalidated' }));
  }

  @Delete('users/:userId/mfa')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Reset MFA for a locked-out admin (SUPER_ADMIN only)' })
  @ApiOkResponse({ schema: { example: { success: true, data: { message: 'MFA reset' } } } })
  resetAdminMfa(
    @Param('userId') userId: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService
      .resetAdminMfa(userId, user, clientInfo)
      .then(() => ({ message: 'MFA has been reset. User must re-enrol.' }));
  }

  // ── SUPER_ADMIN: role change, deactivation, reactivation ──────────────────

  @Patch('users/:userId/role')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: "Change a user's role (SUPER_ADMIN only)" })
  @ApiOkResponse({ schema: { example: { success: true, data: { message: 'Role updated' } } } })
  updateUserRole(
    @Param('userId') userId: string,
    @Body() dto: UpdateUserRoleDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService
      .updateUserRole(userId, dto.role, user, clientInfo)
      .then(() => ({ message: 'Role updated. User must log in again.' }));
  }

  @Patch('users/:userId/campaigner')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Grant or revoke campaigner access for a user (SUPER_ADMIN only)',
    description:
      'Flips the isCampaigner flag. KYC tier is untouched — a newly granted campaigner ' +
      'still starts at UNVERIFIED and must pass KYC to withdraw. The user is force-logged-out ' +
      'so their next login lands on the campaigner dashboard.',
  })
  @ApiOkResponse({
    schema: { example: { success: true, data: { message: 'Campaigner status updated' } } },
  })
  updateCampaignerStatus(
    @Param('userId') userId: string,
    @Body() dto: UpdateCampaignerStatusDto,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService
      .updateCampaignerStatus(userId, dto.isCampaigner, user, clientInfo)
      .then(() => ({
        message: 'Campaigner status updated. User must log in again.',
      }));
  }

  @Post('users/:userId/deactivate')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Deactivate a user account (SUPER_ADMIN only)' })
  @ApiOkResponse({ schema: { example: { success: true, data: { message: 'User deactivated' } } } })
  deactivateUser(
    @Param('userId') userId: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService
      .deactivateUser(userId, user, clientInfo)
      .then(() => ({ message: 'User has been deactivated.' }));
  }

  @Post('users/:userId/reactivate')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Reactivate a deactivated user account (SUPER_ADMIN only)' })
  @ApiOkResponse({ schema: { example: { success: true, data: { message: 'User reactivated' } } } })
  reactivateUser(
    @Param('userId') userId: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService
      .reactivateUser(userId, user, clientInfo)
      .then(() => ({ message: 'User has been reactivated.' }));
  }

  // ── Paystack reconciliation ───────────────────────────────────────────────

  @Post('reconcile/donations')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Reconcile Paystack transactions against the Donation table (SUPER_ADMIN only)',
    description:
      'Fetches every successful Paystack transaction and syncs missing or PENDING donations. ' +
      'Pass ?dryRun=true to preview what would change without writing to the database.',
  })
  @ApiQuery({ name: 'dryRun', required: false, type: Boolean })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          dryRun: false,
          total: 210,
          alreadySynced: 185,
          pendingFixed: 10,
          newCreated: 13,
          skipped: 2,
          skippedReferences: ['ref_abc', 'ref_xyz'],
        },
      },
    },
  })
  reconcileDonations(
    @Query('dryRun') dryRun: string | undefined,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.reconcilePaystackDonations(dryRun === 'true', user, clientInfo);
  }

  @Post('reconcile/donations/historical-import')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiOperation({
    summary:
      'Import pre-backend Paystack donations with manual campaign mapping (SUPER_ADMIN only)',
    description:
      'For Paystack transactions that have no campaignId in metadata (paid before the backend existed), ' +
      'provide a manual reference → campaignId mapping. Each reference is verified against Paystack to get ' +
      'the real amount and donor email. SEED_HISTORICAL bulk records for the affected campaigns are removed ' +
      'and replaced with individual donation records. Pass ?dryRun=true to preview without writing.',
  })
  @ApiQuery({ name: 'dryRun', required: false, type: Boolean })
  @ApiBody({ type: HistoricalImportDto })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          dryRun: true,
          total: 103,
          willImport: 100,
          alreadyExists: 0,
          campaignNotFound: 2,
          paystackFetchFailed: 1,
          seedRecordsToRemove: [
            { reference: 'SEED_HISTORICAL_001', amountKobo: '50000000', campaignId: 'cmxyz...' },
          ],
          affectedCampaigns: ['cmxyz...'],
        },
      },
    },
  })
  importHistoricalDonations(
    @Body() dto: HistoricalImportDto,
    @Query('dryRun') dryRun: string | undefined,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.adminService.importHistoricalDonations(
      dto.mappings,
      dryRun === 'true',
      user,
      clientInfo,
    );
  }
}
