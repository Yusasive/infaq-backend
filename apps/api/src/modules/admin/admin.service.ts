import { Injectable, Logger } from '@nestjs/common';
import { CampaignStatus } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { CampaignVerificationService } from '../campaign-verification/campaign-verification.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly verificationService: CampaignVerificationService,
  ) {}

  // ── Dashboard Stats ────────────────────────────────────────────────────────

  async getDashboardStats() {
    const cacheKey = 'admin:dashboard:stats';
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    const [pendingReviewCount, liveCampaignCount, totalRaised, pendingWithdrawals] =
      await this.prisma.$transaction([
        this.prisma.campaign.count({ where: { status: 'PENDING_REVIEW', deletedAt: null } }),
        this.prisma.campaign.count({ where: { status: 'LIVE', deletedAt: null } }),
        this.prisma.donation.aggregate({
          where: { status: 'SUCCESSFUL' },
          _sum: { netAmountKobo: true },
        }),
        this.prisma.withdrawal.aggregate({
          where: { status: 'PENDING' },
          _sum: { amountKobo: true },
          _count: true,
        }),
      ]);

    const stats = {
      pendingReviewCount,
      liveCampaignCount,
      totalRaisedKobo: (totalRaised._sum.netAmountKobo ?? 0n).toString(),
      pendingWithdrawalsCount: pendingWithdrawals._count,
      pendingWithdrawalsAmountKobo: (pendingWithdrawals._sum.amountKobo ?? 0n).toString(),
    };

    await this.redis.setJson(cacheKey, stats, 60);
    return stats;
  }

  // ── Recent donations ───────────────────────────────────────────────────────

  async getRecentDonations() {
    return this.prisma.donation.findMany({
      where: { status: 'SUCCESSFUL' },
      orderBy: { createdAt: 'desc' },
      take: 20,
      include: {
        campaign: { select: { id: true, title: true, slug: true } },
      },
    });
  }

  // ── Admin campaign actions ─────────────────────────────────────────────────

  async pauseCampaign(campaignId: string, adminId: string, note?: string) {
    return this.verificationService.pause(campaignId, adminId, note);
  }

  async resumeCampaign(campaignId: string, adminId: string, note?: string) {
    return this.verificationService.resume(campaignId, adminId, note);
  }

  async archiveCampaign(campaignId: string, adminId: string, note?: string) {
    return this.verificationService.archive(campaignId, adminId, note);
  }

  async publishAdminCampaign(campaignId: string, adminId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, source: 'ADMIN', deletedAt: null },
    });
    if (!campaign) throw new Error('Admin-created campaign not found');
    return this.verificationService.approve(campaignId, adminId, 'Admin-direct publish');
  }

  // ── Donor CSV export ───────────────────────────────────────────────────────

  async exportDonorsCSV(campaignId: string): Promise<string> {
    const donations = await this.prisma.donation.findMany({
      where: { campaignId, status: 'SUCCESSFUL' },
      orderBy: { createdAt: 'desc' },
    });

    const headers = [
      'id',
      'donorName',
      'donorEmail',
      'amountKobo',
      'currency',
      'createdAt',
      'reference',
    ];
    const rows = donations.map((d) => [
      d.id,
      d.visibility === 'ANONYMOUS' ? 'Anonymous' : (d.donorName ?? ''),
      d.visibility === 'ANONYMOUS' ? '' : (d.donorEmail ?? ''),
      d.amountKobo.toString(),
      d.currency,
      d.createdAt.toISOString(),
      d.gatewayReference,
    ]);

    const csv = [headers.join(','), ...rows.map((r) => r.map((v) => `"${v}"`).join(','))].join(
      '\n',
    );
    return csv;
  }

  // ── Post campaign update ───────────────────────────────────────────────────

  async postCampaignUpdate(
    campaignId: string,
    adminId: string,
    data: { title: string; body: string; imageUrl?: string },
  ) {
    return this.prisma.campaignUpdate.create({
      data: {
        campaignId,
        title: data.title,
        body: data.body,
        imageUrl: data.imageUrl,
        postedById: adminId,
      },
    });
  }

  // ── Get single campaign by ID (admin view) ────────────────────────────────

  async getCampaignById(id: string) {
    return this.prisma.campaign.findFirstOrThrow({
      where: { id, deletedAt: null },
      include: {
        createdBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        _count: { select: { donations: { where: { status: 'SUCCESSFUL' } } } },
      },
    });
  }

  // ── List all campaigns (admin view) ───────────────────────────────────────

  async listAllCampaigns(page = 1, limit = 20, status?: CampaignStatus) {
    const { skip, take } = paginate(page, limit);
    const where = { ...(status && { status }), deletedAt: null };

    const [campaigns, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          createdBy: { select: { id: true, email: true, firstName: true } },
          _count: { select: { donations: { where: { status: 'SUCCESSFUL' } } } },
        },
      }),
      this.prisma.campaign.count({ where }),
    ]);

    return buildPaginatedResponse(campaigns, total, page, limit);
  }
}
