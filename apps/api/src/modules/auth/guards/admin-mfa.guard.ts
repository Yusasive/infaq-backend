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

    // If MFA is enabled, the presence of valid JWT after the MFA step is sufficient
    // The temp-token flow ensures MFA was completed before full token issuance
    if (dbUser.mfaEnabled && !dbUser.mfaSecret) {
      throw new ForbiddenException('MFA setup required for admin accounts');
    }

    return true;
  }
}
