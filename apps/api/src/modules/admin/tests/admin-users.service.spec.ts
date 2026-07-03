import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@infaq/types';

import { AdminService } from '../admin.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';
import { AuthService } from '../../auth/auth.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { QueryUsersDto } from '../dto/query-users.dto';

// ─── Fixtures ────────────────────────────────────────────────────────────────

function makeUser(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'usr_001',
    email: 'yusuf@infaq.ng',
    role: UserRole.DONOR,
    firstName: 'Yusuf',
    lastName: 'Abdullahi',
    phone: '+2348012345678',
    avatarUrl: null,
    isCampaigner: false,
    campaignerTier: 'UNVERIFIED',
    emailVerified: new Date('2026-05-01T00:00:00.000Z'),
    mfaEnabled: false,
    lastLoginAt: new Date('2026-07-01T00:00:00.000Z'),
    createdAt: new Date('2026-04-01T00:00:00.000Z'),
    deletedAt: null,
    _count: { campaignsOwned: 0, donations: 3 },
    ...overrides,
  };
}

// ─── Suite ───────────────────────────────────────────────────────────────────

describe('AdminService — user directory', () => {
  let service: AdminService;
  let prisma: DeepMockProxy<PrismaService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();

    service = new AdminService(
      prisma as any,
      mockDeep<RedisService>(),
      mockDeep<CampaignVerificationService>(),
      mockDeep<AuthService>(),
      mockDeep<NotificationsService>(),
      mockDeep<ConfigService>(),
      mockDeep<any>(), // PaystackService — not used by this suite
      mockDeep<AuditLogsService>(),
    );
  });

  // ── listUsers ────────────────────────────────────────────────────────────

  describe('listUsers', () => {
    function stub(users: unknown[], total: number) {
      (prisma.$transaction as any).mockResolvedValue([users, total]);
    }

    it('returns a paginated envelope with the default page/limit', async () => {
      const users = [makeUser()];
      stub(users, 1);

      const result = await service.listUsers({} as QueryUsersDto);

      expect(result.data).toEqual(users);
      expect(result.meta).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });
    });

    it('excludes soft-deleted users by default', async () => {
      stub([], 0);

      await service.listUsers({} as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.deletedAt).toBeNull();
    });

    it('includes soft-deleted users when includeDeleted=true', async () => {
      stub([], 0);

      await service.listUsers({ includeDeleted: true } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.deletedAt).toBeUndefined();
    });

    it('filters by role when provided', async () => {
      stub([], 0);

      await service.listUsers({ role: UserRole.ADMIN } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.role).toBe(UserRole.ADMIN);
    });

    it('filters by campaignerTier when provided', async () => {
      stub([], 0);

      await service.listUsers({ campaignerTier: 'VERIFIED' } as any);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.campaignerTier).toBe('VERIFIED');
    });

    it('filters by isCampaigner=true without matching isCampaigner=false accidentally', async () => {
      stub([], 0);

      await service.listUsers({ isCampaigner: true } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.isCampaigner).toBe(true);
    });

    it('filters by isCampaigner=false (not silently dropped as falsy)', async () => {
      stub([], 0);

      await service.listUsers({ isCampaigner: false } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.isCampaigner).toBe(false);
    });

    it('builds a case-insensitive OR search across email, name, and phone', async () => {
      stub([], 0);

      await service.listUsers({ search: 'yusuf' } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.OR).toEqual([
        { email: { contains: 'yusuf', mode: 'insensitive' } },
        { firstName: { contains: 'yusuf', mode: 'insensitive' } },
        { lastName: { contains: 'yusuf', mode: 'insensitive' } },
        { phone: { contains: 'yusuf', mode: 'insensitive' } },
      ]);
    });

    it('trims whitespace from the search term', async () => {
      stub([], 0);

      await service.listUsers({ search: '  yusuf  ' } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.OR[0].email.contains).toBe('yusuf');
    });

    it('omits the OR clause entirely when search is blank', async () => {
      stub([], 0);

      await service.listUsers({ search: '   ' } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.OR).toBeUndefined();
    });

    it('combines role, campaignerTier, and search filters together (AND semantics)', async () => {
      stub([], 0);

      await service.listUsers({
        role: UserRole.DONOR,
        campaignerTier: 'BASIC',
        search: 'ahmed',
      } as any);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.where.role).toBe(UserRole.DONOR);
      expect(findManyArgs.where.campaignerTier).toBe('BASIC');
      expect(findManyArgs.where.OR).toBeDefined();
    });

    it('respects a custom page/limit and computes correct skip/take', async () => {
      stub([], 0);

      await service.listUsers({ page: 3, limit: 10 } as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.skip).toBe(20);
      expect(findManyArgs.take).toBe(10);
    });

    it('orders results by createdAt descending (newest first)', async () => {
      stub([], 0);

      await service.listUsers({} as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.orderBy).toEqual({ createdAt: 'desc' });
    });

    it('never selects passwordHash or mfaSecret', async () => {
      stub([], 0);

      await service.listUsers({} as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.select.passwordHash).toBeUndefined();
      expect(findManyArgs.select.mfaSecret).toBeUndefined();
    });

    it('includes campaign and donation counts', async () => {
      stub([], 0);

      await service.listUsers({} as QueryUsersDto);

      const findManyArgs = (prisma.user.findMany as any).mock.calls[0][0];
      expect(findManyArgs.select._count.select).toEqual({
        campaignsOwned: true,
        donations: true,
      });
    });
  });

  // ── getUserById ──────────────────────────────────────────────────────────

  describe('getUserById', () => {
    it('returns the user when found', async () => {
      const user = makeUser();
      prisma.user.findUnique.mockResolvedValue(user as any);

      const result = await service.getUserById('usr_001');

      expect(result).toEqual(user);
      expect(prisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'usr_001' } }),
      );
    });

    it('throws NotFoundException when the user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.getUserById('ghost_id')).rejects.toThrow(NotFoundException);
    });

    it('never selects passwordHash or mfaSecret', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);

      await service.getUserById('usr_001');

      const findUniqueArgs = (prisma.user.findUnique as any).mock.calls[0][0];
      expect(findUniqueArgs.select.passwordHash).toBeUndefined();
      expect(findUniqueArgs.select.mfaSecret).toBeUndefined();
    });

    it('includes extended counts (KYC submissions, support tickets)', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);

      await service.getUserById('usr_001');

      const findUniqueArgs = (prisma.user.findUnique as any).mock.calls[0][0];
      expect(findUniqueArgs.select._count.select).toEqual({
        campaignsOwned: true,
        donations: true,
        kycSubmissions: true,
        supportTickets: true,
      });
    });
  });
});
