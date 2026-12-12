import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import {
  AuditCategory,
  CampaignStatus,
  DonationStatus,
  Prisma,
  RamadanSeasonStatus,
} from '@prisma/client';
import { JwtPayload } from '@infaq/types';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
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

export const RAMADAN_ACTIVE_CACHE_KEY = 'ramadan:active';

const PUBLIC_CAMPAIGN_SELECT = {
  id: true,
  slug: true,
  title: true,
  tagline: true,
  status: true,
  causeType: true,
  givingType: true,
  isZakatEligible: true,
  goalAmountKobo: true,
  currency: true,
  recipientType: true,
  location: true,
  urgencyLevel: true,
  endDate: true,
  coverImages: true,
  isRamadan: true,
  tags: true,
  targetReachedAt: true,
  verifiedAt: true,
  createdAt: true,
  createdBy: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } },
  organizationDetail: { select: { organizationName: true, organizationType: true } },
  _count: { select: { donations: { where: { status: DonationStatus.SUCCESSFUL } } } },
} satisfies Prisma.CampaignSelect;

@Injectable()
export class RamadanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── Public: Active published season (Homepage / /ramadan) ─────────────────

  async getActiveSeason() {
    const cached = await this.redis.getJson(RAMADAN_ACTIVE_CACHE_KEY);
    if (cached) return cached;

    const season = await this.prisma.ramadanSeason.findFirst({
      where: { status: RamadanSeasonStatus.PUBLISHED },
      include: {
        campaigns: {
          where: {
            campaign: {
              status: CampaignStatus.LIVE,
              deletedAt: null,
            },
          },
          orderBy: [{ displayOrder: 'asc' }, { assignedAt: 'asc' }],
          include: {
            campaignType: { select: { id: true, name: true, slug: true } },
            campaign: { select: PUBLIC_CAMPAIGN_SELECT },
          },
        },
        webinars: {
          where: { isPublished: true },
          orderBy: [{ displayOrder: 'asc' }, { scheduledAt: 'asc' }],
        },
      },
    });

    if (!season) {
      const inactive = {
        active: false,
        season: null,
        campaigns: [],
        webinars: [],
      };
      await this.redis.setJson(RAMADAN_ACTIVE_CACHE_KEY, inactive, 30);
      return inactive;
    }

    const result = await this.formatPublicSeasonPayload(season, true);
    await this.redis.setJson(RAMADAN_ACTIVE_CACHE_KEY, result, 30);
    return result;
  }

  // ── Public: Past & current seasons archive ────────────────────────────────

  async listPublicSeasons() {
    const seasons = await this.prisma.ramadanSeason.findMany({
      where: {
        status: { in: [RamadanSeasonStatus.PUBLISHED, RamadanSeasonStatus.ARCHIVED] },
      },
      orderBy: { year: 'desc' },
      include: {
        _count: {
          select: {
            campaigns: true,
            webinars: { where: { isPublished: true } },
          },
        },
      },
    });

    const metrics = await Promise.all(
      seasons.map((s) => this.computeSeasonMetrics(s.id, s.goalAmountKobo)),
    );

    return seasons.map((season, index) => ({
      id: season.id,
      year: season.year,
      name: season.name,
      slug: season.slug,
      description: season.description,
      startDate: season.startDate,
      endDate: season.endDate,
      status: season.status,
      currency: season.currency,
      goalAmountKobo: season.goalAmountKobo.toString(),
      publishedAt: season.publishedAt,
      ...metrics[index],
      campaignCount: season._count.campaigns,
      webinarCount: season._count.webinars,
    }));
  }

  async getPublicSeasonBySlug(slug: string) {
    const season = await this.prisma.ramadanSeason.findFirst({
      where: {
        slug,
        status: { in: [RamadanSeasonStatus.PUBLISHED, RamadanSeasonStatus.ARCHIVED] },
      },
      include: {
        campaigns: {
          where: {
            campaign: {
              status: { in: [CampaignStatus.LIVE, CampaignStatus.COMPLETED] },
              deletedAt: null,
            },
          },
          orderBy: [{ displayOrder: 'asc' }, { assignedAt: 'asc' }],
          include: {
            campaignType: { select: { id: true, name: true, slug: true } },
            campaign: { select: PUBLIC_CAMPAIGN_SELECT },
          },
        },
        webinars: {
          where: { isPublished: true },
          orderBy: [{ displayOrder: 'asc' }, { scheduledAt: 'asc' }],
        },
      },
    });

    if (!season) {
      throw new NotFoundException('Ramadan season not found');
    }

    return this.formatPublicSeasonPayload(season, season.status === RamadanSeasonStatus.PUBLISHED);
  }

  // ── Admin: Seasons CRUD ───────────────────────────────────────────────────

  async adminListSeasons() {
    const seasons = await this.prisma.ramadanSeason.findMany({
      orderBy: { year: 'desc' },
      include: {
        _count: { select: { campaigns: true, webinars: true } },
      },
    });

    const metrics = await Promise.all(
      seasons.map((s) => this.computeSeasonMetrics(s.id, s.goalAmountKobo)),
    );

    return seasons.map((season, index) => ({
      id: season.id,
      year: season.year,
      name: season.name,
      slug: season.slug,
      description: season.description,
      startDate: season.startDate,
      endDate: season.endDate,
      status: season.status,
      currency: season.currency,
      goalAmountKobo: season.goalAmountKobo.toString(),
      publishedAt: season.publishedAt,
      createdAt: season.createdAt,
      updatedAt: season.updatedAt,
      ...metrics[index],
      campaignCount: season._count.campaigns,
      webinarCount: season._count.webinars,
    }));
  }

  async adminGetSeason(id: string) {
    const season = await this.prisma.ramadanSeason.findUnique({
      where: { id },
      include: {
        campaigns: {
          orderBy: [{ displayOrder: 'asc' }, { assignedAt: 'asc' }],
          include: {
            campaignType: { select: { id: true, name: true, slug: true, isActive: true } },
            campaign: { select: PUBLIC_CAMPAIGN_SELECT },
          },
        },
        webinars: {
          orderBy: [{ displayOrder: 'asc' }, { scheduledAt: 'asc' }],
        },
      },
    });

    if (!season) throw new NotFoundException('Ramadan season not found');

    const [metrics, raisedMap] = await Promise.all([
      this.computeSeasonMetrics(season.id, season.goalAmountKobo),
      this.getCampaignRaisedMap(season.campaigns.map((c) => c.campaign.id)),
    ]);

    return {
      season: {
        id: season.id,
        year: season.year,
        name: season.name,
        slug: season.slug,
        description: season.description,
        startDate: season.startDate,
        endDate: season.endDate,
        status: season.status,
        currency: season.currency,
        goalAmountKobo: season.goalAmountKobo.toString(),
        publishedAt: season.publishedAt,
        createdAt: season.createdAt,
        updatedAt: season.updatedAt,
        ...metrics,
      },
      campaigns: season.campaigns.map((assignment) => ({
        assignmentId: assignment.id,
        displayOrder: assignment.displayOrder,
        assignedAt: assignment.assignedAt,
        badge: assignment.campaignType,
        campaign: {
          ...assignment.campaign,
          goalAmountKobo: assignment.campaign.goalAmountKobo.toString(),
          amountRaisedKobo: raisedMap[assignment.campaign.id] ?? '0',
          organizerName: this.organizerName(assignment.campaign),
        },
      })),
      webinars: season.webinars,
    };
  }

  async adminCreateSeason(dto: CreateRamadanSeasonDto, actor: JwtPayload, clientInfo?: ClientInfo) {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (endDate <= startDate) {
      throw new BadRequestException('endDate must be after startDate');
    }

    const status = dto.status ?? RamadanSeasonStatus.DRAFT;
    if (status === RamadanSeasonStatus.PUBLISHED) {
      await this.assertNoOtherPublishedSeason();
    }

    const slug = slugify(dto.slug ?? `ramadan-${dto.year}`);

    try {
      const created = await this.prisma.ramadanSeason.create({
        data: {
          year: dto.year,
          name: dto.name.trim(),
          slug,
          description: dto.description?.trim(),
          startDate,
          endDate,
          goalAmountKobo: BigInt(dto.goalAmountKobo),
          currency: dto.currency ?? 'NGN',
          status,
          publishedAt: status === RamadanSeasonStatus.PUBLISHED ? new Date() : null,
          createdById: actor.sub,
        },
      });

      await this.invalidateCaches();
      await this.auditLogs.log({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        category: AuditCategory.ADMIN,
        action: AUDIT_ACTIONS.RAMADAN_SEASON_CREATED,
        targetType: 'RamadanSeason',
        targetId: created.id,
        description: `Created Ramadan season "${created.name}" (${created.year}, ${created.status})`,
        metadata: {
          year: created.year,
          status: created.status,
          goalAmountKobo: dto.goalAmountKobo,
        },
        ...clientInfo,
      });

      return { ...created, goalAmountKobo: created.goalAmountKobo.toString() };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A Ramadan season with that year or slug already exists');
      }
      throw err;
    }
  }

  async adminUpdateSeason(
    id: string,
    dto: UpdateRamadanSeasonDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const existing = await this.prisma.ramadanSeason.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ramadan season not found');

    const nextStart = dto.startDate ? new Date(dto.startDate) : existing.startDate;
    const nextEnd = dto.endDate ? new Date(dto.endDate) : existing.endDate;
    if (nextEnd <= nextStart) {
      throw new BadRequestException('endDate must be after startDate');
    }

    if (
      dto.status === RamadanSeasonStatus.PUBLISHED &&
      existing.status !== RamadanSeasonStatus.PUBLISHED
    ) {
      await this.assertNoOtherPublishedSeason(id);
    }

    const data: Prisma.RamadanSeasonUpdateInput = {};
    if (dto.year !== undefined) data.year = dto.year;
    if (dto.name !== undefined) data.name = dto.name.trim();
    if (dto.slug !== undefined) data.slug = slugify(dto.slug);
    if (dto.description !== undefined) data.description = dto.description.trim();
    if (dto.startDate !== undefined) data.startDate = nextStart;
    if (dto.endDate !== undefined) data.endDate = nextEnd;
    if (dto.goalAmountKobo !== undefined) data.goalAmountKobo = BigInt(dto.goalAmountKobo);
    if (dto.currency !== undefined) data.currency = dto.currency;
    if (dto.status !== undefined) {
      data.status = dto.status;
      if (dto.status === RamadanSeasonStatus.PUBLISHED && !existing.publishedAt) {
        data.publishedAt = new Date();
      }
    }

    try {
      const updated = await this.prisma.ramadanSeason.update({ where: { id }, data });
      await this.invalidateCaches();
      await this.auditLogs.log({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        category: AuditCategory.ADMIN,
        action: AUDIT_ACTIONS.RAMADAN_SEASON_UPDATED,
        targetType: 'RamadanSeason',
        targetId: updated.id,
        description: `Updated Ramadan season "${updated.name}" (${updated.status})`,
        metadata: { fields: Object.keys(data), status: updated.status },
        ...clientInfo,
      });

      return { ...updated, goalAmountKobo: updated.goalAmountKobo.toString() };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A Ramadan season with that year or slug already exists');
      }
      throw err;
    }
  }

  // ── Admin: Campaign Assignment & Reordering ───────────────────────────────

  async assignCampaign(
    seasonId: string,
    dto: AssignRamadanCampaignDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const [season, campaign] = await Promise.all([
      this.prisma.ramadanSeason.findUnique({ where: { id: seasonId } }),
      this.prisma.campaign.findFirst({
        where: { id: dto.campaignId, deletedAt: null },
        select: { id: true, title: true, slug: true },
      }),
    ]);

    if (!season) throw new NotFoundException('Ramadan season not found');
    if (!campaign) throw new NotFoundException('Campaign not found');

    if (dto.campaignTypeId) {
      const badge = await this.prisma.ramadanCampaignType.findUnique({
        where: { id: dto.campaignTypeId },
      });
      if (!badge) throw new NotFoundException('Ramadan campaign type (badge) not found');
    }

    let displayOrder = dto.displayOrder;
    if (displayOrder === undefined) {
      const last = await this.prisma.ramadanSeasonCampaign.findFirst({
        where: { seasonId },
        orderBy: { displayOrder: 'desc' },
        select: { displayOrder: true },
      });
      displayOrder = last ? last.displayOrder + 1 : 0;
    }

    const assignment = await this.prisma.ramadanSeasonCampaign.upsert({
      where: { seasonId_campaignId: { seasonId, campaignId: dto.campaignId } },
      create: {
        seasonId,
        campaignId: dto.campaignId,
        campaignTypeId: dto.campaignTypeId ?? null,
        displayOrder,
      },
      update: {
        ...(dto.campaignTypeId !== undefined && { campaignTypeId: dto.campaignTypeId }),
        ...(dto.displayOrder !== undefined && { displayOrder: dto.displayOrder }),
      },
      include: {
        campaignType: { select: { id: true, name: true, slug: true } },
      },
    });

    // Keep Campaign.isRamadan in sync for legacy `?isRamadan=true` filtering
    await this.prisma.campaign.update({
      where: { id: dto.campaignId },
      data: { isRamadan: true },
    });

    await this.invalidateCaches();
    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.RAMADAN_CAMPAIGN_ASSIGNED,
      targetType: 'RamadanSeason',
      targetId: seasonId,
      description: `Assigned campaign "${campaign.title}" to Ramadan season "${season.name}"`,
      metadata: {
        campaignId: dto.campaignId,
        campaignTypeId: assignment.campaignTypeId,
        displayOrder: assignment.displayOrder,
      },
      ...clientInfo,
    });

    return assignment;
  }

  async reorderCampaigns(
    seasonId: string,
    dto: ReorderRamadanCampaignsDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const season = await this.prisma.ramadanSeason.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Ramadan season not found');

    await this.prisma.$transaction(
      dto.items.map((item) =>
        this.prisma.ramadanSeasonCampaign.updateMany({
          where: { seasonId, campaignId: item.campaignId },
          data: {
            displayOrder: item.displayOrder,
            ...(item.campaignTypeId !== undefined && { campaignTypeId: item.campaignTypeId }),
          },
        }),
      ),
    );

    await this.invalidateCaches();
    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.RAMADAN_CAMPAIGNS_REORDERED,
      targetType: 'RamadanSeason',
      targetId: seasonId,
      description: `Reordered ${dto.items.length} campaign(s) in Ramadan season "${season.name}"`,
      metadata: { count: dto.items.length },
      ...clientInfo,
    });

    return { updated: dto.items.length };
  }

  async unassignCampaign(
    seasonId: string,
    campaignId: string,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const existing = await this.prisma.ramadanSeasonCampaign.findUnique({
      where: { seasonId_campaignId: { seasonId, campaignId } },
    });
    if (!existing) throw new NotFoundException('Campaign is not assigned to this Ramadan season');

    // Note: Donation.ramadanSeasonId is intentionally NOT touched so past season totals remain immutable.
    await this.prisma.ramadanSeasonCampaign.delete({
      where: { seasonId_campaignId: { seasonId, campaignId } },
    });

    await this.invalidateCaches();
    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.RAMADAN_CAMPAIGN_UNASSIGNED,
      targetType: 'RamadanSeason',
      targetId: seasonId,
      description: `Unassigned campaign ${campaignId} from Ramadan season ${seasonId}`,
      metadata: { campaignId },
      ...clientInfo,
    });

    return { unassigned: true };
  }

  // ── Admin: Campaign Types (Badges) ────────────────────────────────────────

  async listCampaignTypes() {
    return this.prisma.ramadanCampaignType.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { assignments: true } } },
    });
  }

  async createCampaignType(
    dto: CreateRamadanCampaignTypeDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const name = dto.name.trim();
    const slug = slugify(name);

    try {
      const created = await this.prisma.ramadanCampaignType.create({
        data: {
          name,
          slug,
          description: dto.description?.trim(),
          isActive: dto.isActive ?? true,
        },
      });

      await this.invalidateCaches();
      await this.auditLogs.log({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        category: AuditCategory.ADMIN,
        action: AUDIT_ACTIONS.RAMADAN_CAMPAIGN_TYPE_CREATED,
        targetType: 'RamadanCampaignType',
        targetId: created.id,
        description: `Created Ramadan badge "${created.name}"`,
        ...clientInfo,
      });

      return created;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A Ramadan campaign type with that name already exists');
      }
      throw err;
    }
  }

  async updateCampaignType(
    id: string,
    dto: UpdateRamadanCampaignTypeDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const existing = await this.prisma.ramadanCampaignType.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ramadan campaign type not found');

    const data: Prisma.RamadanCampaignTypeUpdateInput = {};
    if (dto.name !== undefined) {
      data.name = dto.name.trim();
      data.slug = slugify(dto.name);
    }
    if (dto.description !== undefined) data.description = dto.description.trim();
    if (dto.isActive !== undefined) data.isActive = dto.isActive;

    try {
      const updated = await this.prisma.ramadanCampaignType.update({ where: { id }, data });
      await this.invalidateCaches();
      await this.auditLogs.log({
        actorId: actor.sub,
        actorEmail: actor.email,
        actorRole: actor.role,
        category: AuditCategory.ADMIN,
        action: AUDIT_ACTIONS.RAMADAN_CAMPAIGN_TYPE_UPDATED,
        targetType: 'RamadanCampaignType',
        targetId: updated.id,
        description: `Updated Ramadan badge "${updated.name}"`,
        ...clientInfo,
      });

      return updated;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('A Ramadan campaign type with that name already exists');
      }
      throw err;
    }
  }

  async deleteCampaignType(id: string, actor: JwtPayload, clientInfo?: ClientInfo) {
    const existing = await this.prisma.ramadanCampaignType.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ramadan campaign type not found');

    await this.prisma.ramadanCampaignType.delete({ where: { id } });
    await this.invalidateCaches();
    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.RAMADAN_CAMPAIGN_TYPE_DELETED,
      targetType: 'RamadanCampaignType',
      targetId: id,
      description: `Deleted Ramadan badge "${existing.name}"`,
      ...clientInfo,
    });

    return { deleted: true };
  }

  // ── Admin: Webinars (separate from campaigns & donations) ─────────────────

  async createWebinar(
    seasonId: string,
    dto: CreateRamadanWebinarDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const season = await this.prisma.ramadanSeason.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Ramadan season not found');

    const scheduledAt = new Date(dto.scheduledAt);
    const endAt = dto.endAt ? new Date(dto.endAt) : null;
    if (endAt && endAt <= scheduledAt) {
      throw new BadRequestException('endAt must be after scheduledAt');
    }

    const created = await this.prisma.ramadanWebinar.create({
      data: {
        seasonId,
        title: dto.title.trim(),
        description: dto.description?.trim(),
        scheduledAt,
        endAt,
        speakers: dto.speakers.map((s) => s.trim()).filter(Boolean),
        attendanceUrl: dto.attendanceUrl.trim(),
        isPublished: dto.isPublished ?? true,
        displayOrder: dto.displayOrder ?? 0,
      },
    });

    await this.invalidateCaches();
    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.RAMADAN_WEBINAR_CREATED,
      targetType: 'RamadanWebinar',
      targetId: created.id,
      description: `Added webinar "${created.title}" to Ramadan season "${season.name}"`,
      ...clientInfo,
    });

    return created;
  }

  async updateWebinar(
    id: string,
    dto: UpdateRamadanWebinarDto,
    actor: JwtPayload,
    clientInfo?: ClientInfo,
  ) {
    const existing = await this.prisma.ramadanWebinar.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ramadan webinar not found');

    const nextScheduled = dto.scheduledAt ? new Date(dto.scheduledAt) : existing.scheduledAt;
    const nextEnd =
      dto.endAt === undefined ? existing.endAt : dto.endAt === null ? null : new Date(dto.endAt);
    if (nextEnd && nextEnd <= nextScheduled) {
      throw new BadRequestException('endAt must be after scheduledAt');
    }

    const data: Prisma.RamadanWebinarUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.description !== undefined) data.description = dto.description.trim();
    if (dto.scheduledAt !== undefined) data.scheduledAt = nextScheduled;
    if (dto.endAt !== undefined) data.endAt = nextEnd;
    if (dto.speakers !== undefined)
      data.speakers = dto.speakers.map((s) => s.trim()).filter(Boolean);
    if (dto.attendanceUrl !== undefined) data.attendanceUrl = dto.attendanceUrl.trim();
    if (dto.isPublished !== undefined) data.isPublished = dto.isPublished;
    if (dto.displayOrder !== undefined) data.displayOrder = dto.displayOrder;

    const updated = await this.prisma.ramadanWebinar.update({ where: { id }, data });
    await this.invalidateCaches();
    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.RAMADAN_WEBINAR_UPDATED,
      targetType: 'RamadanWebinar',
      targetId: id,
      description: `Updated webinar "${updated.title}"`,
      ...clientInfo,
    });

    return updated;
  }

  async deleteWebinar(id: string, actor: JwtPayload, clientInfo?: ClientInfo) {
    const existing = await this.prisma.ramadanWebinar.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Ramadan webinar not found');

    await this.prisma.ramadanWebinar.delete({ where: { id } });
    await this.invalidateCaches();
    await this.auditLogs.log({
      actorId: actor.sub,
      actorEmail: actor.email,
      actorRole: actor.role,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.RAMADAN_WEBINAR_DELETED,
      targetType: 'RamadanWebinar',
      targetId: id,
      description: `Deleted webinar "${existing.title}"`,
      ...clientInfo,
    });

    return { deleted: true };
  }

  // ── Internal helpers ──────────────────────────────────────────────────────

  /**
   * Accurate season milestone calculation:
   * - Sums `Donation.amountKobo` for all donations immutably attributed to `seasonId`
   *   whose `status = SUCCESSFUL` (automatically excluding PENDING, FAILED, and REFUNDED
   *   donations; manual negative reversal entries with status=SUCCESSFUL subtract directly).
   * - Later edits or unassignments of campaigns cannot alter past season totals.
   */
  async computeSeasonMetrics(seasonId: string, goalAmountKobo: bigint) {
    const [raisedAgg, emailDonors, anonymousDonations] = await this.prisma.$transaction([
      this.prisma.donation.aggregate({
        where: {
          ramadanSeasonId: seasonId,
          status: DonationStatus.SUCCESSFUL,
        },
        _sum: { amountKobo: true },
      }),
      this.prisma.donation.groupBy({
        by: ['donorEmail'],
        where: {
          ramadanSeasonId: seasonId,
          status: DonationStatus.SUCCESSFUL,
          donorEmail: { not: null },
        },
        orderBy: { donorEmail: 'asc' },
      }),
      this.prisma.donation.count({
        where: {
          ramadanSeasonId: seasonId,
          status: DonationStatus.SUCCESSFUL,
          donorEmail: null,
        },
      }),
    ]);

    const rawRaised = raisedAgg._sum.amountKobo ?? 0n;
    const totalRaisedKobo = rawRaised > 0n ? rawRaised : 0n;
    const percentFunded =
      goalAmountKobo > 0n ? Number((totalRaisedKobo * 100n) / goalAmountKobo) : 0;

    return {
      totalRaisedKobo: totalRaisedKobo.toString(),
      percentFunded,
      donorCount: emailDonors.length + anonymousDonations,
    };
  }

  private async formatPublicSeasonPayload(
    season: {
      id: string;
      year: number;
      name: string;
      slug: string;
      description: string | null;
      startDate: Date;
      endDate: Date;
      goalAmountKobo: bigint;
      currency: string;
      status: RamadanSeasonStatus;
      publishedAt: Date | null;
      campaigns: Array<{
        id: string;
        displayOrder: number;
        campaignType: { id: string; name: string; slug: string } | null;
        campaign: Prisma.CampaignGetPayload<{ select: typeof PUBLIC_CAMPAIGN_SELECT }>;
      }>;
      webinars: Array<{
        id: string;
        title: string;
        description: string | null;
        scheduledAt: Date;
        endAt: Date | null;
        speakers: string[];
        attendanceUrl: string;
        displayOrder: number;
      }>;
    },
    active: boolean,
  ) {
    const [metrics, raisedMap] = await Promise.all([
      this.computeSeasonMetrics(season.id, season.goalAmountKobo),
      this.getCampaignRaisedMap(season.campaigns.map((c) => c.campaign.id)),
    ]);

    return {
      active,
      season: {
        id: season.id,
        year: season.year,
        name: season.name,
        slug: season.slug,
        description: season.description,
        startDate: season.startDate,
        endDate: season.endDate,
        status: season.status,
        currency: season.currency,
        goalAmountKobo: season.goalAmountKobo.toString(),
        publishedAt: season.publishedAt,
        ...metrics,
        campaignCount: season.campaigns.length,
      },
      campaigns: season.campaigns.map((assignment) => ({
        assignmentId: assignment.id,
        displayOrder: assignment.displayOrder,
        badge: assignment.campaignType,
        campaign: {
          ...assignment.campaign,
          goalAmountKobo: assignment.campaign.goalAmountKobo.toString(),
          amountRaisedKobo: raisedMap[assignment.campaign.id] ?? '0',
          organizerName: this.organizerName(assignment.campaign),
        },
      })),
      webinars: season.webinars.map((w) => ({
        id: w.id,
        title: w.title,
        description: w.description,
        scheduledAt: w.scheduledAt,
        endAt: w.endAt,
        speakers: w.speakers,
        attendanceUrl: w.attendanceUrl,
        displayOrder: w.displayOrder,
      })),
    };
  }

  private async getCampaignRaisedMap(campaignIds: string[]): Promise<Record<string, string>> {
    if (campaignIds.length === 0) return {};
    const totals = await this.prisma.donation.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaignIds }, status: DonationStatus.SUCCESSFUL },
      _sum: { amountKobo: true },
    });
    return Object.fromEntries(
      totals.map((r) => [r.campaignId, (r._sum.amountKobo ?? 0n).toString()]),
    );
  }

  private organizerName(campaign: {
    organizationDetail: { organizationName: string } | null;
    createdBy: { firstName: string | null; lastName: string | null };
  }): string {
    if (campaign.organizationDetail?.organizationName) {
      return campaign.organizationDetail.organizationName;
    }
    return (
      [campaign.createdBy.firstName, campaign.createdBy.lastName].filter(Boolean).join(' ') ||
      'Organizer'
    );
  }

  private async assertNoOtherPublishedSeason(excludeId?: string): Promise<void> {
    const existing = await this.prisma.ramadanSeason.findFirst({
      where: {
        status: RamadanSeasonStatus.PUBLISHED,
        ...(excludeId && { id: { not: excludeId } }),
      },
      select: { id: true, name: true, year: true },
    });
    if (existing) {
      throw new ConflictException(
        `Ramadan season "${existing.name}" (${existing.year}) is already published. Archive or unpublish it before publishing another season.`,
      );
    }
  }

  private async invalidateCaches(): Promise<void> {
    await Promise.all([
      this.redis.del(RAMADAN_ACTIVE_CACHE_KEY),
      this.redis.del('ramadan:stats'),
      this.redis.delPattern('campaign:list:*'),
    ]);
  }
}

function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
