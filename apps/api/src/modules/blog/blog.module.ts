import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';

import { BlogController } from './blog.controller';
import { AdminBlogController } from './admin-blog.controller';
import { BlogContributorController } from './blog-contributor.controller';
import { BlogPostsService } from './blog-posts.service';
import { BlogTaxonomyService } from './blog-taxonomy.service';
import { BlogCommentsService } from './blog-comments.service';
import { BlogCacheService } from './blog-cache.service';
import { BlogViewsService } from './blog-views.service';
import { BlogEngagementService } from './blog-engagement.service';
import { BlogNewsletterService } from './blog-newsletter.service';
import { BlogNewsletterProcessor, BlogNewsletterScheduler } from './blog-newsletter.processor';
import { BlogContributorsService } from './blog-contributors.service';
import { BlogStatsService } from './blog-stats.service';
import { PrismaService } from '../../common/services/prisma.service';
import { RedisService } from '../../common/services/redis.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { QUEUE_NAMES } from '../queue/queue.constants';

@Module({
  imports: [
    NotificationsModule,
    BullModule.registerQueue({
      name: QUEUE_NAMES.BLOG,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 500 },
      },
    }),
  ],
  controllers: [BlogController, BlogContributorController, AdminBlogController],
  providers: [
    BlogPostsService,
    BlogTaxonomyService,
    BlogCommentsService,
    BlogCacheService,
    BlogViewsService,
    BlogEngagementService,
    BlogNewsletterService,
    BlogNewsletterProcessor,
    BlogNewsletterScheduler,
    BlogContributorsService,
    BlogStatsService,
    PrismaService,
    RedisService,
  ],
})
export class BlogModule {}
