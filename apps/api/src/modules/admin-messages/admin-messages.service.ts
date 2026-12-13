import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AdminMessageAudience, AuditCategory, DonationStatus, Prisma } from '@prisma/client';
import { EmailJob, EmailJobType } from '@infaq/types';

import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { sanitizeHtml, sanitizePlainText } from '../../common/utils/sanitize.util';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import {
  PreviewAdminMessageAudienceDto,
  QueryAdminMessagesDto,
  SendAdminMessageDto,
} from './dto/admin-message.dto';

const RECIPIENT_PAGE_SIZE = 1000;

type Recipient = { email: string; firstName: string | null };

@Injectable()
export class AdminMessagesService {
  private readonly logger = new Logger(AdminMessagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly auditLogs: AuditLogsService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private buildUnsubscribeLink(email: string): string {
    if (typeof this.notifications.buildUnsubscribeUrl === 'function') {
      const link = this.notifications.buildUnsubscribeUrl(email);
      if (link) return link;
    }
    const base = (
      this.config?.get<string>('APP_URL', 'https://infaq.ng') ?? 'https://infaq.ng'
    ).replace(/\/$/, '');
    return `${base}/donor/settings`;
  }

  async previewAudience(dto: PreviewAdminMessageAudienceDto) {
    if (dto.audience === AdminMessageAudience.CAMPAIGN_DONORS) {
      await this.assertCampaignExists(dto.campaignId);
    }

    const suppressed = await this.getSuppressedSet();
    const where = this.audienceFilter(dto, suppressed);
    const registeredCount = await this.prisma.user.count({ where });

    let guestCount = 0;
    if (
      dto.audience === AdminMessageAudience.DONORS ||
      dto.audience === AdminMessageAudience.CAMPAIGN_DONORS
    ) {
      guestCount = await this.countGuestDonorRecipients(
        dto.audience === AdminMessageAudience.CAMPAIGN_DONORS ? dto.campaignId : undefined,
      );
    }

    return {
      recipientCount: registeredCount + guestCount,
      registeredCount,
      guestCount,
    };
  }

  async send(adminId: string, dto: SendAdminMessageDto, clientInfo?: ClientInfo) {
    const subject = sanitizePlainText(dto.subject).trim();
    const isHtml = Boolean(dto.isHtml);
    const body = isHtml ? sanitizeHtml(dto.body).trim() : sanitizePlainText(dto.body).trim();
    const plainBodyLength = sanitizePlainText(body).trim().length;

    if (subject.length < 3 || plainBodyLength < 10) {
      throw new BadRequestException('Subject or message is empty after removing markup');
    }

    if (dto.audience === AdminMessageAudience.CAMPAIGN_DONORS) {
      await this.assertCampaignExists(dto.campaignId);
    }

    const ctaLabel = dto.ctaLabel ? sanitizePlainText(dto.ctaLabel).trim() : undefined;
    const ctaUrl = dto.ctaUrl?.trim();

    const suppressed = await this.getSuppressedSet();
    const where = this.audienceFilter(dto, suppressed);
    const registeredCount = await this.prisma.user.count({ where });

    if (dto.audience === AdminMessageAudience.SELECTED && registeredCount !== dto.userIds?.length) {
      throw new BadRequestException(
        'Some selected users do not exist, are deactivated, have unverified emails, or unsubscribed',
      );
    }

    const includesGuests =
      dto.audience === AdminMessageAudience.DONORS ||
      dto.audience === AdminMessageAudience.CAMPAIGN_DONORS;

    // SQL-deduplicated guest donors (excludes registered users & suppressed emails in Postgres)
    const guestRecipients = includesGuests
      ? await this.fetchGuestDonorRecipients(
          dto.audience === AdminMessageAudience.CAMPAIGN_DONORS ? dto.campaignId : undefined,
        )
      : [];

    const recipientCount = registeredCount + guestRecipients.length;
    if (recipientCount === 0) {
      throw new BadRequestException('No eligible recipients for this audience');
    }

    const record = await this.prisma.adminMessage.create({
      data: {
        subject,
        body,
        isHtml,
        ctaLabel: ctaLabel ?? null,
        ctaUrl: ctaUrl ?? null,
        audience: dto.audience,
        campaignId:
          dto.audience === AdminMessageAudience.CAMPAIGN_DONORS ? (dto.campaignId ?? null) : null,
        recipientCount,
        sentById: adminId,
      },
    });

    const sentEmails = new Set<string>();

    // Page through registered recipients by id so large audiences never load into memory at once.
    let cursor: string | undefined;
    let queued = 0;
    for (;;) {
      const users = await this.prisma.user.findMany({
        where,
        orderBy: { id: 'asc' },
        take: RECIPIENT_PAGE_SIZE,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
        select: { id: true, email: true, firstName: true },
      });
      if (users.length === 0) break;

      const jobs: EmailJob[] = [];
      for (const u of users) {
        const normalized = u.email.trim().toLowerCase();
        if (sentEmails.has(normalized) || suppressed.has(normalized)) continue;
        sentEmails.add(normalized);
        jobs.push({
          type: EmailJobType.ADMIN_MESSAGE,
          to: u.email,
          payload: {
            subject,
            body,
            isHtml,
            ...(ctaLabel && ctaUrl && { ctaLabel, ctaUrl }),
            unsubscribeUrl: this.buildUnsubscribeLink(u.email),
            name: u.firstName ?? '',
          },
        });
      }

      if (jobs.length > 0) {
        await this.notifications.enqueueEmailBatch(jobs);
        queued += jobs.length;
      }
      cursor = users[users.length - 1].id;
      if (users.length < RECIPIENT_PAGE_SIZE) break;
    }

    // Queue SQL-deduplicated guest donors in chunks
    if (guestRecipients.length > 0) {
      const remainingGuests = guestRecipients.filter((g) => {
        const key = g.email.trim().toLowerCase();
        return !sentEmails.has(key) && !suppressed.has(key);
      });
      for (let i = 0; i < remainingGuests.length; i += RECIPIENT_PAGE_SIZE) {
        const chunk = remainingGuests.slice(i, i + RECIPIENT_PAGE_SIZE);
        const jobs: EmailJob[] = chunk.map((g) => ({
          type: EmailJobType.ADMIN_MESSAGE,
          to: g.email,
          payload: {
            subject,
            body,
            isHtml,
            ...(ctaLabel && ctaUrl && { ctaLabel, ctaUrl }),
            unsubscribeUrl: this.buildUnsubscribeLink(g.email),
            name: g.firstName ?? '',
          },
        }));
        await this.notifications.enqueueEmailBatch(jobs);
        queued += jobs.length;
      }
    }

    this.logger.log(`Admin message sent: id=${record.id} audience=${dto.audience} n=${queued}`);

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_MESSAGE_SENT,
      targetType: 'AdminMessage',
      targetId: record.id,
      description: `Sent "${subject}" to ${recipientCount} recipient(s) (${dto.audience})`,
      metadata: {
        audience: dto.audience,
        campaignId: dto.campaignId,
        registeredCount,
        guestCount: guestRecipients.length,
        isHtml,
      },
      ...clientInfo,
    });

