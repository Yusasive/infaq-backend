import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';

import { QUEUE_NAMES } from '../queue/queue.constants';
import { BlogNewsletterService, NEWSLETTER_DISPATCH_JOB } from './blog-newsletter.service';

@Processor(QUEUE_NAMES.BLOG)
export class BlogNewsletterProcessor extends WorkerHost {
  private readonly logger = new Logger(BlogNewsletterProcessor.name);

  constructor(private readonly newsletter: BlogNewsletterService) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== NEWSLETTER_DISPATCH_JOB) return;
    const sent = await this.newsletter.dispatchDuePosts();
    if (sent > 0) this.logger.log(`Newsletter dispatch sent ${sent} post(s)`);
  }
}

// Scheduled posts go live without any write happening, so a periodic sweep is what notices
// them and sends the newsletter.
@Injectable()
export class BlogNewsletterScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(BlogNewsletterScheduler.name);

  constructor(@InjectQueue(QUEUE_NAMES.BLOG) private readonly blogQueue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.blogQueue.add(
      NEWSLETTER_DISPATCH_JOB,
      {},
      {
        repeat: { pattern: '*/10 * * * *' },
        jobId: 'blog-newsletter-dispatch',
        removeOnComplete: { count: 10 },
      },
    );
    this.logger.log('Repeatable job seeded: blog newsletter dispatch (every 10 min)');
  }
}
