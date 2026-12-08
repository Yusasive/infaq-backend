import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RedisThrottlerStorage } from './redis-throttler.storage';
import type { RedisService } from '../services/redis.service';

describe('RedisThrottlerStorage', () => {
  let evalMock: ReturnType<typeof vi.fn>;
  let storage: RedisThrottlerStorage;

  beforeEach(() => {
    evalMock = vi.fn();
    const redis = {
      getClient: () => ({ eval: evalMock }),
    } as unknown as RedisService;

    storage = new RedisThrottlerStorage(redis);
  });

  it('increments hit count via atomic Lua script and converts pttl ms to seconds', async () => {
    evalMock.mockResolvedValue([3, 45_200]);

    const record = await storage.increment('auth:127.0.0.1', 60_000);

    expect(evalMock).toHaveBeenCalledWith(expect.any(String), 1, 'throttle:auth:127.0.0.1', 60_000);
    expect(record).toEqual({ totalHits: 3, timeToExpire: 46 });
  });

  it('fails open when Redis is unreachable', async () => {
    evalMock.mockRejectedValue(new Error('ECONNREFUSED'));

    const record = await storage.increment('default:127.0.0.1', 60_000);

    expect(record).toEqual({ totalHits: 1, timeToExpire: 60 });
  });
});
