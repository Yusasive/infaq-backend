import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DonationStatus, CampaignStatus } from '@prisma/client';

import { DonationsService } from '../donations.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { InitiateDonationDto } from '../dto/initiate-donation.dto';

const CAMPAIGN_ID = 'cmp_1';
const DONATION_ID = 'don_1';
const REFERENCE = 'INF-abc123';

function liveCampaign(overrides: Record<string, any> = {}) {
  return {
    id: CAMPAIGN_ID,
    title: 'Test Campaign',
    status: CampaignStatus.LIVE,
    subaccountCode: null,
    goalAmountKobo: 1_000_000n,
    currency: 'NGN',
    createdById: 'owner_1',
    ...overrides,
  } as any;
}

function pendingDonation(overrides: Record<string, any> = {}) {
  return {
    id: DONATION_ID,
    campaignId: CAMPAIGN_ID,
    donorId: null,
    donorName: 'Test Donor',
    donorEmail: 'donor@example.com',
    amountKobo: 500_000n,
    feeCoveredKobo: 0n,
    netAmountKobo: 500_000n,
    currency: 'NGN',
    gatewayReference: REFERENCE,
    status: DonationStatus.PENDING,
    isRecurring: false,
    recurringPlanId: null,
    message: null,
    ...overrides,
  } as any;
}

function makeService() {
  const prisma = mockDeep<PrismaService>();
  const redis = mockDeep<RedisService>();
  const notifications = mockDeep<NotificationsService>();
  const paystack = mockDeep<PaystackService>();
  const config = mockDeep<ConfigService>();
  const auditLogs = mockDeep<AuditLogsService>();

  (config.get as any).mockImplementation((_key: string, def?: any) => def ?? 'http://app.test');
  (redis.getJson as any).mockResolvedValue(null);
  (redis.del as any).mockResolvedValue(undefined);
  (redis.delPattern as any).mockResolvedValue(undefined);

  const service = new DonationsService(
    prisma as any,
    redis,
    notifications,
    paystack,
    config,
    auditLogs,
  );

  return { service, prisma, redis, notifications, paystack, config, auditLogs };
}

