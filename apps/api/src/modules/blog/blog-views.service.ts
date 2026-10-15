import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

const BOT_USER_AGENT =
  /bot|crawl|spider|slurp|facebookexternalhit|embedly|preview|headless|lighthouse|pingdom|curl|wget|python-requests|axios|node-fetch|go-http-client/i;

const VIEW_DEDUPE_TTL_SECONDS = 24 * 60 * 60;

@Injectable()
export class BlogViewsService {
  private readonly logger = new Logger(BlogViewsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  // Counts at most one view per visitor (IP + user agent) per post per UTC day, and ignores
  // known bots, so refreshes and crawlers can't inflate "popular". The visitor fingerprint is
  // hashed — raw IPs never reach Redis. Returns whether the view was counted.
  async recordView(postId: string, client: ClientInfo): Promise<boolean> {
    const userAgent = client.userAgent ?? '';
    if (!userAgent || BOT_USER_AGENT.test(userAgent)) return false;

    const day = new Date().toISOString().slice(0, 10);
    const visitor = createHash('sha256')
      .update(`${client.ipAddress}|${userAgent}`)
      .digest('hex')
      .slice(0, 32);

    try {
      const firstToday = await this.redis
        .getClient()
        .set(`blog:view:${postId}:${day}:${visitor}`, '1', 'EX', VIEW_DEDUPE_TTL_SECONDS, 'NX');
      if (firstToday !== 'OK') return false;

      const date = new Date(`${day}T00:00:00.000Z`);
      await this.prisma.$transaction([
        this.prisma.blogPost.update({
          where: { id: postId },
          data: { viewCount: { increment: 1 } },
        }),
        this.prisma.blogPostDailyStat.upsert({
          where: { postId_date: { postId, date } },
          create: { postId, date, views: 1 },
          update: { views: { increment: 1 } },
        }),
      ]);
      return true;
    } catch (err) {
      this.logger.warn(`View not recorded for post ${postId}: ${(err as Error).message}`);
      return false;
    }
  }
}
