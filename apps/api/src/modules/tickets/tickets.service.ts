import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { TicketStatus, TicketCategory, AuditCategory } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { CreateTicketDto, ResolveTicketDto } from './dto/ticket.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

@Injectable()
export class TicketsService {
  private readonly logger = new Logger(TicketsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── User: raise a ticket ──────────────────────────────────────────────────

  async create(userId: string, dto: CreateTicketDto, clientInfo?: ClientInfo) {
    if (dto.category === TicketCategory.REFUND && !dto.donationId) {
      throw new BadRequestException('donationId is required for REFUND tickets');
    }

    if (dto.donationId) {
      const donation = await this.prisma.donation.findFirst({
        where: { id: dto.donationId, donorId: userId },
      });
      if (!donation) {
        throw new NotFoundException('Donation not found or does not belong to you');
      }
    }

    const subject = sanitizePlainText(dto.subject);
    const description = sanitizePlainText(dto.description);

    const ticket = await this.prisma.supportTicket.create({
      data: {
        userId,
        category: dto.category,
        subject,
        description,
        donationId: dto.donationId ?? null,
      },
    });

    this.logger.log(`Ticket created: id=${ticket.id} userId=${userId} category=${dto.category}`);

    await this.auditLogs.log({
      actorId: userId,
      category: AuditCategory.TICKET,
      action: AUDIT_ACTIONS.TICKET_CREATED,
      targetType: 'SupportTicket',
      targetId: ticket.id,
      description: `Raised a ${dto.category} ticket: "${subject}"`,
      metadata: { category: dto.category, donationId: dto.donationId },
      ...clientInfo,
    });

    return ticket;
  }

  // ── User: list own tickets ────────────────────────────────────────────────

  async getMyTickets(userId: string, page: number, limit: number) {
    const { skip, take } = paginate(page, limit);
    const where = { userId };

    const [tickets, total] = await this.prisma.$transaction([
      this.prisma.supportTicket.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: { donation: { select: { id: true, amountKobo: true, currency: true } } },
      }),
      this.prisma.supportTicket.count({ where }),
    ]);

    return buildPaginatedResponse(tickets, total, page, limit);
  }

  // ── User: get single own ticket ───────────────────────────────────────────

  async getMyTicket(userId: string, ticketId: string) {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: { donation: { select: { id: true, amountKobo: true, currency: true } } },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    if (ticket.userId !== userId) throw new ForbiddenException('Access denied');
    return ticket;
  }

  // ── Admin: list all tickets ───────────────────────────────────────────────

  async listAll(page: number, limit: number, status?: TicketStatus, category?: TicketCategory) {
    const { skip, take } = paginate(page, limit);
    const where = {
      ...(status && { status }),
      ...(category && { category }),
    };

    const [tickets, total] = await this.prisma.$transaction([
      this.prisma.supportTicket.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          user: { select: { id: true, email: true, firstName: true, lastName: true } },
          donation: { select: { id: true, amountKobo: true, currency: true } },
        },
      }),
      this.prisma.supportTicket.count({ where }),
    ]);

    return buildPaginatedResponse(tickets, total, page, limit);
  }

  // ── Admin: get single ticket ──────────────────────────────────────────────

  async getOne(ticketId: string) {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        user: { select: { id: true, email: true, firstName: true, lastName: true } },
        donation: {
          select: { id: true, amountKobo: true, currency: true, gatewayReference: true },
        },
        resolvedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    return ticket;
  }

  // ── Admin: mark in review ─────────────────────────────────────────────────

  async markInReview(ticketId: string, adminId: string, clientInfo?: ClientInfo) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException('Ticket not found');
    if (ticket.status !== TicketStatus.OPEN) {
      throw new BadRequestException(`Cannot review a ticket with status ${ticket.status}`);
    }

    const updated = await this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: { status: TicketStatus.IN_REVIEW, resolvedById: adminId },
    });

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.TICKET,
      action: AUDIT_ACTIONS.TICKET_IN_REVIEW,
      targetType: 'SupportTicket',
      targetId: ticketId,
      description: `Marked ticket "${ticket.subject}" as IN_REVIEW`,
      ...clientInfo,
    });

    return updated;
  }

  // ── Admin: resolve ────────────────────────────────────────────────────────

  async resolve(ticketId: string, adminId: string, dto: ResolveTicketDto, clientInfo?: ClientInfo) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException('Ticket not found');
    if (ticket.status === TicketStatus.RESOLVED || ticket.status === TicketStatus.CLOSED) {
      throw new BadRequestException(`Ticket is already ${ticket.status}`);
    }

    const updated = await this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: {
        status: TicketStatus.RESOLVED,
        resolution: dto.resolution,
        resolvedById: adminId,
        resolvedAt: new Date(),
      },
    });

    this.logger.log(`Ticket resolved: id=${ticketId} adminId=${adminId}`);

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.TICKET,
      action: AUDIT_ACTIONS.TICKET_RESOLVED,
      targetType: 'SupportTicket',
      targetId: ticketId,
      description: `Resolved ticket "${ticket.subject}": ${dto.resolution}`,
      metadata: { resolution: dto.resolution },
      ...clientInfo,
    });

    return updated;
  }

  // ── Admin: close ──────────────────────────────────────────────────────────

  async close(ticketId: string, adminId: string, clientInfo?: ClientInfo) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException('Ticket not found');
    if (ticket.status === TicketStatus.CLOSED) {
      throw new BadRequestException('Ticket is already closed');
    }

    const updated = await this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: { status: TicketStatus.CLOSED, resolvedById: adminId },
    });

    this.logger.log(`Ticket closed: id=${ticketId} adminId=${adminId}`);

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.TICKET,
      action: AUDIT_ACTIONS.TICKET_CLOSED,
      targetType: 'SupportTicket',
      targetId: ticketId,
      description: `Closed ticket "${ticket.subject}"`,
      ...clientInfo,
    });

    return updated;
  }
}
