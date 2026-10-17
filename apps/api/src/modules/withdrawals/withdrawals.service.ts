import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  WithdrawalStatus,
  CampaignStatus,
  NotificationType,
  PaymentGateway,
  Prisma,
} from '@prisma/client';
import { createId } from '@paralleldrive/cuid2';

import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaystackService } from '../payments/paystack.service';
import { decrypt } from '../../common/utils/crypto.util';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { formatKoboToNaira } from '../../common/utils/money.util';
import { EmailJobType, UserRole } from '@infaq/types';
import { KYC_MONTHLY_WITHDRAWAL_KOBO } from '../../common/constants/kyc.constants';
import {
  CreateWithdrawalDto,
  ApproveWithdrawalDto,
  RejectWithdrawalDto,
  MarkWithdrawalDisbursedDto,
} from './dto/withdrawal.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditCategory } from '@prisma/client';

// Withdrawals that count against a campaign's balance and the owner's monthly limit.
const COMMITTED_WITHDRAWAL_STATUSES: WithdrawalStatus[] = [
  WithdrawalStatus.PENDING,
  WithdrawalStatus.PROCESSING,
  WithdrawalStatus.APPROVED,
  WithdrawalStatus.DISBURSED,
];

@Injectable()
export class WithdrawalsService {
  private readonly logger = new Logger(WithdrawalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
    private readonly paystack: PaystackService,
    private readonly config: ConfigService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── Create withdrawal request ─────────────────────────────────────────────

  async create(adminId: string, dto: CreateWithdrawalDto, clientInfo?: ClientInfo) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: dto.campaignId, deletedAt: null },
      include: { bankDetails: true },
    });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (campaign.status === CampaignStatus.ARCHIVED) {
      throw new BadRequestException('Cannot withdraw from an archived campaign');
    }
    if (!campaign.bankDetails) {
      throw new BadRequestException('Campaign has no bank details on file');
    }

    // Enforce KYC tier monthly withdrawal limit against the campaign owner
    const owner = await this.prisma.user.findUnique({
      where: { id: campaign.createdById },
      select: { campaignerTier: true },
    });
    const monthlyLimit = KYC_MONTHLY_WITHDRAWAL_KOBO[owner!.campaignerTier];
    if (monthlyLimit === 0n) {
      throw new ForbiddenException(
        'The campaign owner must complete KYC verification before any withdrawal can be processed.',
      );
    }

    const amountKobo = BigInt(dto.amountKobo);

    // The limit and balance checks and the insert run in one transaction holding an advisory
    // lock on the campaign OWNER (the monthly limit spans all their campaigns). Without it, two
    // concurrent requests both read the same balance, both pass, and together over-withdraw.
    const withdrawal = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`withdrawal:${campaign.createdById}`}))`;

      const startOfMonth = new Date();
      startOfMonth.setDate(1);
      startOfMonth.setHours(0, 0, 0, 0);

      const monthlyTotal = await tx.withdrawal.aggregate({
        where: {
          campaign: { createdById: campaign.createdById },
          status: { in: COMMITTED_WITHDRAWAL_STATUSES },
          createdAt: { gte: startOfMonth },
        },
        _sum: { amountKobo: true },
      });
      const alreadyWithdrawn = monthlyTotal._sum.amountKobo ?? 0n;

      if (alreadyWithdrawn + amountKobo > monthlyLimit) {
        throw new ForbiddenException(
          `Monthly withdrawal limit for this campaign owner's tier: ₦${formatKoboToNaira(monthlyLimit)}. ` +
            `Already withdrawn this month: ₦${formatKoboToNaira(alreadyWithdrawn)}. ` +
            `Remaining: ₦${formatKoboToNaira(monthlyLimit - alreadyWithdrawn)}.`,
        );
      }

      // Available balance = total raised - committed withdrawals
      const available = await this.getAvailableBalance(dto.campaignId, tx);
      if (amountKobo > available) {
        throw new BadRequestException(
          `Insufficient balance. Available: ₦${formatKoboToNaira(available)}, Requested: ₦${formatKoboToNaira(amountKobo)}`,
        );
      }

      const w = await tx.withdrawal.create({
        data: {
          campaignId: dto.campaignId,
          requestedById: adminId,
          amountKobo,
          currency: 'NGN',
          status: WithdrawalStatus.PENDING,
          milestoneId: dto.milestoneId,
          notes: dto.notes,
        },
      });

      await tx.withdrawalAuditLog.create({
        data: {
          withdrawalId: w.id,
          actorId: adminId,
          action: 'CREATED',
          previousStatus: WithdrawalStatus.PENDING,
          newStatus: WithdrawalStatus.PENDING,
        },
      });

      await this.auditLogs.log(
        {
          actorId: adminId,
          category: AuditCategory.WITHDRAWAL,
          action: AUDIT_ACTIONS.WITHDRAWAL_CREATED,
          targetType: 'Withdrawal',
          targetId: w.id,
          description: `Requested withdrawal of ${formatKoboToNaira(amountKobo)} for campaign "${campaign.title}"`,
          metadata: { amountKobo: amountKobo.toString(), campaignId: dto.campaignId },
          ...clientInfo,
        },
        tx,
      );

      return w;
    });

    // Notify SUPER_ADMIN
    const superAdmins = await this.prisma.user.findMany({
      where: { role: UserRole.SUPER_ADMIN, deletedAt: null },
    });

    await this.notifications.enqueueEmailBatch(
      superAdmins.map((sa) => ({
        type: EmailJobType.WITHDRAWAL_REQUESTED,
        to: sa.email,
        payload: {
          campaignTitle: campaign.title,
          amountFormatted: formatKoboToNaira(amountKobo),
          reviewUrl: `${this.config.get('APP_URL')}/admin/withdrawals/${withdrawal.id}`,
        },
      })),
    );

    return withdrawal;
  }

  // ── List withdrawals ──────────────────────────────────────────────────────

  async findAll(page = 1, limit = 20, status?: WithdrawalStatus) {
    const { skip, take } = paginate(page, limit);
    const where = { ...(status && { status }) };

    const [withdrawals, total] = await this.prisma.$transaction([
      this.prisma.withdrawal.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          campaign: { select: { id: true, title: true, slug: true } },
          auditLogs: { orderBy: { createdAt: 'asc' } },
        },
      }),
      this.prisma.withdrawal.count({ where }),
    ]);

    return buildPaginatedResponse(withdrawals, total, page, limit);
  }

  // ── Approve withdrawal ────────────────────────────────────────────────────

  async approve(
    withdrawalId: string,
    actorId: string,
    actorRole: UserRole,
    dto: ApproveWithdrawalDto,
    clientInfo?: ClientInfo,
  ) {
    const withdrawal = await this.prisma.withdrawal.findUnique({
      where: { id: withdrawalId },
      include: {
        campaign: {
          include: { bankDetails: true },
        },
      },
    });

    if (!withdrawal) throw new NotFoundException('Withdrawal not found');
    if (withdrawal.status !== WithdrawalStatus.PENDING) {
      throw new BadRequestException(`Cannot approve a withdrawal in ${withdrawal.status} status`);
    }

    const threshold = BigInt(this.config.get<number>('ADMIN_WITHDRAWAL_THRESHOLD_KOBO', 50000000));
    if (withdrawal.amountKobo > threshold && actorRole !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        `Withdrawals above ₦${formatKoboToNaira(threshold)} require SUPER_ADMIN approval`,
      );
    }

    if (!withdrawal.campaign.bankDetails) {
      throw new BadRequestException('Campaign has no bank details');
    }

    // Atomically claim the withdrawal before touching Paystack. This is a
    // conditional UPDATE ... WHERE status = 'PENDING': Postgres row-locks the
    // row for the first writer and re-checks the WHERE predicate for any
    // writer that was blocked behind it, so only one concurrent approve()
    // call (double-click, retry, two admins) can ever win the claim. Without
    // this, two callers could both pass the read-only check above and both
    // trigger a real Paystack transfer for the same withdrawal.
    const claim = await this.prisma.withdrawal.updateMany({
      where: { id: withdrawalId, status: WithdrawalStatus.PENDING },
      data: { status: WithdrawalStatus.PROCESSING },
    });
    if (claim.count === 0) {
      throw new BadRequestException(
        'This withdrawal is already being processed by another request.',
      );
    }

    // Subaccount campaigns: funds are held in the campaign's Paystack subaccount on a MANUAL
    // settlement schedule and can only be paid out by settling that subaccount. Approval used
    // to flip the schedule to 'auto' and never flip it back — after the first withdrawal every
    // later donation auto-settled to the campaigner, bypassing withdrawal approval and KYC
    // limits, and Paystack paid out the whole balance rather than the approved amount. Paystack
    // offers no API to settle a specific amount, so approval now only records the decision;
    // a SUPER_ADMIN settles in the Paystack dashboard and confirms it via markDisbursed().
    const requiresManualSettlement = Boolean(withdrawal.campaign.subaccountCode);
    let transferRef: string | null = null;

    try {
      if (!requiresManualSettlement) {
        // Legacy model: transfer directly from main Paystack balance.
        // Used for campaigns approved before subaccounts were introduced.
        const accountNumber = decrypt(
          withdrawal.campaign.bankDetails.accountNumber,
          this.config.getOrThrow('ENCRYPTION_KEY'),
        );

        const paystackBalance = await this.paystack.getBalance('NGN');
        if (paystackBalance < Number(withdrawal.amountKobo)) {
          this.logger.error(
            `Insufficient Paystack balance for withdrawal ${withdrawalId}: ` +
              `needed ${withdrawal.amountKobo} kobo, available ${paystackBalance} kobo`,
          );
          throw new BadRequestException(
            'Insufficient platform balance to process this withdrawal. Please contact the administrator.',
          );
        }

        const { recipientCode } = await this.paystack.createTransferRecipient({
          accountNumber,
          bankCode: withdrawal.campaign.bankDetails.bankCode,
          name: withdrawal.campaign.bankDetails.accountName,
        });

        const { transferCode } = await this.paystack.initiateTransfer({
          amount: Number(withdrawal.amountKobo),
          reference: `WD-${createId()}`,
          recipientCode,
          reason: `Withdrawal for campaign: ${withdrawal.campaign.title}`,
        });

        transferRef = transferCode;
      }
    } catch (err) {
      // Release the claim so the withdrawal isn't stuck in PROCESSING forever
      // and an admin can retry the approval.
      await this.prisma.withdrawal.updateMany({
        where: { id: withdrawalId, status: WithdrawalStatus.PROCESSING },
        data: { status: WithdrawalStatus.PENDING },
      });
      throw err;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const w = await tx.withdrawal.update({
        where: { id: withdrawalId },
        data: {
          status: WithdrawalStatus.APPROVED,
          approvedById: actorId,
          transferRef,
          notes: dto.notes,
        },
      });

      await tx.withdrawalAuditLog.create({
        data: {
          withdrawalId,
          actorId,
          action: 'APPROVED',
          previousStatus: WithdrawalStatus.PENDING,
          newStatus: WithdrawalStatus.APPROVED,
          notes: requiresManualSettlement
            ? [dto.notes, 'Awaiting manual subaccount settlement'].filter(Boolean).join(' — ')
            : dto.notes,
        },
      });

      await this.auditLogs.log(
        {
          actorId,
          actorRole: actorRole as UserRole,
          category: AuditCategory.WITHDRAWAL,
          action: AUDIT_ACTIONS.WITHDRAWAL_APPROVED,
          targetType: 'Withdrawal',
          targetId: withdrawalId,
          description: `Approved withdrawal of ${formatKoboToNaira(withdrawal.amountKobo)} for campaign "${withdrawal.campaign.title}"`,
          metadata: {
            amountKobo: withdrawal.amountKobo.toString(),
            transferRef,
            requiresManualSettlement,
            notes: dto.notes,
          },
          ...clientInfo,
        },
        tx,
      );

      return w;
    });

    // Notify campaign owner that their withdrawal has been approved
    await this.notifications.createNotification({
      userId: withdrawal.campaign.createdById,
      type: NotificationType.WITHDRAWAL_APPROVED,
      title: 'Withdrawal approved',
      body: `Your withdrawal of ${formatKoboToNaira(withdrawal.amountKobo)} for campaign "${withdrawal.campaign.title}" has been approved.`,
      metadata: { withdrawalId, campaignId: withdrawal.campaignId },
    });

    return updated;
  }

  // ── Confirm a manual (subaccount) settlement ──────────────────────────────
  // Closes the loop for subaccount withdrawals, which have no Paystack transfer webhook to
  // mark them DISBURSED. Called by a SUPER_ADMIN after settling the subaccount in Paystack,
  // with that settlement's reference so the ledger can be matched to the bank statement.

  async markDisbursed(
    withdrawalId: string,
    actorId: string,
    dto: MarkWithdrawalDisbursedDto,
    clientInfo?: ClientInfo,
  ) {
    const withdrawal = await this.prisma.withdrawal.findUnique({
      where: { id: withdrawalId },
      include: { campaign: { select: { id: true, title: true, createdById: true } } },
    });
    if (!withdrawal) throw new NotFoundException('Withdrawal not found');
    if (withdrawal.status !== WithdrawalStatus.APPROVED || withdrawal.transferRef) {
      throw new BadRequestException(
        'Only approved withdrawals awaiting manual settlement can be marked as disbursed',
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const claim = await tx.withdrawal.updateMany({
        where: { id: withdrawalId, status: WithdrawalStatus.APPROVED, transferRef: null },
        data: {
          status: WithdrawalStatus.DISBURSED,
          disbursedAt: new Date(),
          transferRef: dto.settlementReference,
        },
      });
      if (claim.count === 0) {
        throw new BadRequestException('This withdrawal is no longer awaiting settlement.');
      }

      await tx.withdrawalAuditLog.create({
        data: {
          withdrawalId,
          actorId,
          action: 'DISBURSED',
          previousStatus: WithdrawalStatus.APPROVED,
          newStatus: WithdrawalStatus.DISBURSED,
          notes: dto.notes,
        },
      });

      await this.auditLogs.log(
        {
          actorId,
          category: AuditCategory.WITHDRAWAL,
          action: AUDIT_ACTIONS.WITHDRAWAL_DISBURSED,
          targetType: 'Withdrawal',
          targetId: withdrawalId,
          description: `Confirmed manual settlement of ${formatKoboToNaira(withdrawal.amountKobo)} for campaign "${withdrawal.campaign.title}" (ref ${dto.settlementReference})`,
          metadata: {
            amountKobo: withdrawal.amountKobo.toString(),
            settlementReference: dto.settlementReference,
            notes: dto.notes,
          },
          ...clientInfo,
        },
        tx,
      );

      return tx.withdrawal.findUniqueOrThrow({ where: { id: withdrawalId } });
    });

    await this.notifications.createNotification({
      userId: withdrawal.campaign.createdById,
      type: NotificationType.WITHDRAWAL_APPROVED,
      title: 'Withdrawal paid out',
      body: `Your withdrawal of ${formatKoboToNaira(withdrawal.amountKobo)} for campaign "${withdrawal.campaign.title}" has been paid out to your campaign bank account.`,
      metadata: { withdrawalId, campaignId: withdrawal.campaignId },
    });

    return updated;
  }

  // ── Reject withdrawal ─────────────────────────────────────────────────────

  async reject(
    withdrawalId: string,
    actorId: string,
    dto: RejectWithdrawalDto,
    clientInfo?: ClientInfo,
  ) {
    const withdrawal = await this.prisma.withdrawal.findUnique({
      where: { id: withdrawalId },
      include: { campaign: { select: { title: true } } },
    });
    if (!withdrawal) throw new NotFoundException('Withdrawal not found');
    if (withdrawal.status !== WithdrawalStatus.PENDING) {
      throw new BadRequestException(`Cannot reject a withdrawal in ${withdrawal.status} status`);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      // Conditional update guards against a concurrent approve()/reject() call
      // racing this one: only the request that actually flips PENDING -> REJECTED
      // proceeds, so a withdrawal can't be rejected after it's already been
      // claimed for approval (or rejected twice).
      const claim = await tx.withdrawal.updateMany({
        where: { id: withdrawalId, status: WithdrawalStatus.PENDING },
        data: {
          status: WithdrawalStatus.REJECTED,
          rejectionReason: dto.rejectionReason,
        },
      });
      if (claim.count === 0) {
        throw new BadRequestException('This withdrawal is no longer pending.');
      }

      const w = await tx.withdrawal.findUniqueOrThrow({ where: { id: withdrawalId } });

      await tx.withdrawalAuditLog.create({
        data: {
          withdrawalId,
          actorId,
          action: 'REJECTED',
          previousStatus: WithdrawalStatus.PENDING,
          newStatus: WithdrawalStatus.REJECTED,
          notes: dto.rejectionReason,
        },
      });

      await this.auditLogs.log(
        {
          actorId,
          category: AuditCategory.WITHDRAWAL,
          action: AUDIT_ACTIONS.WITHDRAWAL_REJECTED,
          targetType: 'Withdrawal',
          targetId: withdrawalId,
          description: `Rejected withdrawal of ${formatKoboToNaira(withdrawal.amountKobo)} for campaign "${withdrawal.campaign.title}": ${dto.rejectionReason}`,
          metadata: {
            amountKobo: withdrawal.amountKobo.toString(),
            rejectionReason: dto.rejectionReason,
          },
          ...clientInfo,
        },
        tx,
      );

      return w;
    });

    // Notify the requesting admin
    const requester = await this.prisma.user.findUnique({
      where: { id: withdrawal.requestedById },
    });
    if (requester) {
      await this.notifications.enqueueEmail({
        type: EmailJobType.WITHDRAWAL_REJECTED,
        to: requester.email,
        payload: {
          amount: formatKoboToNaira(withdrawal.amountKobo),
          reason: dto.rejectionReason,
        },
      });
    }

    // Notify campaign owner about the rejection
    const campaign = await this.prisma.campaign.findUnique({
      where: { id: withdrawal.campaignId },
      select: { title: true, createdById: true },
    });
    if (campaign) {
      await this.notifications.createNotification({
        userId: campaign.createdById,
        type: NotificationType.WITHDRAWAL_REJECTED,
        title: 'Withdrawal not approved',
        body: `A withdrawal of ${formatKoboToNaira(withdrawal.amountKobo)} for your campaign "${campaign.title}" was rejected. Reason: ${dto.rejectionReason}`,
        metadata: { withdrawalId, campaignId: withdrawal.campaignId },
      });
    }

    return updated;
  }

  // ── Withdrawal audit trail ───────────────────────────────────────────────

  async getAuditLog(withdrawalId: string) {
    const withdrawal = await this.prisma.withdrawal.findUnique({ where: { id: withdrawalId } });
    if (!withdrawal) throw new NotFoundException('Withdrawal not found');

    return this.prisma.withdrawalAuditLog.findMany({
      where: { withdrawalId },
      orderBy: { createdAt: 'asc' },
    });
  }

  // ── Available balance ─────────────────────────────────────────────────────

  private async getAvailableBalance(
    campaignId: string,
    tx: Prisma.TransactionClient,
  ): Promise<bigint> {
    const [raised, disbursed] = await Promise.all([
      // Manual admin adjustments (PaymentGateway.MANUAL) are excluded — they don't represent
      // real money in Infaq's Paystack account, so they can't be withdrawn.
      tx.donation.aggregate({
        where: { campaignId, status: 'SUCCESSFUL', paymentGateway: PaymentGateway.PAYSTACK },
        _sum: { netAmountKobo: true },
      }),
      tx.withdrawal.aggregate({
        where: { campaignId, status: { in: COMMITTED_WITHDRAWAL_STATUSES } },
        _sum: { amountKobo: true },
      }),
    ]);

    const totalRaised = raised._sum.netAmountKobo ?? 0n;
    const totalDisbursed = disbursed._sum.amountKobo ?? 0n;
    return totalRaised - totalDisbursed;
  }
}
