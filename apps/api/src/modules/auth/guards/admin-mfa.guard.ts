import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { JwtPayload, UserRole } from '@infaq/types';
import { PrismaService } from '../../../common/services/prisma.service';
import { Request } from 'express';

@Injectable()
export class AdminMfaGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user: JwtPayload }>();
    const user = request.user;

    if (!user) return false;

    // Only enforce for admin roles
    if (user.role !== UserRole.ADMIN && user.role !== UserRole.SUPER_ADMIN) {
      return true;
    }

    const dbUser = await this.prisma.user.findUnique({ where: { id: user.sub } });
    if (!dbUser) throw new ForbiddenException('User not found');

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
