import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtPayload, UserRole } from '@infaq/types';
import { PrismaService } from '../../../common/services/prisma.service';
import { SKIP_MFA_CHECK_KEY } from '../../../common/decorators/skip-mfa-check.decorator';
import { Request } from 'express';

@Injectable()
export class AdminIdentityGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user: JwtPayload }>();
    const user = request.user;

    // No user on the request means JwtAuthGuard bypassed via @Public() — a
    // genuinely protected route would already have thrown 401 by this point,
    // or would have `user` populated. Nothing for this guard to check here.
    if (!user) return true;

    // Only re-validate for admin roles — cheap no-op for the DONOR hot path.
    if (user.role !== UserRole.ADMIN && user.role !== UserRole.SUPER_ADMIN) {
      return true;
    }

    const dbUser = await this.prisma.user.findUnique({ where: { id: user.sub } });
    if (!dbUser) throw new ForbiddenException('User not found');

    if (dbUser.deletedAt) {
      throw new ForbiddenException('This account has been deactivated.');
    }

    // Catches a role demoted after the access token was issued — the JWT alone
    // can't be trusted for up to its full lifetime once an admin is downgraded.
    if (dbUser.role !== user.role) {
      throw new ForbiddenException('Access denied. Your role has changed — please log in again.');
    }

    // Routes marked @SkipMfaCheck() (mfa/setup, mfa/confirm, me, logout) stay reachable
    // even when MFA isn't enabled yet — otherwise a fresh admin could never clear the
    // check below, since every route including the setup ones would 403 first.
    const skipMfaCheck = this.reflector.getAllAndOverride<boolean>(SKIP_MFA_CHECK_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skipMfaCheck) return true;

    // Every admin must have MFA enabled. The temp-token login flow ensures the TOTP
    // was validated before a full access token was issued, so a valid JWT here means
    // MFA was already passed — we just guard against accounts that skipped setup.
    if (!dbUser.mfaEnabled) {
      throw new ForbiddenException(
        'Admin accounts must have MFA enabled. Complete MFA setup at POST /auth/mfa/setup before accessing admin endpoints.',
      );
    }

    return true;
  }
}
