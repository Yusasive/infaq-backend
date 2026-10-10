import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';

import { RedisService } from '../../../common/services/redis.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { BlogCacheService } from '../blog-cache.service';
import { BlogViewsService } from '../blog-views.service';

describe('BlogCacheService', () => {
  let redis: DeepMockProxy<RedisService>;
  let cache: BlogCacheService;

  beforeEach(() => {
    redis = mockDeep<RedisService>();
    redis.get.mockResolvedValue('7');
    cache = new BlogCacheService(redis);
  });

  it('serves hits without calling the loader', async () => {
    redis.getJson.mockResolvedValue({ cached: true });
    let loaded = false;

    const value = await cache.wrap('k', async () => {
      loaded = true;
      return { cached: false };
    });

    expect(value).toEqual({ cached: true });
    expect(loaded).toBe(false);
    expect(redis.getJson).toHaveBeenCalledWith('blog:cache:v7:k');
  });

  it('loads and stores misses under the current version with a TTL', async () => {
    redis.getJson.mockResolvedValue(null);

    await cache.wrap('k', async () => ({ fresh: 1 }));

    expect(redis.setJson).toHaveBeenCalledWith('blog:cache:v7:k', { fresh: 1 }, 300);
  });

  it('invalidates everything by bumping the version', async () => {
    await cache.invalidate();
    expect(redis.incr).toHaveBeenCalledWith('blog:cache:version');
  });
});

describe('BlogViewsService', () => {
  let prisma: DeepMockProxy<PrismaService>;
  let redisClient: { set: ReturnType<typeof mockDeep<any>>['set'] };
  let views: BlogViewsService;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    prisma.$transaction.mockResolvedValue([] as any);
    const client = mockDeep<{ set: (...a: unknown[]) => Promise<string | null> }>();
    client.set.mockResolvedValue('OK');
    redisClient = client as any;
    const redis = mockDeep<RedisService>();
    redis.getClient.mockReturnValue(client as any);
    views = new BlogViewsService(prisma as any, redis);
  });

  const browser = { ipAddress: '10.0.0.1', userAgent: 'Mozilla/5.0 (Macintosh)' };

  it('counts the first view of the day and writes the daily stat', async () => {
    expect(await views.recordView('post_1', browser)).toBe(true);

    const [key, , mode, ttl, nx] = (redisClient.set as any).mock.calls[0];
    expect(key).toMatch(/^blog:view:post_1:\d{4}-\d{2}-\d{2}:[0-9a-f]{32}$/);
    expect(key).not.toContain('10.0.0.1');
    expect([mode, ttl, nx]).toEqual(['EX', 86400, 'NX']);
    expect(prisma.blogPostDailyStat.upsert).toHaveBeenCalled();
  });

  it('ignores repeat views from the same visitor', async () => {
    (redisClient.set as any).mockResolvedValue(null);
    expect(await views.recordView('post_1', browser)).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('ignores bots and requests without a user agent', async () => {
    expect(
      await views.recordView('post_1', { ipAddress: '1.1.1.1', userAgent: 'Googlebot/2.1' }),
    ).toBe(false);
    expect(await views.recordView('post_1', { ipAddress: '1.1.1.1' })).toBe(false);
    expect(redisClient.set).not.toHaveBeenCalled();
  });
});
