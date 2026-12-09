import { Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { RedisService } from '../services/redis.service';

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
}

// Atomic fixed-window counter: increments the key and sets PEXPIRE on the first hit,
// then returns { totalHits, pttlMs }. Using a single Lua script eliminates the race
// between INCR and EXPIRE across concurrent ECS tasks.
const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { hits, pttl }
`;

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);

  constructor(private readonly redis: RedisService) {}

  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    const namespacedKey = `throttle:${key}`;
    try {
      const client = this.redis.getClient();
      const [hits, pttlMs] = (await client.eval(INCREMENT_SCRIPT, 1, namespacedKey, ttl)) as [
        number,
        number,
      ];

      return {
        totalHits: Number(hits),
        timeToExpire: Math.max(1, Math.ceil(Number(pttlMs) / 1000)),
      };
    } catch (err) {
      // Fail open on transient Redis outage so a cache hiccup doesn't lock out all API traffic
      this.logger.warn(
        `Redis throttler unavailable for key ${namespacedKey}, failing open: ${(err as Error).message}`,
      );
      return {
        totalHits: 1,
        timeToExpire: Math.max(1, Math.ceil(ttl / 1000)),
      };
    }
  }
}