    return {
      id: record.id,
      audience: record.audience,
      recipientCount,
      registeredCount,
      guestCount: guestRecipients.length,
      message: `Email queued for ${recipientCount} recipient(s).`,
    };
  }

  async list(query: QueryAdminMessagesDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.adminMessage.findMany({
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          subject: true,
          audience: true,
          campaignId: true,
          isHtml: true,
          ctaLabel: true,
          ctaUrl: true,
          recipientCount: true,
          createdAt: true,
          sentBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        },
      }),
      this.prisma.adminMessage.count(),
    ]);

    return buildPaginatedResponse(items, total, page, limit);
  }

  async getOne(id: string) {
    const message = await this.prisma.adminMessage.findUnique({
      where: { id },
      include: {
        sentBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    if (!message) throw new NotFoundException('Message not found');
    return message;
  }

  private async getSuppressedSet(): Promise<Set<string>> {
    if (typeof this.notifications.getSuppressedEmailSet === 'function') {
      const set = await this.notifications.getSuppressedEmailSet();
      if (set) return set;
    }
    return new Set<string>();
  }

  private async assertCampaignExists(campaignId?: string): Promise<void> {
    if (!campaignId) {
      throw new BadRequestException('campaignId is required for CAMPAIGN_DONORS audience');
    }
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, deletedAt: null },
      select: { id: true },
    });
    if (!campaign) {
      throw new NotFoundException('Campaign not found');
    }
  }

  // Push guest donor counting into Postgres — never loads donation rows into Node heap.
  private async countGuestDonorRecipients(campaignId?: string): Promise<number> {
    const rows =
      (await this.prisma.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(DISTINCT LOWER(TRIM(d."donorEmail")))::bigint AS count
        FROM "Donation" d
        WHERE d.status = 'SUCCESSFUL'
          AND d."donorEmail" IS NOT NULL
          AND TRIM(d."donorEmail") <> ''
          ${campaignId ? Prisma.sql`AND d."campaignId" = ${campaignId}` : Prisma.empty}
          AND NOT EXISTS (
            SELECT 1 FROM "User" u
            WHERE LOWER(u.email) = LOWER(TRIM(d."donorEmail"))
              AND u."deletedAt" IS NULL
              AND u."emailVerified" IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM "EmailSuppression" s
            WHERE s.email = LOWER(TRIM(d."donorEmail"))
          )
      `) ?? [];
    return Number(rows[0]?.count ?? 0n);
  }

  // Push guest donor deduplication + suppression filtering into Postgres via DISTINCT ON.
  private async fetchGuestDonorRecipients(campaignId?: string): Promise<Recipient[]> {
    const rows =
      (await this.prisma.$queryRaw<{ email: string; firstName: string | null }[]>`
        SELECT DISTINCT ON (LOWER(TRIM(d."donorEmail")))
          TRIM(d."donorEmail") AS email,
          NULLIF(TRIM(d."donorName"), '') AS "firstName"
        FROM "Donation" d
        WHERE d.status = 'SUCCESSFUL'
          AND d."donorEmail" IS NOT NULL
          AND TRIM(d."donorEmail") <> ''
          ${campaignId ? Prisma.sql`AND d."campaignId" = ${campaignId}` : Prisma.empty}
          AND NOT EXISTS (
            SELECT 1 FROM "User" u
            WHERE LOWER(u.email) = LOWER(TRIM(d."donorEmail"))
              AND u."deletedAt" IS NULL
              AND u."emailVerified" IS NOT NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM "EmailSuppression" s
            WHERE s.email = LOWER(TRIM(d."donorEmail"))
          )
        ORDER BY LOWER(TRIM(d."donorEmail")), d."createdAt" DESC
      `) ?? [];
    return rows;
  }

  // Only active accounts with a verified, non-suppressed address are ever emailed.
  private audienceFilter(
    dto: Pick<SendAdminMessageDto, 'audience' | 'userIds' | 'campaignId'>,
    suppressed: Set<string>,
  ): Prisma.UserWhereInput {
    const base: Prisma.UserWhereInput = {
      deletedAt: null,
      emailVerified: { not: null },
      ...(suppressed.size > 0 && { email: { notIn: Array.from(suppressed) } }),
    };
    switch (dto.audience) {
      case AdminMessageAudience.SELECTED:
        return { ...base, id: { in: dto.userIds ?? [] } };
      case AdminMessageAudience.DONORS:
        return { ...base, donations: { some: { status: DonationStatus.SUCCESSFUL } } };
      case AdminMessageAudience.CAMPAIGN_DONORS:
        return {
          ...base,
          donations: {
            some: {
              campaignId: dto.campaignId,
              status: DonationStatus.SUCCESSFUL,
            },
          },
        };
      case AdminMessageAudience.CAMPAIGNERS:
        return { ...base, isCampaigner: true };
      case AdminMessageAudience.ALL_USERS:
      default:
        return base;
    }
  }
}
