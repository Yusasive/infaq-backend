import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

export interface ClientInfo {
  ipAddress: string;
  userAgent?: string;
  requestId?: string;
}

export const ClientInfo = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ClientInfo => {
    const request = ctx.switchToHttp().getRequest<Request & { correlationId?: string }>();
    // req.ip is resolved by Express's `trust proxy` setting (see main.ts), not
    // read directly off the client-controlled X-Forwarded-For header — so it
    // can't be spoofed by a request that sets its own X-Forwarded-For value.
    return {
      ipAddress: request.ip ?? '',
      userAgent: request.headers['user-agent'],
      requestId: request.correlationId,
    };
  },
);
