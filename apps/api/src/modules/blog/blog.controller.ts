import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { JwtPayload } from '@infaq/types';

import { BlogPostsService } from './blog-posts.service';
import { BlogTaxonomyService } from './blog-taxonomy.service';
import { BlogCommentsService } from './blog-comments.service';
import { BlogEngagementService } from './blog-engagement.service';
import { BlogNewsletterService } from './blog-newsletter.service';
import { PublicBlogPostQueryDto } from './dto/blog-post.dto';
import { BlogCommentQueryDto, CreateBlogCommentDto } from './dto/blog-comment.dto';
import {
  BlogReactionParamsDto,
  NewsletterTokenDto,
  SubscribeNewsletterDto,
} from './dto/blog-engagement.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { Public } from '../../common/decorators/public.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

// ── Public + reader routes ────────────────────────────────────────────────────

@ApiTags('Blog')
@Controller('blog')
@UseGuards(JwtAuthGuard)
export class BlogController {
  constructor(
    private readonly posts: BlogPostsService,
    private readonly taxonomy: BlogTaxonomyService,
    private readonly comments: BlogCommentsService,
    private readonly engagement: BlogEngagementService,
    private readonly newsletter: BlogNewsletterService,
  ) {}

  // ── Feed & sitemap ─────────────────────────────────────────────────────────

  @Public()
  @Get('feed.xml')
  @ApiProduces('application/rss+xml')
  @ApiOperation({ summary: 'RSS 2.0 feed of the 20 latest posts' })
  async feed(@Res() res: Response) {
    const xml = await this.posts.getRssFeed();
    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(xml);
  }

