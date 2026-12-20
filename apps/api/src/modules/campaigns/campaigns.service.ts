import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Campaign, CampaignStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { generateSlug } from '../../common/utils/slug.util';
import { sanitizeHtml } from '../../common/utils/sanitize.util';
import { encrypt } from '../../common/utils/crypto.util';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { EmailJobType, JwtPayload, UserRole } from '@infaq/types';
import { KYC_GOAL_CAP_KOBO } from '../../common/constants/kyc.constants';
import { formatKoboToNaira } from '../../common/utils/money.util';
import { isCampaignAcceptingDonations } from '../../common/utils/campaign.util';
import { createHash } from 'crypto';
import { PaystackService } from '../payments/paystack.service';
import { CreateCampaignDto } from './dto/create-campaign.dto';
import {
  UpdateCampaignDto,
  AddBankDetailDto,
  AddDocumentDto,
  MilestoneDto,
} from './dto/update-campaign.dto';
import { QueryCampaignsDto, CampaignSortBy } from './dto/query-campaigns.dto';
import { PostCampaignUpdateDto } from '../admin/dto/admin-campaign.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { AuditCategory } from '@prisma/client';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { CampaignVerificationService } from '../campaign-verification/campaign-verification.service';

// Statuses a campaign is publicly visible in. Drafts, campaigns in review, rejected and
// archived campaigns are only visible to their owner (/me/campaigns) and admins.
const PUBLIC_STATUSES: CampaignStatus[] = [
  CampaignStatus.LIVE,
  CampaignStatus.PAUSED,
  CampaignStatus.COMPLETED,
];

// Statuses a campaigner may still change content that admins review (bank details, documents).
// Once submitted, changes go through an admin so what goes live is what was reviewed.
const CAMPAIGNER_EDITABLE_STATUSES: CampaignStatus[] = [
  CampaignStatus.DRAFT,
  CampaignStatus.REJECTED,
];

// Explicit allow-list for public responses. Selecting the whole row leaked internal and
// private fields (Paystack subaccount/customer codes, reviewer IDs, rejection reasons) and,
// via relations, private supporting documents and the organisation contact's phone number.
// The donation account number/bank/name are public by design — donors transfer to them.
const PUBLIC_CAMPAIGN_SELECT = {
  id: true,
  slug: true,
  title: true,
  tagline: true,
  story: true,
  shaykhNote: true,
  status: true,
  causeType: true,
  givingType: true,
  isZakatEligible: true,
  zakatJustification: true,
  goalAmountKobo: true,
  currency: true,
  recipientType: true,
  location: true,
  urgencyLevel: true,
  endDate: true,
  coverImages: true,
  isFeatured: true,
  shareCount: true,
  isRamadan: true,
  tags: true,
  targetReachedAt: true,
  verifiedAt: true,
  donationAccountNumber: true,
  donationAccountBank: true,
  donationAccountName: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } },
  organizationDetail: { select: { organizationName: true, organizationType: true } },
  _count: { select: { donations: { where: { status: 'SUCCESSFUL' as const } } } },
} satisfies Prisma.CampaignSelect;

@Injectable()
export class CampaignsService {
  private readonly logger = new Logger(CampaignsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly paystack: PaystackService,
    private readonly auditLogs: AuditLogsService,
    private readonly verification: CampaignVerificationService,
  ) {}

  // ── Public: List live campaigns ───────────────────────────────────────────

