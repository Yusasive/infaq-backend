import { describe, it, expect, vi } from 'vitest';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { UserRole } from '@infaq/types';

import { RolesGuard } from '../roles.guard';

function makeContext(user: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

function makeGuard(requiredRoles: UserRole[] | undefined) {
  const reflector = {
    getAllAndOverride: vi.fn().mockReturnValue(requiredRoles),
  } as unknown as Reflector;
  return new RolesGuard(reflector);
}

describe('RolesGuard', () => {
  it('allows the request when no @Roles metadata is present', () => {
    const guard = makeGuard(undefined);
    expect(guard.canActivate(makeContext({ role: UserRole.DONOR }))).toBe(true);
  });

  it('allows the request when @Roles is an empty array', () => {
    const guard = makeGuard([]);
    expect(guard.canActivate(makeContext({ role: UserRole.DONOR }))).toBe(true);
  });

  it('allows the request when the user role is in the required list', () => {
    const guard = makeGuard([UserRole.ADMIN, UserRole.SUPER_ADMIN]);
    expect(guard.canActivate(makeContext({ role: UserRole.ADMIN }))).toBe(true);
  });

  it('throws ForbiddenException when the user role is not in the required list', () => {
    const guard = makeGuard([UserRole.SUPER_ADMIN]);
    expect(() => guard.canActivate(makeContext({ role: UserRole.ADMIN }))).toThrow(
      ForbiddenException,
    );
  });

  it('throws ForbiddenException when there is no user on the request', () => {
    const guard = makeGuard([UserRole.ADMIN]);
    expect(() => guard.canActivate(makeContext(undefined))).toThrow(ForbiddenException);
  });
});
