import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AuditCategory, AuditStatus, Prisma, UserRole } from '@prisma/client';

import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { AuditAction } from './audit-log-actions.constant';
import { AuditLogQueryDto, AdminAuditLogQueryDto } from './dto/query-audit-log.dto';

export interface AuditLogEntry {
  actorId?: string | null;
  actorEmail?: string | null;
  actorRole?: UserRole | null;
  category: AuditCategory;
  action: AuditAction | string;
  status?: AuditStatus;
  targetType?: string;
  targetId?: string;
  description: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  requestId?: string;
}

const ACTOR_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
} satisfies Prisma.UserSelect;

@Injectable()
export class AuditLogsService {
  private readonly logger = new Logger(AuditLogsService.name);

  constructor(private readonly prisma: PrismaService) {}

  buildData(entry: AuditLogEntry): Prisma.AuditLogUncheckedCreateInput {
    return {
      actorId: entry.actorId ?? null,
      actorEmail: entry.actorEmail ?? null,
      actorRole: entry.actorRole ?? null,
      category: entry.category,
      action: entry.action,
      status: entry.status ?? AuditStatus.SUCCESS,
      targetType: entry.targetType,
      targetId: entry.targetId,
      description: entry.description,
      metadata: entry.metadata as Prisma.InputJsonValue | undefined,
      ipAddress: entry.ipAddress,
      userAgent: entry.userAgent,
      requestId: entry.requestId,
    };
  }

  // Standalone calls and calls inside callback-form `$transaction(async (tx) => ...)` blocks.
  // Pass `tx` when already inside a transaction so a failed audit write rolls back the
  // primary action too (matches the WithdrawalAuditLog/CampaignReviewLog precedent). Without
  // `tx`, a write failure is logged and swallowed so it never breaks the business action.
  async log(entry: AuditLogEntry, tx?: Prisma.TransactionClient): Promise<void> {
    const data = this.buildData(entry);
    if (tx) {
      await tx.auditLog.create({ data });
      return;
    }
    try {
      await this.prisma.auditLog.create({ data });
    } catch (err) {
      this.logger.warn(
        `Failed to write audit log (${entry.action}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async findMine(userId: string, query: AuditLogQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);
    const where = this.buildWhere({ ...query, actorId: userId });

    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
      this.prisma.auditLog.count({ where }),
    ]);

    return buildPaginatedResponse(items, total, page, limit);
  }

  async findAll(query: AdminAuditLogQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);
    const where = this.buildWhere(query);

    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: { actor: { select: ACTOR_SELECT } },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    return buildPaginatedResponse(items, total, page, limit);
  }

  async findOne(id: string) {
    const log = await this.prisma.auditLog.findUnique({
      where: { id },
      include: { actor: { select: ACTOR_SELECT } },
    });
    if (!log) throw new NotFoundException('Audit log not found');
    return log;
  }

  private buildWhere(
    query: AdminAuditLogQueryDto & { actorId?: string },
  ): Prisma.AuditLogWhereInput {
    return {
      ...(query.actorId && { actorId: query.actorId }),
      ...(query.category && { category: query.category }),
      ...(query.action && { action: query.action }),
      ...(query.status && { status: query.status }),
      ...(query.targetType && { targetType: query.targetType }),
      ...(query.targetId && { targetId: query.targetId }),
      ...((query.dateFrom || query.dateTo) && {
        createdAt: {
          ...(query.dateFrom && { gte: new Date(query.dateFrom) }),
          ...(query.dateTo && { lte: new Date(query.dateTo) }),
        },
      }),
    };
  }
}
