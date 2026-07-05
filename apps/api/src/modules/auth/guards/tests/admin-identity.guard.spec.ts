import { describe, it, expect } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { Reflector } from '@nestjs/core';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { UserRole } from '@infaq/types';

import { AdminIdentityGuard } from '../admin-identity.guard';
import { PrismaService } from '../../../../common/services/prisma.service';

function makeContext(user: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

function makeDbUser(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'usr_admin_001',
    role: UserRole.ADMIN,
    mfaEnabled: true,
    deletedAt: null,
    ...overrides,
  };
}

describe('AdminIdentityGuard', () => {
  function makeGuard(skipMfaCheck = false) {
    const prisma = mockDeep<PrismaService>();
    const reflector = mockDeep<Reflector>();
    reflector.getAllAndOverride.mockReturnValue(skipMfaCheck);
    const guard = new AdminIdentityGuard(prisma, reflector);
    return { guard, prisma, reflector };
  }

  it('passes through immediately for DONOR without hitting the database', async () => {
    const { guard, prisma } = makeGuard();

    const result = await guard.canActivate(makeContext({ sub: 'usr_donor', role: UserRole.DONOR }));

    expect(result).toBe(true);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('allows the request when there is no user on the request (a @Public() route)', async () => {
    const { guard, prisma } = makeGuard();

    expect(await guard.canActivate(makeContext(undefined))).toBe(true);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('throws ForbiddenException when the admin user no longer exists', async () => {
    const { guard, prisma } = makeGuard();
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      guard.canActivate(makeContext({ sub: 'usr_admin_001', role: UserRole.ADMIN })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when the account has been deactivated', async () => {
    const { guard, prisma } = makeGuard();
    prisma.user.findUnique.mockResolvedValue(makeDbUser({ deletedAt: new Date() }) as any);

    await expect(
      guard.canActivate(makeContext({ sub: 'usr_admin_001', role: UserRole.ADMIN })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when the DB role no longer matches the JWT role', async () => {
    const { guard, prisma } = makeGuard();
    // Token still claims ADMIN, but a SUPER_ADMIN has since demoted this account to DONOR.
    prisma.user.findUnique.mockResolvedValue(makeDbUser({ role: UserRole.DONOR }) as any);

    await expect(
      guard.canActivate(makeContext({ sub: 'usr_admin_001', role: UserRole.ADMIN })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('throws ForbiddenException when MFA is not enabled', async () => {
    const { guard, prisma } = makeGuard();
    prisma.user.findUnique.mockResolvedValue(makeDbUser({ mfaEnabled: false }) as any);

    await expect(
      guard.canActivate(makeContext({ sub: 'usr_admin_001', role: UserRole.ADMIN })),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows the request when the account is active, role matches, and MFA is enabled', async () => {
    const { guard, prisma } = makeGuard();
    prisma.user.findUnique.mockResolvedValue(makeDbUser() as any);

    const result = await guard.canActivate(
      makeContext({ sub: 'usr_admin_001', role: UserRole.ADMIN }),
    );

    expect(result).toBe(true);
  });

  it('allows a @SkipMfaCheck() route through even when MFA is not enabled', async () => {
    const { guard, prisma } = makeGuard(true);
    prisma.user.findUnique.mockResolvedValue(makeDbUser({ mfaEnabled: false }) as any);

    const result = await guard.canActivate(
      makeContext({ sub: 'usr_admin_001', role: UserRole.ADMIN }),
    );

    expect(result).toBe(true);
  });

  it('still throws on a @SkipMfaCheck() route when the account is deactivated', async () => {
    const { guard, prisma } = makeGuard(true);
    prisma.user.findUnique.mockResolvedValue(
      makeDbUser({ mfaEnabled: false, deletedAt: new Date() }) as any,
    );

    await expect(
      guard.canActivate(makeContext({ sub: 'usr_admin_001', role: UserRole.ADMIN })),
    ).rejects.toThrow(ForbiddenException);
  });
});
