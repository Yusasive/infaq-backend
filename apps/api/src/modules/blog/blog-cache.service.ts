import { Injectable } from '@nestjs/common';
import { RedisService } from '../../common/services/redis.service';

const VERSION_KEY = 'blog:cache:version';
export const BLOG_CACHE_TTL_SECONDS = 300;

// Read-through cache for the public blog. Every key embeds a version number; any write bumps
// it with a single INCR, which atomically orphans all cached entries (they then expire via
// TTL) — no SCAN-and-delete across keys, and no window where some keys are stale and others
// fresh. Scheduled posts surface within one TTL of their publish time.
@Injectable()
export class BlogCacheService {
  constructor(private readonly redis: RedisService) {}

  async wrap<T>(key: string, load: () => Promise<T>, ttlSeconds = BLOG_CACHE_TTL_SECONDS) {
    const version = (await this.redis.get(VERSION_KEY)) ?? '0';
    const fullKey = `blog:cache:v${version}:${key}`;

    const cached = await this.redis.getJson<T>(fullKey);
    if (cached !== null) return cached;

    const value = await load();
    await this.redis.setJson(fullKey, value, ttlSeconds);
    return value;
  }

  async invalidate(): Promise<void> {
    await this.redis.incr(VERSION_KEY);
  }
}
