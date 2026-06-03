import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: Redis;

  constructor(private readonly config: ConfigService) {
    const redisUrl = this.config.getOrThrow<string>('REDIS_URL');
    const isTls = redisUrl.startsWith('rediss://');
    this.client = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      lazyConnect: true,
      enableReadyCheck: false,
      tls: isTls ? { rejectUnauthorized: false } : undefined,
      retryStrategy: (times) => Math.min(times * 500, 5000),
    });

    this.client.on('error', (err) => this.logger.error('Redis error:', err.message));
    this.client.on('connect', () => this.logger.log('Redis connected'));
    this.client.on('reconnecting', () => this.logger.warn('Redis reconnecting...'));
  }

  async onModuleInit() {
    await this.client.connect();
  }

  async onModuleDestroy() {
    await this.client.quit();
  }

  getClient(): Redis {
    return this.client;
  }

  async get(key: string): Promise<string | null> {
    try {
      return await this.client.get(key);
    } catch {
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    try {
      if (ttlSeconds) {
        await this.client.set(key, value, 'EX', ttlSeconds);
      } else {
        await this.client.set(key, value);
      }
    } catch (err) {
      this.logger.error(`Redis set error for key ${key}:`, (err as Error).message);
    }
  }

  async del(key: string): Promise<void> {
    try {
      await this.client.del(key);
    } catch (err) {
      this.logger.error(`Redis del error for key ${key}:`, (err as Error).message);
    }
  }

  async delPattern(pattern: string): Promise<void> {
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.client.scan(cursor, 'MATCH', pattern, 'COUNT', '100');
        cursor = next;
        if (keys.length > 0) {
          await this.client.del(...keys);
        }
      } while (cursor !== '0');
    } catch (err) {
      this.logger.error(`Redis delPattern error for ${pattern}:`, (err as Error).message);
    }
  }

  async setBlacklist(jti: string, ttlSeconds: number): Promise<void> {
    await this.set(`blacklist:${jti}`, '1', ttlSeconds);
  }

  async isBlacklisted(jti: string): Promise<boolean> {
    const val = await this.get(`blacklist:${jti}`);
    return val === '1';
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async getKeys(pattern: string): Promise<string[]> {
    const result: string[] = [];
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.client.scan(cursor, 'MATCH', pattern, 'COUNT', '100');
        cursor = next;
        result.push(...keys);
      } while (cursor !== '0');
    } catch (err) {
      this.logger.error(`Redis keys error for pattern ${pattern}:`, (err as Error).message);
    }
    return result;
  }

  async setJson<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    await this.set(
      key,
      JSON.stringify(value, (_k, v) => {
        if (typeof v === 'bigint') return v.toString();
        return v;
      }),
      ttlSeconds,
    );
  }

  async incr(key: string): Promise<number> {
    try {
      return await this.client.incr(key);
    } catch (err) {
      this.logger.error(`Redis incr error for key ${key}:`, (err as Error).message);
      return 0;
    }
  }

  // ── User-level revocation fence ──────────────────────────────────────────────
  // Lets invalidateAllUserTokens also fence off existing access tokens without
  // individually blacklisting each JTI. Any token whose iat < fence is rejected.

  async setUserRevocationFence(userId: string, ttlSeconds = 86400): Promise<void> {
    await this.set(`user:revoked:${userId}`, Math.floor(Date.now() / 1000).toString(), ttlSeconds);
  }

  async getUserRevocationFence(userId: string): Promise<number | null> {
    const val = await this.get(`user:revoked:${userId}`);
    return val ? parseInt(val, 10) : null;
  }
}