  @Public()
  @Get('sitemap')
  @ApiOperation({
    summary: 'Every published post / category / tag / series slug with lastmod, for sitemap.xml',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          posts: [
            {
              slug: 'how-your-zakat-reached-300-families',
              updatedAt: '2026-10-02T09:00:00.000Z',
              publishedAt: '2026-10-01T08:00:00.000Z',
            },
          ],
          categories: [{ slug: 'impact-stories', updatedAt: '2026-09-01T08:00:00.000Z' }],
          tags: [{ slug: 'ramadan' }],
          series: [{ slug: 'zakat-explained', updatedAt: '2026-09-01T08:00:00.000Z' }],
        },
      },
    },
  })
  sitemap() {
    return this.posts.getSitemapEntries();
  }

  @Public()
  @Get('posts')
  @ApiOperation({ summary: 'List published blog posts (filter by category, tag, search)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_post',
            slug: 'how-your-zakat-reached-300-families',
            title: 'How your Zakat reached 300 families this Ramadan',
            excerpt: 'A look at where every naira went…',
            coverImageUrl: 'https://res.cloudinary.com/x/image/upload/blog/images/a.jpg',
            coverImageAlt: 'Volunteers packing food parcels',
            isFeatured: true,
            readingTimeMinutes: 4,
            viewCount: 1203,
            publishedAt: '2026-10-01T08:00:00.000Z',
            author: { id: 'cuid_user', firstName: 'Yusuf', lastName: 'Abdullahi', avatarUrl: null },
            category: { id: 'cuid_cat', slug: 'impact-stories', name: 'Impact Stories' },
            tags: [{ id: 'cuid_tag', slug: 'ramadan', name: 'Ramadan' }],
          },
        ],
        meta: { page: 1, limit: 12, total: 1, totalPages: 1 },
      },
    },
  })
  listPosts(@Query() query: PublicBlogPostQueryDto) {
    return this.posts.listPublished(query);
  }

  @Public()
  @Get('posts/:slug')
  @ApiOperation({
    summary:
      'Get a published post by slug. Old slugs resolve too — redirectFrom is then set and the client should 301 to `slug`.',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_post',
          slug: 'how-your-zakat-reached-300-families',
          title: 'How your Zakat reached 300 families this Ramadan',
          excerpt: 'A look at where every naira went…',
          content: '<p>…</p>',
          readingTimeMinutes: 4,
          metaTitle: null,
          metaDescription: null,
          publishedAt: '2026-10-01T08:00:00.000Z',
          author: { id: 'cuid_user', firstName: 'Yusuf', lastName: 'Abdullahi', bio: null },
          category: { id: 'cuid_cat', slug: 'impact-stories', name: 'Impact Stories' },
          tags: [{ id: 'cuid_tag', slug: 'ramadan', name: 'Ramadan' }],
          campaign: {
            id: 'cuid_campaign',
            slug: 'ab3k9',
            title: 'Ramadan Food Packs',
            tagline: 'Feed a family for the month',
            coverImages: [],
          },
          commentCount: 12,
          previous: { slug: 'older-post', title: 'An older post' },
          next: null,
        },
      },
    },
  })
  getPost(@Param('slug') slug: string, @ClientInfo() clientInfo: ClientInfo) {
    return this.posts.getPublishedBySlug(slug, clientInfo);
  }

  @Public()
  @Get('posts/:slug/related')
  @ApiOperation({ summary: 'Up to 3 related posts (same category / shared tags, then latest)' })
  getRelated(@Param('slug') slug: string) {
    return this.posts.getRelated(slug);
  }

  @Public()
  @Get('categories')
  @ApiOperation({ summary: 'List blog categories with published post counts' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_cat',
            slug: 'impact-stories',
            name: 'Impact Stories',
            description: 'Where your donations went',
            postCount: 8,
          },
        ],
      },
    },
  })
  listCategories() {
    return this.taxonomy.listCategories(true);
  }

  @Public()
  @Get('categories/:slug')
  @ApiOperation({ summary: 'Get a blog category by slug (for category landing pages)' })
  getCategory(@Param('slug') slug: string) {
    return this.taxonomy.getCategoryBySlug(slug);
  }

  @Public()
  @Get('series')
  @ApiOperation({ summary: 'List series that have at least one published post' })
  listSeries() {
    return this.taxonomy.listSeries(true);
  }

  @Public()
  @Get('series/:slug')
  @ApiOperation({ summary: 'Get a series with its published posts in reading order' })
  getSeries(@Param('slug') slug: string) {
    return this.taxonomy.getSeriesBySlug(slug);
  }

  @Public()
  @Get('preview/:token')
  @ApiOperation({ summary: 'View a draft through a signed, time-limited preview link' })
  getPreview(@Param('token') token: string) {
    return this.posts.getPreview(token);
  }

  @Public()
  @Get('tags')
  @ApiOperation({ summary: 'List tags that have at least one published post' })
  listTags() {
    return this.taxonomy.listTags(true);
  }

  // ── Comments ───────────────────────────────────────────────────────────────

  @Public()
  @Get('posts/:slug/comments')
  @ApiOperation({ summary: 'List approved comments (top-level, with approved replies)' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: [
          {
            id: 'cuid_comment',
            body: 'JazakAllahu khayran for sharing this update.',
            createdAt: '2026-10-02T10:00:00.000Z',
            author: { id: 'cuid_user', firstName: 'Aisha', lastName: 'B.', avatarUrl: null },
            replies: [],
          },
        ],
        meta: { page: 1, limit: 20, total: 1, totalPages: 1 },
      },
    },
  })
  listComments(@Param('slug') slug: string, @Query() query: BlogCommentQueryDto) {
    return this.comments.listApproved(slug, query);
  }

  @Post('posts/:slug/comments')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Comment on a post — held for moderation unless posted by an admin' })
  @ApiBody({ type: CreateBlogCommentDto })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_comment',
          body: 'JazakAllahu khayran for sharing this update.',
          status: 'PENDING',
          parentId: null,
          createdAt: '2026-10-02T10:00:00.000Z',
        },
      },
    },
  })
  createComment(
    @Param('slug') slug: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateBlogCommentDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.comments.create(user, slug, dto, clientInfo);
  }

  @Get('comments/me')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'List my blog comments, including pending/rejected ones' })
  listMyComments(@CurrentUser() user: JwtPayload, @Query() query: BlogCommentQueryDto) {
    return this.comments.listMine(user.sub, query);
  }

  @Delete('comments/:id')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Delete my comment (admins may delete any)' })
  deleteComment(
    @Param('id') id: string,
    @CurrentUser() user: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.comments.remove(id, user, clientInfo);
  }

  // ── Reactions & bookmarks ──────────────────────────────────────────────────

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Get('posts/:slug/engagement')
  @ApiOperation({
    summary: 'Reaction counts; with a Bearer token also my reactions and bookmark state',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          postId: 'cuid_post',
          reactions: { LIKE: 12, JAZAKALLAH_KHAYR: 30, INSIGHTFUL: 4 },
          viewer: { reactions: ['JAZAKALLAH_KHAYR'], bookmarked: true },
        },
      },
    },
  })
  getEngagement(@Param('slug') slug: string, @Req() req: Request & { user?: JwtPayload }) {
    return this.engagement.getEngagement(slug, req.user?.sub);
  }

  @Put('posts/:slug/reactions/:type')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Add a reaction (idempotent)' })
  react(@Param() params: BlogReactionParamsDto, @CurrentUser() user: JwtPayload) {
    return this.engagement.react(params.slug, user.sub, params.type);
  }

  @Delete('posts/:slug/reactions/:type')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Remove a reaction' })
  unreact(@Param() params: BlogReactionParamsDto, @CurrentUser() user: JwtPayload) {
    return this.engagement.unreact(params.slug, user.sub, params.type);
  }

  @Put('posts/:slug/bookmark')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Save a post (idempotent)' })
  bookmark(@Param('slug') slug: string, @CurrentUser() user: JwtPayload) {
    return this.engagement.bookmark(slug, user.sub);
  }

  @Delete('posts/:slug/bookmark')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Remove a saved post' })
  unbookmark(@Param('slug') slug: string, @CurrentUser() user: JwtPayload) {
    return this.engagement.unbookmark(slug, user.sub);
  }

  @Get('bookmarks')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'My saved posts' })
  listBookmarks(@CurrentUser() user: JwtPayload, @Query() query: BlogCommentQueryDto) {
    return this.engagement.listBookmarks(user.sub, query);
  }

  // ── Newsletter ─────────────────────────────────────────────────────────────

  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @Post('newsletter/subscribe')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 300000 } })
  @ApiOperation({ summary: 'Subscribe to new-post emails (sends a confirmation email)' })
  @ApiBody({ type: SubscribeNewsletterDto })
  subscribe(@Body() dto: SubscribeNewsletterDto, @Req() req: Request & { user?: JwtPayload }) {
    return this.newsletter.subscribe(dto.email, req.user?.sub);
  }

  @Public()
  @Post('newsletter/confirm')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Confirm a subscription with the token from the email link' })
  @ApiBody({ type: NewsletterTokenDto })
  confirmSubscription(@Body() dto: NewsletterTokenDto) {
    return this.newsletter.confirm(dto.token);
  }

  @Public()
  @Post('newsletter/unsubscribe')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Unsubscribe with the token from any newsletter email' })
  @ApiBody({ type: NewsletterTokenDto })
  unsubscribe(@Body() dto: NewsletterTokenDto) {
    return this.newsletter.unsubscribe(dto.token);
  }
}
