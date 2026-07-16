import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@infaq/types';

import { AdminService } from '../admin.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { CampaignVerificationService } from '../../campaign-verification/campaign-verification.service';
import { AuthService } from '../../auth/auth.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

const SUPER_ADMIN_ACTOR = {
  sub: 'usr_super_admin',
  email: 'super@infaq.ng',
  role: UserRole.SUPER_ADMIN,
  isCampaigner: false,
  jti: 'jti_1',
};

const ADMIN_ACTOR = {
  sub: 'usr_admin_actor',
  email: 'admin@infaq.ng',
  role: UserRole.ADMIN,
  isCampaigner: false,
  jti: 'jti_2',
};

function makeUser(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'usr_target',
    email: 'target@infaq.ng',
    role: UserRole.ADMIN,
    deletedAt: null,
    ...overrides,
  };
}

describe('AdminService — user lifecycle', () => {
  let service: AdminService;
  let prisma: DeepMockProxy<PrismaService>;
  let authService: DeepMockProxy<AuthService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;
  let notifications: DeepMockProxy<NotificationsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    authService = mockDeep<AuthService>();
    auditLogs = mockDeep<AuditLogsService>();
    notifications = mockDeep<NotificationsService>();

    service = new AdminService(
      prisma as any,
      mockDeep<RedisService>(),
      mockDeep<CampaignVerificationService>(),
      authService,
      notifications,
      mockDeep<ConfigService>(),
      mockDeep<any>(),
      auditLogs,
    );
  });

  // ── updateUserRole ─────────────────────────────────────────────────────────

  describe('updateUserRole', () => {
    it('rejects a non-SUPER_ADMIN actor', async () => {
      await expect(
        service.updateUserRole('usr_target', UserRole.ADMIN, ADMIN_ACTOR as any),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects changing your own role', async () => {
      await expect(
        service.updateUserRole(SUPER_ADMIN_ACTOR.sub, UserRole.ADMIN, SUPER_ADMIN_ACTOR as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when the target does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.updateUserRole('ghost', UserRole.ADMIN, SUPER_ADMIN_ACTOR as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects demoting the last active SUPER_ADMIN', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ role: UserRole.SUPER_ADMIN }) as any);
      prisma.user.count.mockResolvedValue(0);

      await expect(
        service.updateUserRole('usr_target', UserRole.ADMIN, SUPER_ADMIN_ACTOR as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('updates the role and fences out the target existing tokens', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ role: UserRole.DONOR }) as any);

      await service.updateUserRole('usr_target', UserRole.ADMIN, SUPER_ADMIN_ACTOR as any);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'usr_target' },
        data: { role: UserRole.ADMIN },
      });
      expect(authService.invalidateAllUserTokens).toHaveBeenCalledWith('usr_target');
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ADMIN_ROLE_CHANGED', targetId: 'usr_target' }),
      );
      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'usr_target', type: 'SYSTEM' }),
      );
    });
  });

  // ── updateCampaignerStatus ─────────────────────────────────────────────────

  describe('updateCampaignerStatus', () => {
    it('rejects a non-SUPER_ADMIN actor', async () => {
      await expect(
        service.updateCampaignerStatus('usr_target', true, ADMIN_ACTOR as any),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects changing your own campaigner status', async () => {
      await expect(
        service.updateCampaignerStatus(SUPER_ADMIN_ACTOR.sub, true, SUPER_ADMIN_ACTOR as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws NotFoundException when the target does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(
        service.updateCampaignerStatus('ghost', true, SUPER_ADMIN_ACTOR as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects a no-op (target already has the requested status)', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ isCampaigner: true }) as any);

      await expect(
        service.updateCampaignerStatus('usr_target', true, SUPER_ADMIN_ACTOR as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('grants campaigner access, fences out tokens, and logs — without touching campaignerTier', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ isCampaigner: false }) as any);

      await service.updateCampaignerStatus('usr_target', true, SUPER_ADMIN_ACTOR as any);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'usr_target' },
        data: { isCampaigner: true },
      });
      expect(authService.invalidateAllUserTokens).toHaveBeenCalledWith('usr_target');
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'ADMIN_CAMPAIGNER_STATUS_CHANGED',
          targetId: 'usr_target',
        }),
      );
      expect(notifications.createNotification).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'usr_target', type: 'SYSTEM' }),
      );
    });

    it('revokes campaigner access', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ isCampaigner: true }) as any);

      await service.updateCampaignerStatus('usr_target', false, SUPER_ADMIN_ACTOR as any);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'usr_target' },
        data: { isCampaigner: false },
      });
      expect(authService.invalidateAllUserTokens).toHaveBeenCalledWith('usr_target');
    });
  });

  // ── deactivateUser ───────────────────────────────────────────────────────────

  describe('deactivateUser', () => {
    it('rejects a non-SUPER_ADMIN actor', async () => {
      await expect(service.deactivateUser('usr_target', ADMIN_ACTOR as any)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rejects deactivating your own account', async () => {
      await expect(
        service.deactivateUser(SUPER_ADMIN_ACTOR.sub, SUPER_ADMIN_ACTOR as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects an already-deactivated target', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ deletedAt: new Date() }) as any);

      await expect(service.deactivateUser('usr_target', SUPER_ADMIN_ACTOR as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects deactivating the last active SUPER_ADMIN', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ role: UserRole.SUPER_ADMIN }) as any);
      prisma.user.count.mockResolvedValue(0);

      await expect(service.deactivateUser('usr_target', SUPER_ADMIN_ACTOR as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('soft-deletes the user and fences out their existing tokens', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);

      await service.deactivateUser('usr_target', SUPER_ADMIN_ACTOR as any);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'usr_target' },
        data: { deletedAt: expect.any(Date) },
      });
      expect(authService.invalidateAllUserTokens).toHaveBeenCalledWith('usr_target');
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ADMIN_USER_DEACTIVATED', targetId: 'usr_target' }),
      );
    });
  });

  // ── reactivateUser ───────────────────────────────────────────────────────────

  describe('reactivateUser', () => {
    it('rejects a non-SUPER_ADMIN actor', async () => {
      await expect(service.reactivateUser('usr_target', ADMIN_ACTOR as any)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('rejects a target that is not deactivated', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ deletedAt: null }) as any);

      await expect(service.reactivateUser('usr_target', SUPER_ADMIN_ACTOR as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('clears deletedAt and logs the action', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser({ deletedAt: new Date() }) as any);

      await service.reactivateUser('usr_target', SUPER_ADMIN_ACTOR as any);

      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: 'usr_target' },
        data: { deletedAt: null },
      });
      expect(auditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'ADMIN_USER_REACTIVATED', targetId: 'usr_target' }),
      );
    });
  });
});