  async findAll(query: QueryCampaignsDto) {
    const {
      page = 1,
      limit = 12,
      q,
      search,
      status,
      causeType,
      givingType,
      recipientType,
      isFeatured,
      isZakatEligible,
      isRamadan,
      tag,
      sort = CampaignSortBy.RECENT,
    } = query;

    const searchTerm = (q || search || '').trim() || undefined;

    // Cache by filter hash
    const filterHash = createHash('md5').update(JSON.stringify(query)).digest('hex');
    const cacheKey = `campaign:list:${filterHash}`;
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    const effectiveStatuses = status ? [status] : PUBLIC_STATUSES;
    const where: Prisma.CampaignWhereInput = {
      status: status ? status : { in: PUBLIC_STATUSES },
      deletedAt: null,
      ...(causeType && { causeType }),
      ...(givingType && { givingType }),
      ...(recipientType && { recipientType }),
      ...(isFeatured !== undefined && { isFeatured }),
      ...(isZakatEligible !== undefined && { isZakatEligible }),
      ...(isRamadan !== undefined && { isRamadan }),
      ...(tag && { tags: { has: tag } }),
    };

    const { skip, take } = paginate(page, limit);

    const needsSqlQuery =
      Boolean(searchTerm) ||
      sort === CampaignSortBy.MOST_FUNDED ||
      sort === CampaignSortBy.TRENDING ||
      sort === CampaignSortBy.ENDING_SOON ||
      sort === CampaignSortBy.PERCENT_FUNDED;

    const [campaigns, total] = needsSqlQuery
      ? await this.findCampaignPageSql(
          {
            statuses: effectiveStatuses,
            searchTerm,
            causeType,
            givingType,
            recipientType,
            isFeatured,
            isZakatEligible,
            isRamadan,
            tag,
          },
          sort,
          skip,
          take,
        )
      : await this.prisma.$transaction([
          this.prisma.campaign.findMany({
            where,
            orderBy: this.buildOrderBy(sort),
            skip,
            take,
            select: PUBLIC_CAMPAIGN_SELECT,
          }),
          this.prisma.campaign.count({ where }),
        ]);

    const campaignIds = campaigns.map((c) => c.id);
    const raisedTotals = await this.prisma.donation.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaignIds }, status: 'SUCCESSFUL' },
      _sum: { amountKobo: true },
    });

    const raisedMap = Object.fromEntries(
      raisedTotals.map((r) => [r.campaignId, (r._sum.amountKobo ?? 0n).toString()]),
    );

    const enriched = campaigns.map((c) => ({
      ...c,
      amountRaisedKobo: raisedMap[c.id] ?? '0',
      organizerName: this.organizerName(c),
    }));

    const result = buildPaginatedResponse(enriched, total, page, limit);
    await this.redis.setJson(cacheKey, result, 30);
    return result;
  }

  // ── Public: Campaign by slug ──────────────────────────────────────────────

  async findBySlug(slug: string) {
    const cacheKey = `campaign:stats:${slug}`;
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    const campaign = await this.prisma.campaign.findFirst({
      where: {
        OR: [{ slug }, { previousSlug: slug }],
        status: { in: PUBLIC_STATUSES },
        deletedAt: null,
      },
      select: {
        ...PUBLIC_CAMPAIGN_SELECT,
        milestones: {
          select: { id: true, label: true, targetKobo: true, reachedAt: true },
          orderBy: { targetKobo: 'asc' },
        },
        // Only approved updates — pending/rejected ones were previously served here too.
        updates: {
          where: { status: 'PUBLISHED' },
          select: { id: true, title: true, body: true, imageUrl: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
        // Supporting documents are uploaded to a private folder (medical records, IDs, bills)
        // and reviewed by admins — publicly, only show that they exist, never their URLs.
        documents: { select: { id: true, label: true, fileType: true } },
      },
    });

    if (!campaign) throw new NotFoundException('Campaign not found');

    const totalRaised = await this.prisma.donation.aggregate({
      where: { campaignId: campaign.id, status: 'SUCCESSFUL' },
      _sum: { amountKobo: true },
    });

    const daysLeft = campaign.endDate
      ? Math.max(0, Math.ceil((campaign.endDate.getTime() - Date.now()) / 86400000))
      : null;

    const result = {
      ...campaign,
      organizerName: this.organizerName(campaign),
      stats: {
        totalRaisedKobo: (totalRaised._sum.amountKobo ?? 0n).toString(),
        donorCount: campaign._count.donations,
        daysLeft,
        isAcceptingDonations: isCampaignAcceptingDonations(campaign),
        // Persisted in Postgres (INF-201) so share counts survive Redis restarts.
        shareCount: campaign.shareCount,
        percentFunded:
          campaign.goalAmountKobo > 0n
            ? Number(((totalRaised._sum.amountKobo ?? 0n) * 100n) / campaign.goalAmountKobo)
            : 0,
      },
    };

    await this.redis.setJson(cacheKey, result, 30);
    return result;
  }

  // ── Campaigner tier: goal-amount cap ──────────────────────────────────────
  // campaignerTier is a second, orthogonal authorization axis alongside
  // UserRole — it caps the goal amount a campaigner can set until they clear
  // KYC (see docs/rbac.md). Shared by create() and update() so the rule lives
  // in exactly one place.

  private async assertGoalWithinTierCap(userId: string, goalAmountKobo: number): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { campaignerTier: true },
    });
    const cap = KYC_GOAL_CAP_KOBO[user!.campaignerTier];
    if (cap !== null && BigInt(goalAmountKobo) > cap) {
      throw new ForbiddenException(
        `Your account tier (${user!.campaignerTier}) limits campaign goals to ₦${formatKoboToNaira(cap)}. Submit KYC verification to raise your limit.`,
      );
    }
  }

  // ── Campaigner: Create draft ───────────────────────────────────────────────

  async create(
    userId: string,
    dto: CreateCampaignDto,
    clientInfo?: ClientInfo,
    source: 'USER' | 'ADMIN' = 'USER',
  ) {
    const story = sanitizeHtml(dto.story);

    if (dto.isZakatEligible && !dto.zakatJustification) {
      throw new BadRequestException('zakatJustification is required when isZakatEligible is true');
    }

    // Enforce KYC tier goal cap — admins creating campaigns via the admin-override
    // endpoint aren't campaigners and don't hold a campaignerTier from KYC, so the
    // cap only applies to self-service campaigner submissions.
    if (source === 'USER') {
      await this.assertGoalWithinTierCap(userId, dto.goalAmountKobo);
    }
    assertEndDateInFuture(dto.endDate);

    const data = {
      title: dto.title,
      tagline: dto.tagline,
      story,
      shaykhNote: dto.shaykhNote,
      causeType: dto.causeType,
      givingType: dto.givingType,
      isZakatEligible: dto.isZakatEligible ?? false,
      zakatJustification: dto.zakatJustification,
      goalAmountKobo: BigInt(dto.goalAmountKobo),
      currency: dto.currency ?? 'NGN',
      recipientType: dto.recipientType,
      location: dto.location,
      urgencyLevel: dto.urgencyLevel ?? 'NORMAL',
      endDate: dto.endDate ? new Date(dto.endDate) : undefined,
      coverImages: dto.coverImages,
      isRamadan: dto.isRamadan ?? false,
      tags: normalizeTags(dto.tags),
      donationAccountDisplayName: dto.donationAccountDisplayName,
      createdById: userId,
      source,
    };

    const campaign = await this.createWithUniqueSlug(data);

    let organizationDetail: Prisma.CampaignOrganizationDetailGetPayload<object> | null = null;
    if (dto.recipientType === 'ORGANISATION' && dto.organization) {
      organizationDetail = await this.prisma.campaignOrganizationDetail.create({
        data: {
          campaignId: campaign.id,
          organizationName: dto.organization.organizationName,
          organizationType: dto.organization.organizationType,
          registrationNumber: dto.organization.registrationNumber,
          registrationDocumentUrl: dto.organization.registrationDocumentUrl,
          contactPersonName: dto.organization.contactPersonName,
          contactPersonPhone: dto.organization.contactPersonPhone,
        },
      });
    }

    // Mark user as campaigner if first campaign
    await this.prisma.user.update({
      where: { id: userId },
      data: { isCampaigner: true },
    });

    // Save the campaigner's phone to their profile, but don't overwrite one they already have
    if (dto.phone) {
      await this.prisma.user.updateMany({
        where: { id: userId, phone: null },
        data: { phone: dto.phone },
      });
    }

    // IP/UA trail for abuse investigation — a burst of campaigns from the same IP is
    // visible via GET /admin/audit-logs?category=CAMPAIGN&action=CAMPAIGN_CREATED.
    await this.auditLogs.log({
      actorId: userId,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_CREATED,
      targetType: 'Campaign',
      targetId: campaign.id,
      description: `Created campaign "${campaign.title}" (${campaign.slug})`,
      metadata: { title: campaign.title, slug: campaign.slug },
      ...clientInfo,
    });

    return { ...campaign, organizationDetail };
  }

  private async createWithUniqueSlug(
    data: Omit<Prisma.CampaignUncheckedCreateInput, 'slug'>,
    attempts = 5,
  ): Promise<Campaign> {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.prisma.campaign.create({ data: { ...data, slug: generateSlug() } });
      } catch (err) {
        const isSlugCollision =
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002' &&
          (err.meta?.target as string[] | undefined)?.includes('slug');
        if (!isSlugCollision || attempt === attempts) throw err;
      }
    }
    throw new Error('Failed to generate a unique campaign slug');
  }

  // ── Campaigner: Update draft/rejected campaign ────────────────────────────

  async update(campaignId: string, userId: string, dto: UpdateCampaignDto) {
    const campaign = await this.findOwned(campaignId, userId);

    if (campaign.status !== CampaignStatus.DRAFT && campaign.status !== CampaignStatus.REJECTED) {
      throw new ForbiddenException('Campaign can only be edited in DRAFT or REJECTED status');
    }
    assertEndDateInFuture(dto.endDate);

    const data = this.buildUpdateData(dto);
    if (dto.goalAmountKobo !== undefined) {
      await this.assertGoalWithinTierCap(userId, dto.goalAmountKobo);
      data.goalAmountKobo = BigInt(dto.goalAmountKobo);
    }

    const updated = await this.prisma.campaign.update({ where: { id: campaignId }, data });

    if (dto.milestones !== undefined) {
      await this.upsertMilestones(campaignId, dto.milestones);
    }

    let organizationDetail: Prisma.CampaignOrganizationDetailGetPayload<object> | null = null;
    const effectiveRecipientType = dto.recipientType ?? campaign.recipientType;
    if (effectiveRecipientType === 'ORGANISATION' && dto.organization) {
      organizationDetail = await this.upsertOrganizationDetail(campaignId, dto.organization);
    } else {
      organizationDetail = await this.prisma.campaignOrganizationDetail.findUnique({
        where: { campaignId },
      });
    }

    return { ...updated, organizationDetail };
  }

  private async upsertOrganizationDetail(
    campaignId: string,
    org: NonNullable<UpdateCampaignDto['organization']>,
  ) {
    return this.prisma.campaignOrganizationDetail.upsert({
      where: { campaignId },
      create: {
        campaignId,
        organizationName: org.organizationName,
        organizationType: org.organizationType,
        registrationNumber: org.registrationNumber,
        registrationDocumentUrl: org.registrationDocumentUrl,
        contactPersonName: org.contactPersonName,
        contactPersonPhone: org.contactPersonPhone,
      },
      update: {
        organizationName: org.organizationName,
        organizationType: org.organizationType,
        registrationNumber: org.registrationNumber,
        registrationDocumentUrl: org.registrationDocumentUrl,
        contactPersonName: org.contactPersonName,
        contactPersonPhone: org.contactPersonPhone,
      },
    });
  }

  // ── Admin: Override any campaign field, regardless of owner or status ─────
  // Unlike update() above, this is not scoped to the requesting admin's own campaigns and
  // isn't restricted to DRAFT/REJECTED — an admin can correct a LIVE campaign's details
  // without the campaigner having to resubmit for review. Also bypasses the KYC tier goal
  // cap, since that cap exists to constrain campaigners, not admin corrections.
  async adminUpdate(
    campaignId: string,
    dto: UpdateCampaignDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const campaign = await this.findById(campaignId);
    assertEndDateInFuture(dto.endDate);

    const data = this.buildUpdateData(dto);
    if (dto.goalAmountKobo !== undefined) {
      data.goalAmountKobo = BigInt(dto.goalAmountKobo);
    }
    if (dto.isFeatured !== undefined) {
      data.isFeatured = dto.isFeatured;
    }

    let updated = await this.prisma.campaign.update({ where: { id: campaignId }, data });

    // Extending (or removing) the deadline of a campaign the daily job already completed is
    // only useful if it starts accepting donations again — reopen it rather than leaving the
    // admin with a future end date on a campaign that still rejects every donation.
    if (dto.endDate !== undefined && campaign.status === CampaignStatus.COMPLETED) {
      updated = await this.verification.resume(
        campaignId,
        actor.sub,
        'Reopened — end date extended by admin',
      );
    }

    if (dto.milestones !== undefined) {
      await this.upsertMilestones(campaignId, dto.milestones);
    }

    let organizationDetail: Prisma.CampaignOrganizationDetailGetPayload<object> | null = null;
    const effectiveRecipientType = dto.recipientType ?? campaign.recipientType;
    if (effectiveRecipientType === 'ORGANISATION' && dto.organization) {
      organizationDetail = await this.upsertOrganizationDetail(campaignId, dto.organization);
    } else {
      organizationDetail = await this.prisma.campaignOrganizationDetail.findUnique({
        where: { campaignId },
      });
    }

    await this.redis.del(`campaign:stats:${campaign.slug}`);
    await this.redis.delPattern('campaign:list:*');
    await this.redis.del('ramadan:stats');

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_ADMIN_UPDATED,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Admin override update for campaign "${campaign.title}"`,
      metadata: { fields: Object.keys(data) },
      ...clientInfo,
    });

    return { ...updated, organizationDetail };
  }

  private buildUpdateData(dto: UpdateCampaignDto): Prisma.CampaignUpdateInput {
    const data: Prisma.CampaignUpdateInput = {};

    if (dto.title !== undefined) data.title = dto.title;
    if (dto.tagline !== undefined) data.tagline = dto.tagline;
    if (dto.story !== undefined) data.story = sanitizeHtml(dto.story);
    if (dto.shaykhNote !== undefined) data.shaykhNote = dto.shaykhNote;
    if (dto.causeType !== undefined) data.causeType = dto.causeType;
    if (dto.givingType !== undefined) data.givingType = dto.givingType;
    if (dto.isZakatEligible !== undefined) data.isZakatEligible = dto.isZakatEligible;
    if (dto.zakatJustification !== undefined) data.zakatJustification = dto.zakatJustification;
    if (dto.currency !== undefined) data.currency = dto.currency;
    if (dto.recipientType !== undefined) data.recipientType = dto.recipientType;
    if (dto.location !== undefined) data.location = dto.location;
    if (dto.urgencyLevel !== undefined) data.urgencyLevel = dto.urgencyLevel;
    // null clears the deadline — new Date(null) would otherwise store 1970-01-01, which the
    // daily completion job then treats as expired.
    if (dto.endDate !== undefined)
      data.endDate = dto.endDate === null ? null : new Date(dto.endDate);
    if (dto.coverImages !== undefined) data.coverImages = dto.coverImages;
    if (dto.isRamadan !== undefined) data.isRamadan = dto.isRamadan;
    if (dto.tags !== undefined) data.tags = normalizeTags(dto.tags);
    // Only takes effect on the next donation-account provision (normally at approval).
    if (dto.donationAccountDisplayName !== undefined)
      data.donationAccountDisplayName = dto.donationAccountDisplayName;

    return data;
  }

  // Replaces the campaign's milestone list. Every supplied id must already belong to THIS
  // campaign — updating by id alone let a campaigner overwrite another campaign's milestones
  // by sending its ids. Validated up front, then applied atomically.
  private async upsertMilestones(campaignId: string, milestones: MilestoneDto[]): Promise<void> {
    const keepIds = milestones.filter((m) => m.id).map((m) => m.id as string);

    const owned = await this.prisma.campaignMilestone.findMany({
      where: { campaignId, id: { in: keepIds } },
      select: { id: true },
    });
    const ownedIds = new Set(owned.map((m) => m.id));
    const foreign = keepIds.filter((id) => !ownedIds.has(id));
    if (foreign.length > 0) {
      throw new BadRequestException(
        `Milestone(s) not found on this campaign: ${foreign.join(', ')}`,
      );
    }

    await this.prisma.$transaction([
      this.prisma.campaignMilestone.deleteMany({
        where: { campaignId, id: { notIn: keepIds } },
      }),
      ...milestones.map((m) =>
        m.id
          ? this.prisma.campaignMilestone.update({
              where: { id: m.id, campaignId },
              data: { label: m.label, targetKobo: BigInt(m.targetKobo) },
            })
          : this.prisma.campaignMilestone.create({
              data: { campaignId, label: m.label, targetKobo: BigInt(m.targetKobo) },
            }),
      ),
    ]);
  }

  // ── Campaigner: Add bank details ──────────────────────────────────────────

  async upsertBankDetails(
    campaignId: string,
    userId: string,
    dto: AddBankDetailDto,
    clientInfo?: ClientInfo,
  ) {
    const campaign = await this.findOwned(campaignId, userId);
    // The payout account is part of what admins review. Letting the owner swap it after
    // submission meant a live campaign's withdrawals could be redirected to an unreviewed
    // account — post-approval changes go through an admin (adminUpsertBankDetails).
    this.assertCampaignerCanEditReviewedContent(campaign, 'Bank details');

    const { accountName } = await this.paystack.resolveAccountNumber(
      dto.accountNumber,
      dto.bankCode,
    );

    const encryptedAccountNumber = encrypt(
      dto.accountNumber,
      this.config.getOrThrow('ENCRYPTION_KEY'),
    );

    const bankDetail = await this.prisma.campaignBankDetail.upsert({
      where: { campaignId },
      create: {
        campaignId,
        accountNumber: encryptedAccountNumber,
        bankCode: dto.bankCode,
        bankName: dto.bankName,
        accountName,
      },
      update: {
        accountNumber: encryptedAccountNumber,
        bankCode: dto.bankCode,
        bankName: dto.bankName,
        accountName,
      },
    });

    await this.auditLogs.log({
      actorId: userId,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_BANK_DETAILS_SET,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Campaigner set bank details for campaign "${campaign.title}"`,
      metadata: { bankName: dto.bankName, accountLast4: dto.accountNumber.slice(-4) },
      ...clientInfo,
    });

    return bankDetail;
  }

  private assertCampaignerCanEditReviewedContent(campaign: Campaign, what: string): void {
    if (!CAMPAIGNER_EDITABLE_STATUSES.includes(campaign.status)) {
      throw new ForbiddenException(
        `${what} can only be changed while the campaign is a draft or rejected — contact an administrator to change them now`,
      );
    }
  }

  // ── Campaigner: Add document ──────────────────────────────────────────────

  async addDocument(campaignId: string, userId: string, dto: AddDocumentDto) {
    const campaign = await this.findOwned(campaignId, userId);
    // Documents are evidence the reviewer approves against — adding them mid-review or after
    // approval would put unreviewed material on the campaign.
    this.assertCampaignerCanEditReviewedContent(campaign, 'Documents');

    const count = await this.prisma.campaignDocument.count({ where: { campaignId } });
    if (count >= 10) throw new BadRequestException('Maximum 10 documents per campaign');

    return this.prisma.campaignDocument.create({
      data: {
        campaignId,
        url: dto.url,
        publicId: dto.publicId,
        fileType: dto.fileType,
        label: dto.label,
      },
    });
  }

  // ── Admin: Manage supporting documents on any campaign ────────────────────
  // Unlike addDocument() above, not scoped to the requesting admin's own campaigns and works
  // regardless of status — e.g. attaching evidence a campaigner emailed in directly, or
  // removing a document that shouldn't be public.

  async adminUpsertBankDetails(
    campaignId: string,
    dto: AddBankDetailDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const campaign = await this.findById(campaignId);

    const { accountName } = await this.paystack.resolveAccountNumber(
      dto.accountNumber,
      dto.bankCode,
    );

    // A live campaign's donations settle through its Paystack subaccount, which carries its
    // own copy of the payout account. Update Paystack first: if that fails nothing changes,
    // instead of the DB pointing at one account while Paystack keeps paying the old one.
    if (campaign.subaccountCode) {
      await this.paystack.updateSubaccount(campaign.subaccountCode, {
        bankCode: dto.bankCode,
        accountNumber: dto.accountNumber,
      });
    }

    const encryptedAccountNumber = encrypt(
      dto.accountNumber,
      this.config.getOrThrow('ENCRYPTION_KEY'),
    );

    const bankDetail = await this.prisma.campaignBankDetail.upsert({
      where: { campaignId },
      create: {
        campaignId,
        accountNumber: encryptedAccountNumber,
        bankCode: dto.bankCode,
        bankName: dto.bankName,
        accountName,
      },
      update: {
        accountNumber: encryptedAccountNumber,
        bankCode: dto.bankCode,
        bankName: dto.bankName,
        accountName,
      },
    });

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_BANK_DETAILS_SET,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Set bank details for campaign "${campaign.title}"`,
      metadata: {
        bankName: dto.bankName,
        accountLast4: dto.accountNumber.slice(-4),
        subaccountUpdated: Boolean(campaign.subaccountCode),
      },
      ...clientInfo,
    });

    return bankDetail;
  }

  async adminAddDocument(
    campaignId: string,
    dto: AddDocumentDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const campaign = await this.findById(campaignId);

    const count = await this.prisma.campaignDocument.count({ where: { campaignId } });
    if (count >= 10) throw new BadRequestException('Maximum 10 documents per campaign');

    const document = await this.prisma.campaignDocument.create({
      data: {
        campaignId,
        url: dto.url,
        publicId: dto.publicId,
        fileType: dto.fileType,
        label: dto.label,
      },
    });

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_DOCUMENT_ADDED,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Added document "${dto.label ?? dto.fileType}" to campaign "${campaign.title}"`,
      metadata: { documentId: document.id, fileType: dto.fileType, label: dto.label },
      ...clientInfo,
    });

    return document;
  }

  async adminRemoveDocument(
    campaignId: string,
    documentId: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ): Promise<void> {
    const campaign = await this.findById(campaignId);

    const document = await this.prisma.campaignDocument.findFirst({
      where: { id: documentId, campaignId },
    });
    if (!document) throw new NotFoundException('Document not found on this campaign');

    await this.prisma.campaignDocument.delete({ where: { id: documentId } });

    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.CAMPAIGN,
      action: AUDIT_ACTIONS.CAMPAIGN_DOCUMENT_REMOVED,
      targetType: 'Campaign',
      targetId: campaignId,
      description: `Removed document "${document.label ?? document.fileType}" from campaign "${campaign.title}"`,
      metadata: { documentId, fileType: document.fileType, label: document.label },
      ...clientInfo,
    });
  }

  // ── Campaigner: Submit for review ─────────────────────────────────────────

  async submit(campaignId: string, userId: string): Promise<Campaign> {
    const campaign = await this.findOwned(campaignId, userId);

    // Idempotent — already submitted
    if (campaign.status === CampaignStatus.PENDING_REVIEW) return campaign;

    if (campaign.status !== CampaignStatus.DRAFT && campaign.status !== CampaignStatus.REJECTED) {
      throw new BadRequestException(`Cannot submit a campaign in ${campaign.status} status`);
    }

    // Validate all required fields
    await this.validateForSubmission(campaign.id);

    const maxResubmissions = this.config.get<number>('MAX_CAMPAIGN_RESUBMISSIONS', 3);
    if (
      campaign.resubmissionCount >= maxResubmissions &&
      campaign.status === CampaignStatus.REJECTED
    ) {
      throw new BadRequestException(`Maximum resubmissions (${maxResubmissions}) reached`);
    }

    const isResubmission = campaign.status === CampaignStatus.REJECTED;

    const updated = await this.prisma.campaign.update({
      where: { id: campaignId },
      data: {
        status: CampaignStatus.PENDING_REVIEW,
        submittedById: userId,
        submittedAt: new Date(),
        ...(isResubmission && { resubmissionCount: { increment: 1 } }),
      },
    });

    // Notify admins
    const admins = await this.prisma.user.findMany({
      where: { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] }, deletedAt: null },
    });

    const user = await this.prisma.user.findUnique({ where: { id: userId } });

    const emailType = isResubmission
      ? EmailJobType.CAMPAIGN_RESUBMITTED
      : EmailJobType.CAMPAIGN_SUBMITTED;

    await this.notifications.enqueueEmailBatch(
      admins.map((admin) => ({
        type: emailType,
        to: admin.email,
        payload: {
          campaignTitle: campaign.title,
          submitterEmail: user?.email ?? '',
          reviewUrl: `${this.config.get('APP_URL')}/admin/campaigns/${campaign.id}`,
        },
      })),
    );

    return updated;
  }

  // ── Campaigner: My campaigns ──────────────────────────────────────────────

  async findMyCampaigns(userId: string, page = 1, limit = 12) {
    const { skip, take } = paginate(page, limit);
    const where = { createdById: userId, deletedAt: null };

    const [campaigns, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: { organizationDetail: true },
      }),
      this.prisma.campaign.count({ where }),
    ]);

    const campaignIds = campaigns.map((c) => c.id);
    const raisedTotals = await this.prisma.donation.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaignIds }, status: 'SUCCESSFUL' },
      _sum: { amountKobo: true },
    });

    const raisedMap = Object.fromEntries(
      raisedTotals.map((r) => [r.campaignId, (r._sum.amountKobo ?? 0n).toString()]),
    );

    const enriched = campaigns.map((c) => ({
      ...c,
      amountRaisedKobo: raisedMap[c.id] ?? '0',
    }));

    return buildPaginatedResponse(enriched, total, page, limit);
  }

  async findMyOne(campaignId: string, userId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, createdById: userId, deletedAt: null },
      include: { bankDetails: true, documents: true, organizationDetail: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const lastReview = await this.prisma.campaignReviewLog.findFirst({
      where: { campaignId: campaign.id },
      orderBy: { createdAt: 'desc' },
    });

    return { ...campaign, lastReview };
  }

  async getMyMilestones(campaignId: string, userId: string) {
    await this.findOwned(campaignId, userId); // Verify ownership

    return this.prisma.campaignMilestone.findMany({
      where: { campaignId },
      orderBy: { targetKobo: 'asc' },
    });
  }

  // ── Campaigner: Soft delete ───────────────────────────────────────────────

  async remove(campaignId: string, userId: string): Promise<void> {
    const campaign = await this.findOwned(campaignId, userId);

    if (campaign.status !== CampaignStatus.DRAFT && campaign.status !== CampaignStatus.REJECTED) {
      throw new ForbiddenException('Only DRAFT or REJECTED campaigns can be deleted');
    }

    await this.prisma.campaign.update({
      where: { id: campaignId },
      data: { deletedAt: new Date() },
    });
  }

  // ── Public: Platform stats ────────────────────────────────────────────────

  async getPlatformStats() {
    const cacheKey = 'platform:stats';
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    // donorCount can't be a plain groupBy(['donorEmail']) — DVA bank-transfer donations,
    // recurring subscription charges, and admin manual adjustments never set donorEmail, and
    // SQL GROUP BY folds every NULL into one row. That collapsed every donation lacking an
    // email into a single phantom "donor", so the count barely moved as real (mostly
    // DVA-sourced) donations came in. Known emails are still deduped normally; anonymous
    // donations are counted individually since there's nothing to dedupe them by.
    // Manual admin adjustments (PaymentGateway.MANUAL) count toward a campaign's own total but
    // are excluded here — they aren't real money collected by the platform through Paystack.
    // totalCampaigns is the cumulative "campaigns supported" figure the public UI shows. It
    // must not be the LIVE-only count: that one shrinks every time a campaign completes or is
    // paused, so the headline number stalled (and even dropped) as campaigns finished.
    // verifiedAt catches campaigns that went live once and were later ARCHIVED.
    const [totalRaised, activeCampaigns, totalCampaigns, emailDonors, anonymousDonations] =
      await this.prisma.$transaction([
        this.prisma.donation.aggregate({
          where: { status: 'SUCCESSFUL', paymentGateway: 'PAYSTACK' },
          _sum: { amountKobo: true },
        }),
        this.prisma.campaign.count({
          where: { status: CampaignStatus.LIVE, deletedAt: null },
        }),
        this.prisma.campaign.count({
          where: {
            deletedAt: null,
            OR: [{ status: { in: PUBLIC_STATUSES } }, { verifiedAt: { not: null } }],
          },
        }),
        this.prisma.donation.groupBy({
          by: ['donorEmail'],
          where: { status: 'SUCCESSFUL', paymentGateway: 'PAYSTACK', donorEmail: { not: null } },
          orderBy: { donorEmail: 'asc' },
        }),
        this.prisma.donation.count({
          where: { status: 'SUCCESSFUL', paymentGateway: 'PAYSTACK', donorEmail: null },
        }),
      ]);

    const stats = {
      totalRaisedKobo: (totalRaised._sum.amountKobo ?? 0n).toString(),
      activeCampaigns,
      totalCampaigns,
      donorCount: emailDonors.length + anonymousDonations,
    };

    await this.redis.setJson(cacheKey, stats, 300);
    return stats;
  }

  async getCausesStats() {
    const cacheKey = 'causes:stats';
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    const stats = await this.prisma.campaign.groupBy({
      by: ['causeType'],
      where: { status: CampaignStatus.LIVE, deletedAt: null },
      _count: true,
    });

    const result = stats.map((s) => ({ causeType: s.causeType, count: s._count }));
    await this.redis.setJson(cacheKey, result, 600);
    return result;
  }

  // ── Public: Ramadan collection stats (INF-105) ────────────────────────────

  async getRamadanStats() {
    const cacheKey = 'ramadan:stats';
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    const ramadanWhere: Prisma.CampaignWhereInput = {
      isRamadan: true,
      status: { in: PUBLIC_STATUSES },
      deletedAt: null,
    };

    const [
      totalRaised,
      goalAgg,
      activeCampaigns,
      completedCampaigns,
      emailDonors,
      anonymousDonations,
    ] = await this.prisma.$transaction([
      this.prisma.donation.aggregate({
        where: {
          status: 'SUCCESSFUL',
          campaign: ramadanWhere,
        },
        _sum: { amountKobo: true },
      }),
      this.prisma.campaign.aggregate({
        where: ramadanWhere,
        _sum: { goalAmountKobo: true },
        _count: true,
      }),
      this.prisma.campaign.count({
        where: { ...ramadanWhere, status: CampaignStatus.LIVE },
      }),
      this.prisma.campaign.count({
        where: { ...ramadanWhere, status: CampaignStatus.COMPLETED },
      }),
      this.prisma.donation.groupBy({
        by: ['donorEmail'],
        where: {
          status: 'SUCCESSFUL',
          donorEmail: { not: null },
          campaign: ramadanWhere,
        },
        orderBy: { donorEmail: 'asc' },
      }),
      this.prisma.donation.count({
        where: {
          status: 'SUCCESSFUL',
          donorEmail: null,
          campaign: ramadanWhere,
        },
      }),
    ]);

    const stats = {
      totalRaisedKobo: (totalRaised._sum.amountKobo ?? 0n).toString(),
      goalTotalKobo: (goalAgg._sum.goalAmountKobo ?? 0n).toString(),
      activeCampaigns,
      completedCampaigns,
      totalCampaigns: goalAgg._count,
      donorCount: emailDonors.length + anonymousDonations,
    };

    await this.redis.setJson(cacheKey, stats, 60);
    return stats;
  }

  // ── Public: campaign updates feed ────────────────────────────────────────

  async getCampaignUpdates(campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, status: { in: PUBLIC_STATUSES }, deletedAt: null },
      select: { id: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    return this.prisma.campaignUpdate.findMany({
      where: { campaignId, status: 'PUBLISHED' },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ── Campaigner: reopen REJECTED campaign back to DRAFT ────────────────────

  async reopen(campaignId: string, userId: string): Promise<Campaign> {
    const campaign = await this.findOwned(campaignId, userId);

    if (campaign.status !== CampaignStatus.REJECTED) {
      throw new BadRequestException('Only REJECTED campaigns can be reopened');
    }

    return this.prisma.campaign.update({
      where: { id: campaignId },
      data: { status: CampaignStatus.DRAFT, rejectionReason: null },
    });
  }

  // ── Campaigner: submit a campaign update for admin approval ───────────────

  async submitCampaignUpdate(campaignId: string, userId: string, dto: PostCampaignUpdateDto) {
    const campaign = await this.findOwned(campaignId, userId);

    if (campaign.status !== CampaignStatus.LIVE) {
      throw new BadRequestException('Updates can only be submitted for LIVE campaigns');
    }

    return this.prisma.campaignUpdate.create({
      data: {
        campaignId,
        title: dto.title,
        body: sanitizeHtml(dto.body),
        imageUrl: dto.imageUrl,
        postedById: userId,
        status: 'PENDING',
      },
    });
  }

  // ── Public: increment share counter (persisted in DB, deduplicated per IP/hour) ──

  async recordShare(campaignId: string, ipAddress?: string): Promise<{ shares: number }> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, status: CampaignStatus.LIVE, deletedAt: null },
      select: { id: true, slug: true, shareCount: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    if (ipAddress) {
      const dedupeKey = `share:dedupe:${campaignId}:${ipAddress}`;
      try {
        const claimed = await this.redis.getClient().set(dedupeKey, '1', 'EX', 3600, 'NX');
        if (claimed !== 'OK') {
          return { shares: campaign.shareCount };
        }
      } catch {
        // Fail open if Redis is transiently unavailable
      }
    }

    const updated = await this.prisma.campaign.update({
      where: { id: campaignId },
      data: { shareCount: { increment: 1 } },
      select: { shareCount: true },
    });

    await this.redis.del(`campaign:stats:${campaign.slug}`);
    return { shares: updated.shareCount };
  }

  // ── Private Helpers ───────────────────────────────────────────────────────

  // Public-facing "raised by" name — organisation campaigns show the org name
  // instead of the individual campaigner who submitted it.
  private organizerName(campaign: {
    recipientType: string;
    organizationDetail?: { organizationName: string } | null;
    createdBy?: { firstName: string | null; lastName: string | null } | null;
  }): string {
    if (campaign.recipientType === 'ORGANISATION' && campaign.organizationDetail) {
      return campaign.organizationDetail.organizationName;
    }
    return (
      `${campaign.createdBy?.firstName ?? ''} ${campaign.createdBy?.lastName ?? ''}`.trim() ||
      'Anonymous'
    );
  }

  async findOwned(campaignId: string, userId: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, createdById: userId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  async findById(campaignId: string): Promise<Campaign> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    return campaign;
  }

  private async validateForSubmission(campaignId: string): Promise<void> {
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: campaignId },
      include: { bankDetails: true, documents: true, organizationDetail: true },
    });

    if (!campaign) throw new NotFoundException('Campaign not found');

    const errors: string[] = [];

    if (!campaign.title) errors.push('title');
    if (!campaign.tagline) errors.push('tagline');
    if ((campaign.story ?? '').length < 100) errors.push('story (min 100 chars)');
    if (!campaign.causeType) errors.push('causeType');
    if (!campaign.givingType) errors.push('givingType');
    if (!campaign.goalAmountKobo || campaign.goalAmountKobo <= 0n) errors.push('goalAmountKobo');
    if (!campaign.recipientType) errors.push('recipientType');
    if (campaign.coverImages.length < 1) errors.push('coverImages (min 1)');
    if (!campaign.bankDetails) errors.push('bankDetails');
    if (campaign.documents.length < 1) errors.push('documents (min 1)');
    if (campaign.isZakatEligible && !campaign.zakatJustification) {
      errors.push('zakatJustification (required for zakat-eligible campaigns)');
    }
    if (campaign.recipientType === 'ORGANISATION' && !campaign.organizationDetail) {
      errors.push('organizationDetail');
    }

    if (errors.length > 0) {
      throw new BadRequestException(`Missing required fields: ${errors.join(', ')}`);
    }
  }

  private buildOrderBy(sort: CampaignSortBy): Prisma.CampaignOrderByWithRelationInput[] {
    switch (sort) {
      case CampaignSortBy.URGENCY:
        return [{ urgencyLevel: 'desc' }, { createdAt: 'desc' }];
      default:
        return [{ createdAt: 'desc' }];
    }
  }

  // Unified parameterized SQL query for Postgres full-text search + aggregate/complex sorts
  // (mostFunded, percentFunded, trending, endingSoon). Preserves exact filter parity with findAll.
  private async findCampaignPageSql(
    filters: {
      statuses: CampaignStatus[];
      searchTerm?: string;
      causeType?: string;
      givingType?: string;
      recipientType?: string;
      isFeatured?: boolean;
      isZakatEligible?: boolean;
      isRamadan?: boolean;
      tag?: string;
    },
    sort: CampaignSortBy,
    skip: number,
    take: number,
  ) {
    const ilikePattern = filters.searchTerm ? `%${filters.searchTerm}%` : null;
    const whereClause = Prisma.sql`
      WHERE c.status::text IN (${Prisma.join(filters.statuses)})
        AND c."deletedAt" IS NULL
        ${filters.causeType ? Prisma.sql`AND c."causeType"::text = ${filters.causeType}` : Prisma.empty}
        ${filters.givingType ? Prisma.sql`AND c."givingType"::text = ${filters.givingType}` : Prisma.empty}
        ${filters.recipientType ? Prisma.sql`AND c."recipientType"::text = ${filters.recipientType}` : Prisma.empty}
        ${filters.isFeatured !== undefined ? Prisma.sql`AND c."isFeatured" = ${filters.isFeatured}` : Prisma.empty}
        ${filters.isZakatEligible !== undefined ? Prisma.sql`AND c."isZakatEligible" = ${filters.isZakatEligible}` : Prisma.empty}
        ${filters.isRamadan !== undefined ? Prisma.sql`AND c."isRamadan" = ${filters.isRamadan}` : Prisma.empty}
        ${filters.tag ? Prisma.sql`AND ${filters.tag} = ANY(c."tags")` : Prisma.empty}
        ${
          filters.searchTerm
            ? Prisma.sql`AND (
                to_tsvector('english', coalesce(c."title", '') || ' ' || coalesce(c."tagline", '') || ' ' || coalesce(c."location", '') || ' ' || coalesce(o."organizationName", '') || ' ' || array_to_string(c."tags", ' '))
                  @@ websearch_to_tsquery('english', ${filters.searchTerm})
                OR c."title" ILIKE ${ilikePattern}
                OR c."tagline" ILIKE ${ilikePattern}
                OR c."location" ILIKE ${ilikePattern}
                OR o."organizationName" ILIKE ${ilikePattern}
                OR array_to_string(c."tags", ' ') ILIKE ${ilikePattern}
              )`
            : Prisma.empty
        }
    `;

    let orderByClause: Prisma.Sql;
    switch (sort) {
      case CampaignSortBy.MOST_FUNDED:
        orderByClause = Prisma.sql`ORDER BY COALESCE(SUM(d."amountKobo"), 0) DESC, c."createdAt" DESC`;
        break;
      case CampaignSortBy.PERCENT_FUNDED:
        orderByClause = Prisma.sql`ORDER BY CASE WHEN c."goalAmountKobo" > 0 THEN COALESCE(SUM(d."amountKobo"), 0)::numeric / c."goalAmountKobo"::numeric ELSE 0 END DESC, c."createdAt" DESC`;
        break;
      case CampaignSortBy.TRENDING:
        orderByClause = Prisma.sql`ORDER BY (COUNT(d.id) FILTER (WHERE d."createdAt" >= NOW() - INTERVAL '7 days') * 3 + c."shareCount") DESC, COALESCE(SUM(d."amountKobo"), 0) DESC, c."createdAt" DESC`;
        break;
      case CampaignSortBy.ENDING_SOON:
        orderByClause = Prisma.sql`ORDER BY CASE WHEN c.status = 'LIVE' AND c."endDate" IS NOT NULL AND c."endDate" > NOW() THEN 0 ELSE 1 END ASC, c."endDate" ASC NULLS LAST, c."createdAt" DESC`;
        break;
      case CampaignSortBy.URGENCY:
        orderByClause = Prisma.sql`ORDER BY c."urgencyLevel" DESC, c."createdAt" DESC`;
        break;
      default:
        orderByClause = filters.searchTerm
          ? Prisma.sql`ORDER BY ts_rank(to_tsvector('english', coalesce(c."title", '') || ' ' || coalesce(c."tagline", '') || ' ' || coalesce(c."location", '') || ' ' || coalesce(o."organizationName", '') || ' ' || array_to_string(c."tags", ' ')), websearch_to_tsquery('english', ${filters.searchTerm})) DESC, c."createdAt" DESC`
          : Prisma.sql`ORDER BY c."createdAt" DESC`;
        break;
    }

    const [rows, countRows] = await Promise.all([
      this.prisma.$queryRaw<{ id: string }[]>`
        SELECT c.id
        FROM "Campaign" c
        LEFT JOIN "CampaignOrganizationDetail" o ON o."campaignId" = c.id
        LEFT JOIN "Donation" d ON d."campaignId" = c.id AND d.status = 'SUCCESSFUL'
        ${whereClause}
        GROUP BY c.id, o."organizationName"
        ${orderByClause}
        LIMIT ${take} OFFSET ${skip}
      `,
      this.prisma.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*)::bigint AS count
        FROM "Campaign" c
        LEFT JOIN "CampaignOrganizationDetail" o ON o."campaignId" = c.id
        ${whereClause}
      `,
    ]);

    const total = Number(countRows[0]?.count ?? 0n);
    const ids = rows.map((r) => r.id);
    if (!ids.length) return [[], total] as const;

    const campaigns = await this.prisma.campaign.findMany({
      where: { id: { in: ids } },
      select: PUBLIC_CAMPAIGN_SELECT,
    });
    const byId = new Map(campaigns.map((c) => [c.id, c]));
    return [ids.flatMap((id) => byId.get(id) ?? []), total] as const;
  }
}

function assertEndDateInFuture(endDate: string | null | undefined): void {
  if (endDate && new Date(endDate).getTime() <= Date.now()) {
    throw new BadRequestException('endDate must be in the future');
  }
}

function normalizeTags(tags?: string[]): string[] {
  if (!tags?.length) return [];
  return Array.from(
    new Set(tags.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0)),
  ).slice(0, 10);
}
