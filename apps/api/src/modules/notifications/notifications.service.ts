import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { NotificationPrefType, NotificationType, Prisma, AuditCategory } from '@prisma/client';
import { EmailJob, EmailJobType } from '@infaq/types';

import { QUEUE_NAMES } from '../queue/queue.constants';
import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import {
  buildUnsubscribeUrl,
  verifyUnsubscribeToken,
} from '../../common/utils/unsubscribe-token.util';
import { UpdateNotificationPreferencesDto } from './dto/update-preferences.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

const HIGH_PRIORITY = 1;
const NORMAL_PRIORITY = 5;

const HIGH_PRIORITY_TYPES = new Set([
  EmailJobType.DONATION_RECEIPT,
  EmailJobType.CAMPAIGN_SUBMITTED,
  EmailJobType.CAMPAIGN_APPROVED,
  EmailJobType.CAMPAIGN_REJECTED,
  EmailJobType.CAMPAIGN_RESUBMITTED,
  EmailJobType.RECURRING_CONFIRMED,
  EmailJobType.EMAIL_VERIFICATION,
  EmailJobType.PASSWORD_RESET,
  EmailJobType.WITHDRAWAL_REQUESTED,
  EmailJobType.CAMPAIGN_TARGET_REACHED,
  EmailJobType.CAMPAIGN_CLOSED,
  EmailJobType.TRANSFER_FAILED,
]);

