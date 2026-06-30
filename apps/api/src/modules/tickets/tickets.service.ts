import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { TicketStatus, TicketCategory } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { CreateTicketDto, ResolveTicketDto } from './dto/ticket.dto';

@Injectable()
export class TicketsService {
  private readonly logger = new Logger(TicketsService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ── User: raise a ticket ──────────────────────────────────────────────────

  async create(userId: string, dto: CreateTicketDto) {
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

    const ticket = await this.prisma.supportTicket.create({
      data: {
        userId,
        category: dto.category,
        subject: dto.subject,
        description: dto.description,
        donationId: dto.donationId ?? null,
      },
    });

    this.logger.log(`Ticket created: id=${ticket.id} userId=${userId} category=${dto.category}`);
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

  async markInReview(ticketId: string, adminId: string) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException('Ticket not found');
    if (ticket.status !== TicketStatus.OPEN) {
      throw new BadRequestException(`Cannot review a ticket with status ${ticket.status}`);
    }

    return this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: { status: TicketStatus.IN_REVIEW, resolvedById: adminId },
    });
  }

  // ── Admin: resolve ────────────────────────────────────────────────────────

  async resolve(ticketId: string, adminId: string, dto: ResolveTicketDto) {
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
    return updated;
  }

  // ── Admin: close ──────────────────────────────────────────────────────────

  async close(ticketId: string, adminId: string) {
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
    return updated;
  }
}
