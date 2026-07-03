import { describe, it, expect, vi, afterEach } from 'vitest';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { JwtAuthGuard } from '../jwt-auth.guard';

function makeContext(): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
  } as unknown as ExecutionContext;
}

// The class JwtAuthGuard actually extends (a Passport `AuthGuard('jwt')` mixin
// instance created once when this module was first imported).
const PassportJwtGuard = Object.getPrototypeOf(JwtAuthGuard.prototype).constructor;

describe('JwtAuthGuard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('bypasses Passport authentication when @Public() is set', () => {
    const reflector = { getAllAndOverride: vi.fn().mockReturnValue(true) } as unknown as Reflector;
    const superSpy = vi.spyOn(PassportJwtGuard.prototype, 'canActivate');

    const guard = new JwtAuthGuard(reflector);
    const result = guard.canActivate(makeContext());

    expect(result).toBe(true);
    expect(superSpy).not.toHaveBeenCalled();
  });

  it('delegates to the Passport JWT strategy when the route is not public', () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const superSpy = vi
      .spyOn(PassportJwtGuard.prototype, 'canActivate')
      .mockReturnValue(true as any);

    const guard = new JwtAuthGuard(reflector);
    const context = makeContext();
    guard.canActivate(context);

    expect(superSpy).toHaveBeenCalledWith(context);
  });
});