// Global defaults returned when the user has no explicit preference row
const ALL_PREF_TYPES = Object.values(NotificationPrefType);

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectQueue(QUEUE_NAMES.EMAIL) private readonly emailQueue: Queue<EmailJob>,
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  private get unsubscribeSecret(): string {
    return (
      this.config?.get<string>('JWT_SECRET') ??
      this.config?.get<string>('ENCRYPTION_KEY') ??
      'infaq-unsubscribe-fallback-secret'
    );
  }

  private get apiUrl(): string {
    return (
      this.config?.get<string>('API_URL') ??
      this.config?.get<string>('APP_URL') ??
      'https://api.infaq.ng'
    );
  }

  buildUnsubscribeUrl(email: string): string {
    return buildUnsubscribeUrl(this.apiUrl, email, this.unsubscribeSecret);
  }

  async unsubscribeByToken(token: string): Promise<{ email: string; unsubscribed: boolean }> {
    const email = verifyUnsubscribeToken(token, this.unsubscribeSecret);
    if (!email) {
      throw new BadRequestException('Invalid or expired unsubscribe link');
    }

    await this.prisma.emailSuppression.upsert({
      where: { email },
      create: { email, reason: 'UNSUBSCRIBED' },
      update: { reason: 'UNSUBSCRIBED' },
    });

    return { email, unsubscribed: true };
  }

  async getSuppressedEmailSet(emails?: string[]): Promise<Set<string>> {
    const rows =
      (await this.prisma.emailSuppression?.findMany?.({
        ...(emails?.length
          ? { where: { email: { in: emails.map((e) => e.trim().toLowerCase()) } } }
          : {}),
        select: { email: true },
      })) ?? [];
    return new Set(rows.map((r) => r.email.trim().toLowerCase()));
  }

  // ── Email (queue) ─────────────────────────────────────────────────────────

  async enqueueEmail(job: EmailJob): Promise<void> {
    const priority = HIGH_PRIORITY_TYPES.has(job.type) ? HIGH_PRIORITY : NORMAL_PRIORITY;

    try {
      await this.emailQueue.add(job.type, job, { priority });
      this.logger.debug(`Enqueued email: ${job.type} → ${job.to}`);
    } catch (err) {
      this.logger.error(`Failed to enqueue email ${job.type}:`, (err as Error).message);
      // Email failures must NOT block the calling flow
    }
  }

  async enqueueEmailBatch(jobs: EmailJob[]): Promise<void> {
    const bulk = jobs.map((job) => ({
      name: job.type,
      data: job,
      opts: {
        priority: HIGH_PRIORITY_TYPES.has(job.type) ? HIGH_PRIORITY : NORMAL_PRIORITY,
      },
    }));

    try {
      await this.emailQueue.addBulk(bulk);
    } catch (err) {
      this.logger.error('Failed to enqueue email batch:', (err as Error).message);
    }
  }

  // ── In-app notifications ──────────────────────────────────────────────────

  async createNotification(data: {
    userId: string;
    type: NotificationType;
    title: string;
    body: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    try {
      await this.prisma.notification.create({
        data: {
          userId: data.userId,
          type: data.type,
          title: data.title,
          body: data.body,
          metadata: data.metadata as Prisma.InputJsonValue | undefined,
        },
      });
    } catch (err) {
      // In-app notification failures must NOT block the calling flow
      this.logger.error(
        `Failed to create notification [${data.type}] for user ${data.userId}:`,
        (err as Error).message,
      );
    }
  }

  async getMyNotifications(userId: string, page: number, limit: number, unreadOnly: boolean) {
    const { skip, take } = paginate(page, limit);

    const where = { userId, ...(unreadOnly && { isRead: false }) };

    const [notifications, total] = await this.prisma.$transaction([
      this.prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.notification.count({ where }),
    ]);

    return buildPaginatedResponse(notifications, total, page, limit);
  }

  async getUnreadCount(userId: string): Promise<{ count: number }> {
    const count = await this.prisma.notification.count({
      where: { userId, isRead: false },
    });
    return { count };
  }

  async markAsRead(userId: string, id: string): Promise<void> {
    const notification = await this.prisma.notification.findUnique({ where: { id } });
    if (!notification || notification.userId !== userId) {
      throw new NotFoundException('Notification not found');
    }

    if (!notification.isRead) {
      await this.prisma.notification.update({
        where: { id },
        data: { isRead: true, readAt: new Date() },
      });
    }
  }

  async markAllAsRead(userId: string): Promise<{ updated: number }> {
    const result = await this.prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return { updated: result.count };
  }

  async deleteNotification(userId: string, id: string): Promise<void> {
    const notification = await this.prisma.notification.findUnique({ where: { id } });
    if (!notification || notification.userId !== userId) {
      throw new NotFoundException('Notification not found');
    }
    await this.prisma.notification.delete({ where: { id } });
  }

  // ── Notification preferences ──────────────────────────────────────────────

  async getPreferences(userId: string) {
    const stored = await this.prisma.notificationPreference.findMany({
      where: { userId, campaignId: null },
      select: { type: true, enabled: true },
    });

    const storedMap = new Map(stored.map((p) => [p.type, p.enabled]));

    // Return all preference types with defaults for any not yet persisted
    return ALL_PREF_TYPES.map((type) => ({
      type,
      enabled: storedMap.get(type) ?? true,
    }));
  }

  async upsertPreferences(
    userId: string,
    dto: UpdateNotificationPreferencesDto,
    clientInfo?: ClientInfo,
  ) {
    // Prisma compound unique keys don't support null fields in where clauses;
    // use findFirst-then-update/create for global preferences (campaignId = null).
    for (const { type, enabled } of dto.preferences) {
      const existing = await this.prisma.notificationPreference.findFirst({
        where: { userId, campaignId: null, type },
      });

      if (existing) {
        await this.prisma.notificationPreference.update({
          where: { id: existing.id },
          data: { enabled },
        });
      } else {
        await this.prisma.notificationPreference.create({
          data: { userId, campaignId: null, type, enabled },
        });
      }
    }

    await this.auditLogs.log({
      actorId: userId,
      category: AuditCategory.NOTIFICATION,
      action: AUDIT_ACTIONS.NOTIFICATION_PREFERENCES_UPDATED,
      description: `Updated notification preferences`,
      metadata: { preferences: dto.preferences },
      ...clientInfo,
    });

    return this.getPreferences(userId);
  }
}
