import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WithdrawalStatus, CampaignStatus, NotificationType, PaymentGateway } from '@prisma/client';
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
} from './dto/withdrawal.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditCategory } from '@prisma/client';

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

    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const monthlyTotal = await this.prisma.withdrawal.aggregate({
      where: {
        campaign: { createdById: campaign.createdById },
        status: {
          in: [
            WithdrawalStatus.PENDING,
            WithdrawalStatus.PROCESSING,
            WithdrawalStatus.APPROVED,
            WithdrawalStatus.DISBURSED,
          ],
        },
        createdAt: { gte: startOfMonth },
      },
      _sum: { amountKobo: true },
    });
    const alreadyWithdrawn = monthlyTotal._sum.amountKobo ?? 0n;
    const requestedKobo = BigInt(dto.amountKobo);

    if (alreadyWithdrawn + requestedKobo > monthlyLimit) {
      throw new ForbiddenException(
        `Monthly withdrawal limit for this campaign owner's tier: ₦${formatKoboToNaira(monthlyLimit)}. ` +
          `Already withdrawn this month: ₦${formatKoboToNaira(alreadyWithdrawn)}. ` +
          `Remaining: ₦${formatKoboToNaira(monthlyLimit - alreadyWithdrawn)}.`,
      );
    }

    // Check available balance (total raised - total disbursed/approved withdrawals)
    const available = await this.getAvailableBalance(dto.campaignId);
    const amountKobo = BigInt(dto.amountKobo);

    if (amountKobo > available) {
      throw new BadRequestException(
        `Insufficient balance. Available: ₦${formatKoboToNaira(available)}, Requested: ₦${formatKoboToNaira(amountKobo)}`,
      );
    }

    const withdrawal = await this.prisma.$transaction(async (tx) => {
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

    let transferRef: string;

    try {
      if (withdrawal.campaign.subaccountCode) {
        // Subaccount model: trigger settlement by switching the subaccount from manual
        // to auto settlement schedule. Paystack will disburse the accumulated balance
        // to the campaign's registered bank account on the next settlement cycle (T+1).
        await this.paystack.updateSubaccount(withdrawal.campaign.subaccountCode, {
          settlementSchedule: 'auto',
        });
        transferRef = `SA-${withdrawal.campaign.subaccountCode}`;
        this.logger.log(
          `Settlement triggered for campaign ${withdrawal.campaign.id} ` +
            `via subaccount ${withdrawal.campaign.subaccountCode}`,
        );
      } else {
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
          notes: dto.notes,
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
          metadata: { amountKobo: withdrawal.amountKobo.toString(), transferRef, notes: dto.notes },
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

  private async getAvailableBalance(campaignId: string): Promise<bigint> {
    const [raised, disbursed] = await this.prisma.$transaction([
      // Manual admin adjustments (PaymentGateway.MANUAL) are excluded — they don't represent
      // real money in Infaq's Paystack account, so they can't be withdrawn.
      this.prisma.donation.aggregate({
        where: { campaignId, status: 'SUCCESSFUL', paymentGateway: PaymentGateway.PAYSTACK },
        _sum: { netAmountKobo: true },
      }),
      this.prisma.withdrawal.aggregate({
        where: {
          campaignId,
          status: {
            in: [
              WithdrawalStatus.PENDING,
              WithdrawalStatus.PROCESSING,
              WithdrawalStatus.APPROVED,
              WithdrawalStatus.DISBURSED,
            ],
          },
        },
        _sum: { amountKobo: true },
      }),
    ]);

    const totalRaised = raised._sum.netAmountKobo ?? 0n;
    const totalDisbursed = disbursed._sum.amountKobo ?? 0n;
    return totalRaised - totalDisbursed;
  }
}
