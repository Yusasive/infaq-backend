import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common';
import { AdminMessageAudience, AuditCategory, Prisma } from '@prisma/client';
import { EmailJob, EmailJobType } from '@infaq/types';

import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { QueryAdminMessagesDto, SendAdminMessageDto } from './dto/admin-message.dto';

const RECIPIENT_PAGE_SIZE = 1000;

type Recipient = { email: string; firstName: string | null };

@Injectable()
export class AdminMessagesService {
  private readonly logger = new Logger(AdminMessagesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  async send(adminId: string, dto: SendAdminMessageDto, clientInfo?: ClientInfo) {
    const subject = sanitizePlainText(dto.subject).trim();
    const body = sanitizePlainText(dto.body).trim();
    if (subject.length < 3 || body.length < 10) {
      throw new BadRequestException('Subject or message is empty after removing markup');
    }

    const where = this.audienceFilter(dto);
    const recipientCount = await this.prisma.user.count({ where });
    if (recipientCount === 0) {
      throw new BadRequestException('No eligible recipients for this audience');
    }
    if (dto.audience === AdminMessageAudience.SELECTED && recipientCount !== dto.userIds?.length) {
      throw new BadRequestException(
        'Some selected users do not exist, are deactivated, or have no verified email',
      );
    }

    const record = await this.prisma.adminMessage.create({
      data: { subject, body, audience: dto.audience, recipientCount, sentById: adminId },
    });

    // Page through recipients by id so large audiences never load into memory at once.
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

      const jobs: EmailJob[] = users.map((u: Recipient) => ({
        type: EmailJobType.ADMIN_MESSAGE,
        to: u.email,
        payload: { subject, body, name: u.firstName ?? '' },
      }));
      await this.notifications.enqueueEmailBatch(jobs);
      queued += users.length;
      cursor = users[users.length - 1].id;
      if (users.length < RECIPIENT_PAGE_SIZE) break;
    }

    this.logger.log(`Admin message sent: id=${record.id} audience=${dto.audience} n=${queued}`);

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.ADMIN,
      action: AUDIT_ACTIONS.ADMIN_MESSAGE_SENT,
      targetType: 'AdminMessage',
      targetId: record.id,
      description: `Sent "${subject}" to ${recipientCount} recipient(s) (${dto.audience})`,
      ...clientInfo,
    });

    return {
      id: record.id,
      audience: record.audience,
      recipientCount,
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

  // Only active accounts with a verified address are ever emailed.
  private audienceFilter(dto: SendAdminMessageDto): Prisma.UserWhereInput {
    const base: Prisma.UserWhereInput = { deletedAt: null, emailVerified: { not: null } };
    switch (dto.audience) {
      case AdminMessageAudience.SELECTED:
        return { ...base, id: { in: dto.userIds ?? [] } };
      case AdminMessageAudience.DONORS:
        return { ...base, donations: { some: {} } };
      case AdminMessageAudience.CAMPAIGNERS:
        return { ...base, isCampaigner: true };
      case AdminMessageAudience.ALL_USERS:
      default:
        return base;
    }
  }
}
