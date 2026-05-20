import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

export interface ResponseEnvelope<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

function serializeBigInt(obj: unknown): unknown {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'bigint') return obj.toString();
  if (obj instanceof Date) return obj.toISOString();
  if (Array.isArray(obj)) return obj.map(serializeBigInt);
  if (typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      result[key] = serializeBigInt(value);
    }
    return result;
  }
  return obj;
}

@Injectable()
export class ResponseTransformInterceptor<T> implements NestInterceptor<T, ResponseEnvelope<T>> {
  intercept(context: ExecutionContext, next: CallHandler): Observable<ResponseEnvelope<T>> {
    return next.handle().pipe(
      map((data) => {
        // Allow controllers to return { data, meta } directly for paginated responses
        if (data && typeof data === 'object' && '__envelope__' in data) {
          const { data: innerData, meta } = data as {
            __envelope__: true;
            data: T;
            meta?: Record<string, unknown>;
          };
          return { success: true as const, data: serializeBigInt(innerData) as T, meta };
        }
        return { success: true as const, data: serializeBigInt(data) as T };
      }),
    );
  }
}
