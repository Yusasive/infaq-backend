import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable, of } from 'rxjs';
import { tap } from 'rxjs/operators';
import { RedisService } from '../services/redis.service';

const IDEMPOTENCY_TTL_SECONDS = 86_400; // 24 hours

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly redis: RedisService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<{
      method: string;
      headers: Record<string, string | string[] | undefined>;
      path: string;
    }>();

    const key = req.headers['x-idempotency-key'];
    const idempotencyKey = Array.isArray(key) ? key[0] : key;

    if (!idempotencyKey || req.method !== 'POST') {
      return next.handle();
    }

    // Scope the cache key to the endpoint so the same key can't be reused across routes
    const cacheKey = `idempotency:${req.path}:${idempotencyKey}`;
    const cached = await this.redis.getJson<unknown>(cacheKey);
    if (cached !== null) {
      return of(cached);
    }

    return next.handle().pipe(
      tap(async (responseBody: unknown) => {
        await this.redis.setJson(cacheKey, responseBody, IDEMPOTENCY_TTL_SECONDS);
      }),
    );
  }
}
