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
  ) {}

  // ── Public: List live campaigns ───────────────────────────────────────────

  async findAll(query: QueryCampaignsDto) {
    const { page = 1, limit = 12, causeType, givingType, sort = CampaignSortBy.RECENT } = query;

    // Cache by filter hash
    const filterHash = createHash('md5').update(JSON.stringify(query)).digest('hex');
    const cacheKey = `campaign:list:${filterHash}`;
    const cached = await this.redis.getJson(cacheKey);
    if (cached) return cached;

    const where: Prisma.CampaignWhereInput = {
      status: { in: [CampaignStatus.LIVE, CampaignStatus.PAUSED, CampaignStatus.COMPLETED] },
      deletedAt: null,
      ...(causeType && { causeType }),
      ...(givingType && { givingType }),
    };

    const orderBy = this.buildOrderBy(sort);
    const { skip, take } = paginate(page, limit);

    const [campaigns, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where,
        orderBy,
        skip,
        take,
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } },
          organizationDetail: true,
          _count: { select: { donations: { where: { status: 'SUCCESSFUL' } } } },
        },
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
      where: { OR: [{ slug }, { previousSlug: slug }], deletedAt: null },
      include: {
        createdBy: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } },
        organizationDetail: true,
        milestones: { orderBy: { targetKobo: 'asc' } },
        updates: { orderBy: { createdAt: 'desc' }, take: 5 },
        documents: true,
        _count: { select: { donations: { where: { status: 'SUCCESSFUL' } } } },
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

    const data = this.buildUpdateData(dto);
    if (dto.goalAmountKobo !== undefined) {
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

    await this.redis.del(`campaign:${campaign.slug}`);
    await this.redis.del(`campaign:stats:${campaign.slug}`);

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
    if (dto.endDate !== undefined) data.endDate = new Date(dto.endDate);
    if (dto.coverImages !== undefined) data.coverImages = dto.coverImages;

    return data;
  }

  private async upsertMilestones(campaignId: string, milestones: MilestoneDto[]): Promise<void> {
    // Delete milestones not present in the new list (identified by id)
    const keepIds = milestones.filter((m) => m.id).map((m) => m.id as string);
    await this.prisma.campaignMilestone.deleteMany({
      where: { campaignId, id: { notIn: keepIds } },
    });

    for (const m of milestones) {
      if (m.id) {
        await this.prisma.campaignMilestone.update({
          where: { id: m.id },
          data: { label: m.label, targetKobo: BigInt(m.targetKobo) },
        });
      } else {
        await this.prisma.campaignMilestone.create({
          data: { campaignId, label: m.label, targetKobo: BigInt(m.targetKobo) },
        });
      }
    }
  }

  // ── Campaigner: Add bank details ──────────────────────────────────────────

  async upsertBankDetails(campaignId: string, userId: string, dto: AddBankDetailDto) {
    await this.findOwned(campaignId, userId);

    const { accountName } = await this.paystack.resolveAccountNumber(
      dto.accountNumber,
      dto.bankCode,
    );

    const encryptedAccountNumber = encrypt(
      dto.accountNumber,
      this.config.getOrThrow('ENCRYPTION_KEY'),
    );

    return this.prisma.campaignBankDetail.upsert({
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
  }

  // ── Campaigner: Add document ──────────────────────────────────────────────

  async addDocument(campaignId: string, userId: string, dto: AddDocumentDto) {
    await this.findOwned(campaignId, userId);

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
      metadata: { bankName: dto.bankName },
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
    const [totalRaised, activeCampaigns, emailDonors, anonymousDonations] =
      await this.prisma.$transaction([
        this.prisma.donation.aggregate({
          where: { status: 'SUCCESSFUL', paymentGateway: 'PAYSTACK' },
          _sum: { amountKobo: true },
        }),
        this.prisma.campaign.count({
          where: {
            status: {
              in: [CampaignStatus.LIVE, CampaignStatus.PAUSED, CampaignStatus.COMPLETED],
            },
            deletedAt: null,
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

  // ── Public: campaign updates feed ────────────────────────────────────────

  async getCampaignUpdates(campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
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

  // ── Public: increment share counter ──────────────────────────────────────

  async recordShare(campaignId: string): Promise<{ shares: number }> {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, status: CampaignStatus.LIVE, deletedAt: null },
      select: { id: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');

    const key = `campaign:shares:${campaignId}`;
    const count = await this.redis.incr(key);
    return { shares: count };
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
      case CampaignSortBy.MOST_FUNDED:
        return [{ createdAt: 'desc' }]; // Would need a view or computed field for proper sort
      default:
        return [{ createdAt: 'desc' }];
    }
  }
}
