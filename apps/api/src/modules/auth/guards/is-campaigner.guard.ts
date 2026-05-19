import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { JwtPayload } from '@infaq/types';
import { Request } from 'express';

@Injectable()
export class IsCampaignerGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & { user: JwtPayload }>();
    const user = request.user;

    if (!user?.isCampaigner) {
      throw new ForbiddenException('Campaigner account required. Please register as a campaigner.');
    }

    return true;
  }
}