describe('DonationsService.initiate', () => {
  let ctx: ReturnType<typeof makeService>;

  beforeEach(() => {
    ctx = makeService();
  });

  function baseDto(overrides: Partial<InitiateDonationDto> = {}): InitiateDonationDto {
    return {
      campaignId: CAMPAIGN_ID,
      amountKobo: 500_000,
      donorName: 'Test Donor',
      donorEmail: 'donor@example.com',
      ...overrides,
    } as InitiateDonationDto;
  }

  it('throws NotFoundException when the campaign does not exist', async () => {
    ctx.prisma.campaign.findFirst.mockResolvedValue(null);

    await expect(ctx.service.initiate(baseDto(), null, '127.0.0.1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('rejects donations to a campaign that is not LIVE', async () => {
    ctx.prisma.campaign.findFirst.mockResolvedValue(liveCampaign({ status: CampaignStatus.DRAFT }));

    await expect(ctx.service.initiate(baseDto(), null, '127.0.0.1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('rejects donations to a LIVE campaign whose end date has passed', async () => {
    ctx.prisma.campaign.findFirst.mockResolvedValue(
      liveCampaign({ endDate: new Date(Date.now() - 60_000) }),
    );

    await expect(ctx.service.initiate(baseDto(), null, '127.0.0.1')).rejects.toThrow(
      'Campaign is not currently accepting donations',
    );
  });

  it('requires an authenticated donor for recurring donations', async () => {
    ctx.prisma.campaign.findFirst.mockResolvedValue(liveCampaign());

    await expect(
      ctx.service.initiate(baseDto({ isRecurring: true }), null, '127.0.0.1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('requires donorEmail for guest (unauthenticated) donations', async () => {
    ctx.prisma.campaign.findFirst.mockResolvedValue(liveCampaign());
    ctx.prisma.donation.create.mockResolvedValue(pendingDonation());

    await expect(
      ctx.service.initiate(baseDto({ donorEmail: undefined }), null, '127.0.0.1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates a PENDING donation and initializes the Paystack transaction on the happy path', async () => {
    ctx.prisma.campaign.findFirst.mockResolvedValue(liveCampaign());
    ctx.prisma.donation.create.mockResolvedValue(pendingDonation());
    (ctx.paystack.initializeTransaction as any).mockResolvedValue({
      accessCode: 'ACC_1',
      authorizationUrl: 'https://paystack.com/pay/ACC_1',
      reference: REFERENCE,
    });

    const result = await ctx.service.initiate(baseDto(), null, '127.0.0.1');

    expect(ctx.prisma.donation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          campaignId: CAMPAIGN_ID,
          status: DonationStatus.PENDING,
          amountKobo: 500_000n,
        }),
      }),
    );
    expect(result.accessCode).toBe('ACC_1');
    expect(result.authorizationUrl).toBe('https://paystack.com/pay/ACC_1');
  });

  it('attaches the campaign subaccount for split settlement when one exists', async () => {
    ctx.prisma.campaign.findFirst.mockResolvedValue(liveCampaign({ subaccountCode: 'ACCT_sub' }));
    ctx.prisma.donation.create.mockResolvedValue(pendingDonation());
    (ctx.paystack.initializeTransaction as any).mockResolvedValue({
      accessCode: 'ACC_1',
      authorizationUrl: 'https://paystack.com/pay/ACC_1',
      reference: REFERENCE,
    });

    await ctx.service.initiate(baseDto(), null, '127.0.0.1');

    expect(ctx.paystack.initializeTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ subaccount: 'ACCT_sub', bearer: 'account' }),
    );
  });
});

describe('DonationsService.verify', () => {
  let ctx: ReturnType<typeof makeService>;

  beforeEach(() => {
    ctx = makeService();
    ctx.prisma.campaign.findUnique.mockResolvedValue(liveCampaign());
    ctx.prisma.user.findUnique.mockResolvedValue(null);
  });

  it('throws NotFoundException for an unknown reference', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(null);

    await expect(ctx.service.verify('nope')).rejects.toThrow(NotFoundException);
  });

  it('is idempotent: an already-SUCCESSFUL non-recurring donation short-circuits without re-verifying', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(
      pendingDonation({ status: DonationStatus.SUCCESSFUL }),
    );

    const result = await ctx.service.verify(REFERENCE);

    expect(result.verified).toBe(true);
    expect(ctx.paystack.verifyTransaction).not.toHaveBeenCalled();
    expect(ctx.prisma.donation.update).not.toHaveBeenCalled();
  });

  it('marks the donation FAILED and throws when Paystack reports a non-success status', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(pendingDonation());
    (ctx.paystack.verifyTransaction as any).mockResolvedValue({
      status: 'failed',
      reference: REFERENCE,
      amount: 500_000,
      currency: 'NGN',
      gatewayResponse: 'Declined',
      channel: 'card',
      metadata: {},
      customer: { email: 'donor@example.com' },
    });

    await expect(ctx.service.verify(REFERENCE)).rejects.toThrow(BadRequestException);

    expect(ctx.prisma.donation.update).toHaveBeenCalledWith({
      where: { id: DONATION_ID },
      data: { status: DonationStatus.FAILED },
    });
  });

  it('rejects when the amount Paystack charged does not match the stored donation amount (tamper guard)', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(pendingDonation({ amountKobo: 500_000n }));
    (ctx.paystack.verifyTransaction as any).mockResolvedValue({
      status: 'success',
      reference: REFERENCE,
      amount: 1, // attacker-tampered / mismatched amount
      currency: 'NGN',
      gatewayResponse: 'Successful',
      channel: 'card',
      metadata: {},
      customer: { email: 'donor@example.com' },
    });

    await expect(ctx.service.verify(REFERENCE)).rejects.toThrow(BadRequestException);

    // Must NOT be marked successful when the amount doesn't match
    expect(ctx.prisma.donation.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: DonationStatus.SUCCESSFUL } }),
    );
  });

  it('marks the donation SUCCESSFUL and sends a receipt when amount and status check out', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(pendingDonation());
    ctx.prisma.donation.update.mockResolvedValue(
      pendingDonation({ status: DonationStatus.SUCCESSFUL }),
    );
    (ctx.paystack.verifyTransaction as any).mockResolvedValue({
      status: 'success',
      reference: REFERENCE,
      amount: 500_000,
      currency: 'NGN',
      gatewayResponse: 'Successful',
      channel: 'card',
      metadata: {},
      customer: { email: 'donor@example.com' },
    });

    const result = await ctx.service.verify(REFERENCE);

    expect(result.verified).toBe(true);
    expect(ctx.prisma.donation.update).toHaveBeenCalledWith({
      where: { id: DONATION_ID },
      data: { status: DonationStatus.SUCCESSFUL },
    });
    expect(ctx.notifications.enqueueEmail).toHaveBeenCalled();
  });

  it('invalidates campaign/platform stats caches on successful verification', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(pendingDonation());
    ctx.prisma.donation.update.mockResolvedValue(
      pendingDonation({ status: DonationStatus.SUCCESSFUL }),
    );
    (ctx.paystack.verifyTransaction as any).mockResolvedValue({
      status: 'success',
      reference: REFERENCE,
      amount: 500_000,
      currency: 'NGN',
      gatewayResponse: 'Successful',
      channel: 'card',
      metadata: {},
      customer: { email: 'donor@example.com' },
    });

    ctx.prisma.campaign.findUnique.mockResolvedValue({ slug: 'help-kareemah' } as any);

    await ctx.service.verify(REFERENCE);

    // The public page is cached by SLUG — deleting by campaign id removed a key that never
    // existed, so the raised total stayed stale after every verified card donation.
    expect(ctx.redis.del).toHaveBeenCalledWith('campaign:stats:help-kareemah');
    expect(ctx.redis.del).not.toHaveBeenCalledWith(`campaign:stats:${CAMPAIGN_ID}`);
    expect(ctx.redis.del).toHaveBeenCalledWith('platform:stats');
  });
});

