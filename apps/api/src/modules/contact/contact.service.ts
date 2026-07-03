import { Injectable, NotFoundException, BadRequestException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ContactMessageStatus, AuditCategory } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { EmailJobType, UserRole } from '@infaq/types';
import { CreateContactDto, ReplyContactDto } from './dto/contact.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── Public: submit contact form ───────────────────────────────────────────

  async submit(dto: CreateContactDto, clientInfo?: ClientInfo) {
    const message = await this.prisma.contactMessage.create({
      data: {
        name: dto.name,
        email: dto.email,
        subject: sanitizePlainText(dto.subject),
        message: sanitizePlainText(dto.message),
      },
    });

    // Email every admin and super-admin
    const admins = await this.prisma.user.findMany({
      where: {
        role: { in: [UserRole.ADMIN as any, UserRole.SUPER_ADMIN as any] },
        deletedAt: null,
      },
      select: { email: true },
    });

    const dashboardUrl = `${this.config.get('APP_URL')}/admin/contact/${message.id}`;

    await this.notifications.enqueueEmailBatch(
      admins.map((admin) => ({
        type: EmailJobType.CONTACT_RECEIVED,
        to: admin.email,
        payload: {
          senderName: dto.name,
          senderEmail: dto.email,
          subject: dto.subject,
          message: dto.message,
          dashboardUrl,
        },
      })),
    );

    this.logger.log(`Contact message submitted: id=${message.id} from=${dto.email}`);

    await this.auditLogs.log({
      actorEmail: dto.email,
      category: AuditCategory.CONTACT,
      action: AUDIT_ACTIONS.CONTACT_MESSAGE_SUBMITTED,
      targetType: 'ContactMessage',
      targetId: message.id,
      description: `Contact form submitted by ${dto.name} <${dto.email}>: "${dto.subject}"`,
      ...clientInfo,
    });

    return { id: message.id, message: 'Your message has been sent. We will get back to you soon.' };
  }

  // ── Admin: list messages ──────────────────────────────────────────────────

  async listAll(page: number, limit: number, status?: ContactMessageStatus) {
    const { skip, take } = paginate(page, limit);
    const where = { ...(status && { status }) };

    const [messages, total] = await this.prisma.$transaction([
      this.prisma.contactMessage.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          name: true,
          email: true,
          subject: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.contactMessage.count({ where }),
    ]);

    return buildPaginatedResponse(messages, total, page, limit);
  }

  // ── Admin: get single message ─────────────────────────────────────────────

  async getOne(id: string) {
    const message = await this.prisma.contactMessage.findUnique({
      where: { id },
      include: {
        repliedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    if (!message) throw new NotFoundException('Contact message not found');

    // Auto-mark as READ when admin opens it
    if (message.status === ContactMessageStatus.UNREAD) {
      await this.prisma.contactMessage.update({
        where: { id },
        data: { status: ContactMessageStatus.READ },
      });
      message.status = ContactMessageStatus.READ;
    }

    return message;
  }

  // ── Admin: reply ──────────────────────────────────────────────────────────

  async reply(id: string, adminId: string, dto: ReplyContactDto, clientInfo?: ClientInfo) {
    const message = await this.prisma.contactMessage.findUnique({ where: { id } });
    if (!message) throw new NotFoundException('Contact message not found');
    if (message.status === ContactMessageStatus.REPLIED) {
      throw new BadRequestException('This message has already been replied to');
    }

    const updated = await this.prisma.contactMessage.update({
      where: { id },
      data: {
        status: ContactMessageStatus.REPLIED,
        replyMessage: dto.replyMessage,
        repliedById: adminId,
        repliedAt: new Date(),
      },
    });

    // Send reply email to the original sender
    await this.notifications.enqueueEmail({
      type: EmailJobType.CONTACT_REPLY,
      to: message.email,
      payload: {
        name: message.name,
        subject: message.subject,
        replyMessage: dto.replyMessage,
      },
    });

    this.logger.log(`Contact message replied: id=${id} adminId=${adminId}`);

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.CONTACT,
      action: AUDIT_ACTIONS.CONTACT_MESSAGE_REPLIED,
      targetType: 'ContactMessage',
      targetId: id,
      description: `Replied to contact message from ${message.email}: "${message.subject}"`,
      ...clientInfo,
    });

    return updated;
  }

  // ── Admin: unread count ───────────────────────────────────────────────────

  async getUnreadCount() {
    const count = await this.prisma.contactMessage.count({
      where: { status: ContactMessageStatus.UNREAD },
    });
    return { count };
  }
}
