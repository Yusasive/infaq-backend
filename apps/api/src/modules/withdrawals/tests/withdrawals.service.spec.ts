import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WithdrawalStatus, UserRole as PrismaUserRole } from '@prisma/client';

import { WithdrawalsService } from '../withdrawals.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const WITHDRAWAL_ID = 'wd_race_001';
const ACTOR_ID = 'admin_actor_001';

function makePendingWithdrawal(overrides: Record<string, any> = {}) {
  return {
    id: WITHDRAWAL_ID,
    campaignId: 'cmp_abc123',
    amountKobo: 100_000n,
    status: WithdrawalStatus.PENDING,
    requestedById: 'admin_requester',
    campaign: {
      id: 'cmp_abc123',
      title: 'Test Campaign',
      createdById: 'owner_001',
      subaccountCode: 'ACCT_sub_123', // subaccount path avoids decrypt()/transfer mocking
      bankDetails: { accountNumber: 'enc', bankCode: '044', accountName: 'Test' },
    },
    ...overrides,
  } as any;
}

describe('WithdrawalsService concurrency guards', () => {
  let service: WithdrawalsService;
  let prisma: DeepMockProxy<PrismaService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    // Interactive $transaction: just invoke the callback with the mocked client.
    (prisma.$transaction as any).mockImplementation((cb: any) =>
      typeof cb === 'function' ? cb(prisma) : Promise.resolve(cb),
    );

    const config = mockDeep<ConfigService>();
    (config.get as any).mockImplementation((_key: string, def?: any) => def);
    (config.getOrThrow as any).mockReturnValue('test-encryption-key');

    service = new WithdrawalsService(
      prisma as any,
      mockDeep<RedisService>(),
      mockDeep<NotificationsService>(),
      mockDeep<PaystackService>(),
      config,
      mockDeep<AuditLogsService>(),
    );
  });

  // ── Double-approval race ────────────────────────────────────────────────

  describe('approve() — atomic claim', () => {
    it('claims the withdrawal via a conditional updateMany before calling Paystack', async () => {
      const withdrawal = makePendingWithdrawal();
      prisma.withdrawal.findUnique.mockResolvedValue(withdrawal);
      (prisma.withdrawal.updateMany as any).mockResolvedValue({ count: 1 });
      prisma.withdrawal.update.mockResolvedValue({
        ...withdrawal,
        status: WithdrawalStatus.APPROVED,
      });

      await service.approve(WITHDRAWAL_ID, ACTOR_ID, PrismaUserRole.SUPER_ADMIN, {});

      expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith({
        where: { id: WITHDRAWAL_ID, status: WithdrawalStatus.PENDING },
        data: { status: WithdrawalStatus.PROCESSING },
      });
    });

    it('rejects a second concurrent approve() once the first has claimed the row', async () => {
      const withdrawal = makePendingWithdrawal();
      prisma.withdrawal.findUnique.mockResolvedValue(withdrawal);
      // Simulates the row already having been claimed by a concurrent request:
      // the conditional UPDATE ... WHERE status = 'PENDING' matches 0 rows.
      (prisma.withdrawal.updateMany as any).mockResolvedValue({ count: 0 });

      await expect(
        service.approve(WITHDRAWAL_ID, ACTOR_ID, PrismaUserRole.SUPER_ADMIN, {}),
      ).rejects.toThrow(BadRequestException);
    });

    it('never calls Paystack when the claim fails', async () => {
      const withdrawal = makePendingWithdrawal();
      prisma.withdrawal.findUnique.mockResolvedValue(withdrawal);
      (prisma.withdrawal.updateMany as any).mockResolvedValue({ count: 0 });

      const paystack = mockDeep<PaystackService>();
      const config = mockDeep<ConfigService>();
      (config.get as any).mockImplementation((_key: string, def?: any) => def);

      const svc = new WithdrawalsService(
        prisma as any,
        mockDeep<RedisService>(),
        mockDeep<NotificationsService>(),
        paystack,
        config,
        mockDeep<AuditLogsService>(),
      );

      await expect(
        svc.approve(WITHDRAWAL_ID, ACTOR_ID, PrismaUserRole.SUPER_ADMIN, {}),
      ).rejects.toThrow(BadRequestException);

      expect(paystack.updateSubaccount).not.toHaveBeenCalled();
      expect(paystack.initiateTransfer).not.toHaveBeenCalled();
    });

    it('releases the claim back to PENDING if the Paystack call fails', async () => {
      const withdrawal = makePendingWithdrawal();
      prisma.withdrawal.findUnique.mockResolvedValue(withdrawal);
      (prisma.withdrawal.updateMany as any).mockResolvedValue({ count: 1 });

      const paystack = mockDeep<PaystackService>();
      (paystack.updateSubaccount as any).mockRejectedValue(new Error('Paystack down'));

      const config = mockDeep<ConfigService>();
      (config.get as any).mockImplementation((_key: string, def?: any) => def);

      const svc = new WithdrawalsService(
        prisma as any,
        mockDeep<RedisService>(),
        mockDeep<NotificationsService>(),
        paystack,
        config,
        mockDeep<AuditLogsService>(),
      );

      await expect(
        svc.approve(WITHDRAWAL_ID, ACTOR_ID, PrismaUserRole.SUPER_ADMIN, {}),
      ).rejects.toThrow('Paystack down');

      expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith({
        where: { id: WITHDRAWAL_ID, status: WithdrawalStatus.PROCESSING },
        data: { status: WithdrawalStatus.PENDING },
      });
    });

    it('does not finalize to APPROVED when the Paystack call fails', async () => {
      const withdrawal = makePendingWithdrawal();
      prisma.withdrawal.findUnique.mockResolvedValue(withdrawal);
      (prisma.withdrawal.updateMany as any).mockResolvedValue({ count: 1 });

      const paystack = mockDeep<PaystackService>();
      (paystack.updateSubaccount as any).mockRejectedValue(new Error('Paystack down'));

      const config = mockDeep<ConfigService>();
      (config.get as any).mockImplementation((_key: string, def?: any) => def);

      const svc = new WithdrawalsService(
        prisma as any,
        mockDeep<RedisService>(),
        mockDeep<NotificationsService>(),
        paystack,
        config,
        mockDeep<AuditLogsService>(),
      );

      await expect(
        svc.approve(WITHDRAWAL_ID, ACTOR_ID, PrismaUserRole.SUPER_ADMIN, {}),
      ).rejects.toThrow();

      expect(prisma.withdrawal.update).not.toHaveBeenCalled();
    });
  });

  // ── Reject race / approve-vs-reject race ────────────────────────────────

  describe('reject() — atomic claim', () => {
    it('rejects when the conditional updateMany matches 0 rows (already claimed/finalized)', async () => {
      const withdrawal = makePendingWithdrawal();
      prisma.withdrawal.findUnique.mockResolvedValue(withdrawal);
      (prisma.withdrawal.updateMany as any).mockResolvedValue({ count: 0 });

      await expect(
        service.reject(WITHDRAWAL_ID, ACTOR_ID, {
          rejectionReason: 'Duplicate request detected during review',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('succeeds and writes REJECTED when the claim succeeds', async () => {
      const withdrawal = makePendingWithdrawal();
      prisma.withdrawal.findUnique.mockResolvedValue(withdrawal);
      (prisma.withdrawal.updateMany as any).mockResolvedValue({ count: 1 });
      prisma.withdrawal.findUniqueOrThrow.mockResolvedValue({
        ...withdrawal,
        status: WithdrawalStatus.REJECTED,
      });

      const result = await service.reject(WITHDRAWAL_ID, ACTOR_ID, {
        rejectionReason: 'Bank details could not be verified',
      });

      expect(result.status).toBe(WithdrawalStatus.REJECTED);
      expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith({
        where: { id: WITHDRAWAL_ID, status: WithdrawalStatus.PENDING },
        data: {
          status: WithdrawalStatus.REJECTED,
          rejectionReason: 'Bank details could not be verified',
        },
      });
    });
  });
});