describe('DonationsService.getReceipt access control', () => {
  let ctx: ReturnType<typeof makeService>;

  beforeEach(() => {
    ctx = makeService();
  });

  it('rejects when neither a token nor donorId is provided', async () => {
    await expect(ctx.service.getReceipt(DONATION_ID, null, null)).rejects.toThrow();
  });

  it('rejects a mismatched receipt token', async () => {
    (ctx.redis.get as any).mockResolvedValue('some-other-donation-id');

    await expect(ctx.service.getReceipt(DONATION_ID, null, 'tok_123')).rejects.toThrow();
  });

  it('rejects when the authenticated donor does not own the donation', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(
      pendingDonation({ donorId: 'someone-else', status: DonationStatus.SUCCESSFUL }),
    );

    await expect(ctx.service.getReceipt(DONATION_ID, 'me', null)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects fetching a receipt for a non-SUCCESSFUL donation', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(
      pendingDonation({ donorId: 'me', status: DonationStatus.PENDING }),
    );

    await expect(ctx.service.getReceipt(DONATION_ID, 'me', null)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('returns the receipt for the owning donor', async () => {
    ctx.prisma.donation.findUnique.mockResolvedValue(
      pendingDonation({
        donorId: 'me',
        status: DonationStatus.SUCCESSFUL,
        campaign: { id: CAMPAIGN_ID, title: 'Test Campaign', slug: 'test-campaign' },
      }),
    );

    const receipt = await ctx.service.getReceipt(DONATION_ID, 'me', null);
    expect(receipt.donationId).toBe(DONATION_ID);
    expect(receipt.reference).toBe(REFERENCE);
  });
});

describe('DonationsService.manageRecurringPlan', () => {
  let ctx: ReturnType<typeof makeService>;

  beforeEach(() => {
    ctx = makeService();
  });

  it('throws NotFoundException when the plan does not belong to the requesting donor', async () => {
    ctx.prisma.recurringPlan.findFirst.mockResolvedValue(null);

    await expect(ctx.service.manageRecurringPlan('plan_1', 'donor_1', 'pause')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('persists a rotated gatewayPlanId when resume returns a new subscription code', async () => {
    ctx.prisma.recurringPlan.findFirst.mockResolvedValue({
      id: 'plan_1',
      donorId: 'donor_1',
      campaignId: CAMPAIGN_ID,
      gatewayPlanId: 'SUB_OLD',
    } as any);
    ctx.prisma.campaign.findFirst.mockResolvedValue(liveCampaign());
    (ctx.paystack.resumeSubscription as any).mockResolvedValue('SUB_NEW');

    await ctx.service.manageRecurringPlan('plan_1', 'donor_1', 'resume');

    expect(ctx.prisma.recurringPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan_1' },
      data: { status: 'ACTIVE', pausedByCampaign: false, gatewayPlanId: 'SUB_NEW' },
    });
  });

  it('refuses to resume a plan whose campaign is not accepting donations', async () => {
    ctx.prisma.recurringPlan.findFirst.mockResolvedValue({
      id: 'plan_1',
      donorId: 'donor_1',
      campaignId: CAMPAIGN_ID,
      status: 'PAUSED',
      pausedByCampaign: true,
      gatewayPlanId: 'SUB_1',
    } as any);
    ctx.prisma.campaign.findFirst.mockResolvedValue(
      liveCampaign({ status: CampaignStatus.COMPLETED }),
    );

    await expect(ctx.service.manageRecurringPlan('plan_1', 'donor_1', 'resume')).rejects.toThrow(
      BadRequestException,
    );
    expect(ctx.paystack.resumeSubscription).not.toHaveBeenCalled();
  });

  it('does not re-disable a campaign-paused plan on Paystack when the donor pauses it', async () => {
    ctx.prisma.recurringPlan.findFirst.mockResolvedValue({
      id: 'plan_1',
      donorId: 'donor_1',
      status: 'PAUSED',
      pausedByCampaign: true,
      gatewayPlanId: 'SUB_1',
    } as any);

    await ctx.service.manageRecurringPlan('plan_1', 'donor_1', 'pause');

    expect(ctx.paystack.pauseSubscription).not.toHaveBeenCalled();
    expect(ctx.prisma.recurringPlan.update).toHaveBeenCalledWith({
      where: { id: 'plan_1' },
      data: { status: 'PAUSED', pausedByCampaign: false },
    });
  });
});
