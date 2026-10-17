import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AuditCategory,
  BlogCommentStatus,
  BlogPost,
  BlogPostStatus,
  CampaignStatus,
  NotificationType,
  Prisma,
  UserRole,
} from '@prisma/client';

import { PrismaService } from '../../common/services/prisma.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { sanitizeHtml, sanitizePlainText } from '../../common/utils/sanitize.util';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { NotificationsService } from '../notifications/notifications.service';
import {
  AdminBlogPostQueryDto,
  CreateBlogPostDto,
  PublicBlogPostQueryDto,
  PublishBlogPostDto,
  UpdateBlogPostDto,
} from './dto/blog-post.dto';
import {
  buildExcerpt,
  cloudinaryImagePrefix,
  escapeXml,
  estimateReadingTime,
  findDisallowedImageSources,
  isAllowedImageUrl,
  signPreviewToken,
  stripHtml,
  toBlogSlug,
  verifyPreviewToken,
} from './blog.util';
import {
  AUTHOR_SELECT,
  CATEGORY_SELECT,
  POST_SUMMARY_SELECT,
  SERIES_SELECT,
  TAG_SELECT,
  blogReferralSource,
  publicPostWhere,
} from './blog.selects';
import { BlogCacheService } from './blog-cache.service';
import { BlogViewsService } from './blog-views.service';
import { BlogNewsletterService } from './blog-newsletter.service';

const RELATED_POSTS_LIMIT = 3;
const SEARCH_CANDIDATE_LIMIT = 500;
const FEED_ITEM_LIMIT = 20;
const MAX_REVISIONS_KEPT = 50;

export interface PostWriteOptions {
  // Editor / campaigner contributions can't feature posts or control newsletter sends.
  contributor?: boolean;
}

@Injectable()
export class BlogPostsService {
  private readonly logger = new Logger(BlogPostsService.name);
  private readonly imagePrefix: string | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    private readonly config: ConfigService,
    private readonly cache: BlogCacheService,
    private readonly views: BlogViewsService,
    private readonly newsletter: BlogNewsletterService,
    private readonly notifications: NotificationsService,
  ) {
    this.imagePrefix = cloudinaryImagePrefix(this.config.get<string>('CLOUDINARY_URL'));
  }

  private get appUrl(): string {
    return this.config.get<string>('APP_URL', 'https://infaq.ng');
  }

  // ── Public: list published posts ──────────────────────────────────────────

  async listPublished(query: PublicBlogPostQueryDto) {
    const key = `list:${JSON.stringify([
      query.category,
      query.tag,
      query.search,
      query.featured,
      query.sort,
      query.page,
      query.limit,
    ])}`;
    return this.cache.wrap(key, () => this.loadPublishedList(query));
  }

  private async loadPublishedList(query: PublicBlogPostQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 12;
    const { skip, take } = paginate(page, limit);

    const where: Prisma.BlogPostWhereInput = {
      ...publicPostWhere(),
      ...(query.category && { category: { slug: query.category } }),
      ...(query.tag && { tags: { some: { slug: query.tag } } }),
      ...(query.featured !== undefined && { isFeatured: query.featured }),
    };

    if (query.search) {
      // Relevance-ranked full-text search; filters are applied on top of the ranked ids.
      const ranked = await this.searchPublishedPostIds(query.search);
      const order = new Map(ranked.map((r, i) => [r.id, i]));
      const matches = await this.prisma.blogPost.findMany({
        where: { ...where, id: { in: ranked.map((r) => r.id) } },
        select: POST_SUMMARY_SELECT,
      });
      matches.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
      return buildPaginatedResponse(matches.slice(skip, skip + take), matches.length, page, limit);
    }

    const orderBy: Prisma.BlogPostOrderByWithRelationInput[] =
      query.sort === 'popular'
        ? [{ viewCount: 'desc' }, { publishedAt: 'desc' }]
        : [{ publishedAt: 'desc' }];

    const [posts, total] = await this.prisma.$transaction([
      this.prisma.blogPost.findMany({ where, orderBy, skip, take, select: POST_SUMMARY_SELECT }),
      this.prisma.blogPost.count({ where }),
    ]);

    return buildPaginatedResponse(posts, total, page, limit);
  }

  // Postgres full-text search over the generated, GIN-indexed "searchVector" column (title
  // weighted above excerpt above body). websearch_to_tsquery accepts free-form user input
  // safely ("quoted phrases", -exclusions, OR). The ILIKE arm catches partial words in titles
  // that stemming misses, e.g. "zak" while typing.
  private async searchPublishedPostIds(search: string) {
    const likePattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    return this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id"
      FROM "BlogPost"
      WHERE "deletedAt" IS NULL
        AND "status" = 'PUBLISHED'
        AND "publishedAt" <= NOW()
        AND ("searchVector" @@ websearch_to_tsquery('english', ${search})
             OR "title" ILIKE ${likePattern})
      ORDER BY ts_rank("searchVector", websearch_to_tsquery('english', ${search})) DESC,
               "publishedAt" DESC
      LIMIT ${SEARCH_CANDIDATE_LIMIT}
    `;
  }

  // ── Public: single published post ─────────────────────────────────────────

  async getPublishedBySlug(slug: string, client?: ClientInfo) {
    const post = await this.cache.wrap(`post:${slug}`, () => this.loadPublishedPost(slug));
    // View counting happens outside the cache so every request is considered; it is
    // fire-and-forget so a slow Redis/DB never delays the page.
    if (client) void this.views.recordView(post.id, client);
    return post;
  }

  private async loadPublishedPost(slug: string) {
    const now = new Date();
    const include = {
      author: { select: { ...AUTHOR_SELECT, bio: true } },
      category: { select: CATEGORY_SELECT },
      tags: { select: TAG_SELECT },
      series: { select: SERIES_SELECT },
      campaign: {
        select: {
          id: true,
          slug: true,
          title: true,
          tagline: true,
          coverImages: true,
          status: true,
          deletedAt: true,
        },
      },
      _count: { select: { comments: { where: { status: BlogCommentStatus.APPROVED } } } },
    } satisfies Prisma.BlogPostInclude;

    let post = await this.prisma.blogPost.findFirst({
      where: { ...publicPostWhere(now), slug },
      include,
    });
    // An old slug from before a rename: serve the post and tell the client to redirect.
    const redirected = !post;
    if (!post) {
      post = await this.prisma.blogPost.findFirst({
        where: { ...publicPostWhere(now), previousSlugs: { has: slug } },
        include,
      });
    }
    if (!post) throw new NotFoundException('Blog post not found');

    const [previous, next, seriesPosts] = await Promise.all([
      this.prisma.blogPost.findFirst({
        where: { ...publicPostWhere(now), publishedAt: { lt: post.publishedAt! } },
        orderBy: { publishedAt: 'desc' },
        select: { slug: true, title: true },
      }),
      this.prisma.blogPost.findFirst({
        where: { ...publicPostWhere(now), publishedAt: { gt: post.publishedAt!, lte: now } },
        orderBy: { publishedAt: 'asc' },
        select: { slug: true, title: true },
      }),
      post.seriesId
        ? this.prisma.blogPost.findMany({
            where: { ...publicPostWhere(now), seriesId: post.seriesId },
            orderBy: [{ seriesOrder: { sort: 'asc', nulls: 'last' } }, { publishedAt: 'asc' }],
            select: { slug: true, title: true, seriesOrder: true },
          })
        : Promise.resolve([]),
    ]);

    const {
      campaign,
      _count,
      series,
      // Internal workflow/plumbing fields never leave the admin API.
      previousSlugs: _previousSlugs,
      previewTokenVersion: _previewTokenVersion,
      reviewNote: _reviewNote,
      reviewedById: _reviewedById,
      reviewedAt: _reviewedAt,
      submittedAt: _submittedAt,
      sendNewsletter: _sendNewsletter,
      newsletterSentAt: _newsletterSentAt,
      deletedAt: _deletedAt,
      ...rest
    } = post;
    // Only surface the campaign CTA while donors can actually give to it.
    const isCampaignLive =
      !!campaign && !campaign.deletedAt && campaign.status === CampaignStatus.LIVE;

    return {
      ...rest,
      redirectFrom: redirected ? slug : null,
      campaign: isCampaignLive
        ? {
            id: campaign.id,
            slug: campaign.slug,
            title: campaign.title,
            tagline: campaign.tagline,
            coverImages: campaign.coverImages,
            referralSource: blogReferralSource(post.id),
          }
        : null,
      series: series ? { ...series, posts: seriesPosts } : null,
      commentCount: _count.comments,
      previous,
      next,
    };
  }

  // ── Public: related posts (same category or shared tags) ──────────────────

  async getRelated(slug: string) {
    return this.cache.wrap(`related:${slug}`, () => this.loadRelated(slug));
  }

  private async loadRelated(slug: string) {
    const post = await this.prisma.blogPost.findFirst({
      where: { ...publicPostWhere(), OR: [{ slug }, { previousSlugs: { has: slug } }] },
      select: { id: true, categoryId: true, tags: { select: { id: true } } },
    });
    if (!post) throw new NotFoundException('Blog post not found');

    const tagIds = post.tags.map((t) => t.id);
    const relatedFilters: Prisma.BlogPostWhereInput[] = [
      ...(post.categoryId ? [{ categoryId: post.categoryId }] : []),
      ...(tagIds.length ? [{ tags: { some: { id: { in: tagIds } } } }] : []),
    ];

    const related = relatedFilters.length
      ? await this.prisma.blogPost.findMany({
          where: { ...publicPostWhere(), id: { not: post.id }, OR: relatedFilters },
          orderBy: { publishedAt: 'desc' },
          take: RELATED_POSTS_LIMIT,
          select: POST_SUMMARY_SELECT,
        })
      : [];

    if (related.length >= RELATED_POSTS_LIMIT) return related;

    // Top up with the latest posts so the "read next" rail is never empty.
    const filler = await this.prisma.blogPost.findMany({
      where: {
        ...publicPostWhere(),
        id: { notIn: [post.id, ...related.map((p) => p.id)] },
      },
      orderBy: { publishedAt: 'desc' },
      take: RELATED_POSTS_LIMIT - related.length,
      select: POST_SUMMARY_SELECT,
    });
    return [...related, ...filler];
  }

  // ── Public: RSS feed & sitemap data ───────────────────────────────────────

  async getRssFeed(): Promise<string> {
    return this.cache.wrap('feed', async () => {
      const posts = await this.prisma.blogPost.findMany({
        where: publicPostWhere(),
        orderBy: { publishedAt: 'desc' },
        take: FEED_ITEM_LIMIT,
        select: {
          id: true,
          slug: true,
          title: true,
          excerpt: true,
          publishedAt: true,
          coverImageUrl: true,
          author: { select: { firstName: true, lastName: true } },
          category: { select: { name: true } },
          tags: { select: { name: true } },
        },
      });

      const blogUrl = `${this.appUrl}/blog`;
      const items = posts.map((p) => {
        const link = `${blogUrl}/${p.slug}`;
        const author = [p.author.firstName, p.author.lastName].filter(Boolean).join(' ');
        const categories = [p.category?.name, ...p.tags.map((t) => t.name)].filter(
          (c): c is string => !!c,
        );
        return [
          '    <item>',
          `      <title>${escapeXml(p.title)}</title>`,
          `      <link>${escapeXml(link)}</link>`,
          `      <guid isPermaLink="false">${p.id}</guid>`,
          `      <pubDate>${p.publishedAt!.toUTCString()}</pubDate>`,
          `      <description>${escapeXml(p.excerpt)}</description>`,
          ...(author ? [`      <dc:creator>${escapeXml(author)}</dc:creator>`] : []),
          ...categories.map((c) => `      <category>${escapeXml(c)}</category>`),
          ...(p.coverImageUrl
            ? [
                `      <enclosure url="${escapeXml(p.coverImageUrl)}" type="image/jpeg" length="0"/>`,
              ]
            : []),
          '    </item>',
        ].join('\n');
      });

      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">',
        '  <channel>',
        '    <title>infaq.ng Blog</title>',
        `    <link>${escapeXml(blogUrl)}</link>`,
        '    <description>Impact stories, announcements and guides on Islamic giving from infaq.ng</description>',
        '    <language>en</language>',
        `    <atom:link href="${escapeXml(`${this.config.get('API_URL', '')}/api/v1/blog/feed.xml`)}" rel="self" type="application/rss+xml"/>`,
        ...(posts[0]
          ? [`    <lastBuildDate>${posts[0].publishedAt!.toUTCString()}</lastBuildDate>`]
          : []),
        ...items,
        '  </channel>',
        '</rss>',
      ].join('\n');
    });
  }

  async getSitemapEntries() {
    return this.cache.wrap('sitemap', async () => {
      const [posts, categories, tags, series] = await Promise.all([
        this.prisma.blogPost.findMany({
          where: publicPostWhere(),
          orderBy: { publishedAt: 'desc' },
          select: { slug: true, updatedAt: true, publishedAt: true },
        }),
        this.prisma.blogCategory.findMany({
          where: { posts: { some: publicPostWhere() } },
          select: { slug: true, updatedAt: true },
        }),
        this.prisma.blogTag.findMany({
          where: { posts: { some: publicPostWhere() } },
          select: { slug: true },
        }),
        this.prisma.blogSeries.findMany({
          where: { posts: { some: publicPostWhere() } },
          select: { slug: true, updatedAt: true },
        }),
      ]);
      return { posts, categories, tags, series };
    });
  }

  // ── Draft preview links ───────────────────────────────────────────────────

  async createPreviewLink(
    postId: string,
    actorId: string,
    expiresInHours: number,
    clientInfo?: ClientInfo,
  ) {
    const post = await this.findActive(postId);
    const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);
    const token = signPreviewToken(
      post.id,
      post.previewTokenVersion,
      Math.floor(expiresAt.getTime() / 1000),
      this.previewSecret(),
    );

    await this.auditLogs.log({
      actorId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_PREVIEW_LINK_CREATED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Created a ${expiresInHours}h preview link for "${post.title}"`,
      metadata: { expiresAt: expiresAt.toISOString() },
      ...clientInfo,
    });

    return { token, url: `${this.appUrl}/blog/preview/${token}`, expiresAt };
  }

  async revokePreviewLinks(postId: string, actorId: string, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);
    await this.prisma.blogPost.update({
      where: { id: postId },
      data: { previewTokenVersion: { increment: 1 } },
    });

    await this.auditLogs.log({
      actorId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_PREVIEW_LINKS_REVOKED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Revoked all preview links for "${post.title}"`,
      ...clientInfo,
    });

    return { id: postId, revoked: true };
  }

  async getPreview(token: string) {
    const claims = verifyPreviewToken(token, this.previewSecret());
    // Same response for forged, expired and revoked links.
    const notFound = new NotFoundException('Preview link is invalid or has expired');
    if (!claims) throw notFound;

    const post = await this.prisma.blogPost.findFirst({
      where: { id: claims.postId, deletedAt: null },
      include: {
        author: { select: { ...AUTHOR_SELECT, bio: true } },
        category: { select: CATEGORY_SELECT },
        tags: { select: TAG_SELECT },
        series: { select: SERIES_SELECT },
        campaign: {
          select: { id: true, slug: true, title: true, tagline: true, coverImages: true },
        },
      },
    });
    if (!post || post.previewTokenVersion !== claims.version) throw notFound;

    return {
      id: post.id,
      slug: post.slug,
      title: post.title,
      excerpt: post.excerpt,
      content: post.content,
      coverImageUrl: post.coverImageUrl,
      coverImageAlt: post.coverImageAlt,
      readingTimeMinutes: post.readingTimeMinutes,
      status: post.status,
      publishedAt: post.publishedAt,
      author: post.author,
      category: post.category,
      tags: post.tags,
      series: post.series,
      campaign: post.campaign,
      isPreview: true,
    };
  }

  private previewSecret(): string {
    const secret =
      // `||`, not `??`: an empty `BLOG_PREVIEW_SECRET=` line must fall back too, or links
      // would be signed with a publicly known key.
      this.config.get<string>('BLOG_PREVIEW_SECRET') ||
      this.config.getOrThrow<string>('JWT_SECRET');
    // Domain-separate from JWT signing when falling back to the shared secret.
    return `blog-preview:${secret}`;
  }

  // ── Admin: list all posts ─────────────────────────────────────────────────

  async adminList(query: AdminBlogPostQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { skip, take } = paginate(page, limit);

    const where: Prisma.BlogPostWhereInput = {
      deletedAt: null,
      ...(query.status && { status: query.status }),
      ...(query.categoryId && { categoryId: query.categoryId }),
      ...(query.search && {
        OR: [
          { title: { contains: query.search, mode: 'insensitive' } },
          { excerpt: { contains: query.search, mode: 'insensitive' } },
        ],
      }),
    };

    const [posts, total] = await this.prisma.$transaction([
      this.prisma.blogPost.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
        select: {
          ...POST_SUMMARY_SELECT,
          status: true,
          allowComments: true,
          sendNewsletter: true,
          newsletterSentAt: true,
          submittedAt: true,
          reviewNote: true,
          createdAt: true,
          updatedAt: true,
          _count: { select: { comments: true } },
        },
      }),
      this.prisma.blogPost.count({ where }),
    ]);

    return buildPaginatedResponse(posts, total, page, limit);
  }

  // ── Admin: get any post by id (incl. drafts) ──────────────────────────────

  async adminGetOne(postId: string) {
    const post = await this.prisma.blogPost.findFirst({
      where: { id: postId, deletedAt: null },
      include: {
        author: { select: { ...AUTHOR_SELECT, email: true } },
        reviewedBy: { select: AUTHOR_SELECT },
        category: { select: CATEGORY_SELECT },
        tags: { select: TAG_SELECT },
        series: { select: SERIES_SELECT },
        campaign: { select: { id: true, slug: true, title: true, status: true } },
        _count: { select: { comments: true, revisions: true } },
      },
    });
    if (!post) throw new NotFoundException('Blog post not found');
    return post;
  }

  // ── Create ────────────────────────────────────────────────────────────────

  async create(
    authorId: string,
    dto: CreateBlogPostDto,
    clientInfo?: ClientInfo,
    options: PostWriteOptions = {},
  ) {
    await this.assertReferencesExist(dto);

    const title = sanitizePlainText(dto.title).trim();
    const content = sanitizeHtml(dto.content);
    this.assertImagesAllowed(dto.coverImageUrl, content);
    const slug = await this.resolveSlug(dto.slug, title);
    const excerpt = dto.excerpt ? sanitizePlainText(dto.excerpt).trim() : buildExcerpt(content);

    const post = await this.prisma.blogPost.create({
      data: {
        slug,
        title,
        content,
        excerpt,
        readingTimeMinutes: estimateReadingTime(content),
        coverImageUrl: dto.coverImageUrl,
        coverImageAlt: dto.coverImageAlt && sanitizePlainText(dto.coverImageAlt),
        isFeatured: options.contributor ? false : (dto.isFeatured ?? false),
        allowComments: dto.allowComments ?? true,
        sendNewsletter: options.contributor ? true : (dto.sendNewsletter ?? true),
        metaTitle: dto.metaTitle && sanitizePlainText(dto.metaTitle),
        metaDescription: dto.metaDescription && sanitizePlainText(dto.metaDescription),
        authorId,
        categoryId: dto.categoryId,
        campaignId: dto.campaignId,
        seriesId: dto.seriesId,
        seriesOrder: dto.seriesOrder,
        ...(dto.tags?.length && { tags: { connectOrCreate: this.tagConnectOrCreate(dto.tags) } }),
        revisions: { create: { version: 1, title, excerpt, content, editedById: authorId } },
      },
      include: { tags: { select: TAG_SELECT }, category: { select: CATEGORY_SELECT } },
    });

    this.logger.log(`Blog post created: id=${post.id} slug=${slug} authorId=${authorId}`);

    await this.auditLogs.log({
      actorId: authorId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_CREATED,
      targetType: 'BlogPost',
      targetId: post.id,
      description: `Created blog post "${title}"`,
      metadata: { slug, contributor: !!options.contributor },
      ...clientInfo,
    });

    return post;
  }

  // ── Update ────────────────────────────────────────────────────────────────

  async update(
    postId: string,
    actorId: string,
    dto: UpdateBlogPostDto,
    clientInfo?: ClientInfo,
    options: PostWriteOptions = {},
  ) {
    const existing = await this.findActive(postId);
    await this.assertReferencesExist(dto);

    const data: Prisma.BlogPostUncheckedUpdateInput = {};

    if (dto.title !== undefined) data.title = sanitizePlainText(dto.title).trim();
    if (dto.slug !== undefined && dto.slug !== existing.slug) {
      data.slug = await this.resolveSlug(dto.slug, dto.slug, postId);
      data.previousSlugs = this.nextPreviousSlugs(existing, data.slug);
    }
    if (dto.content !== undefined) {
      const content = sanitizeHtml(dto.content);
      data.content = content;
      data.readingTimeMinutes = estimateReadingTime(content);
      // Keep an auto-derived excerpt in sync unless one is supplied in the same request.
      if (dto.excerpt === undefined && existing.excerpt === buildExcerpt(existing.content)) {
        data.excerpt = buildExcerpt(content);
      }
    }
    if (dto.excerpt !== undefined) {
      data.excerpt = dto.excerpt
        ? sanitizePlainText(dto.excerpt).trim()
        : buildExcerpt((data.content as string | undefined) ?? existing.content);
    }
    this.assertImagesAllowed(dto.coverImageUrl ?? undefined, data.content as string | undefined);

    // `null` explicitly clears these optional fields; `undefined` leaves them untouched.
    if (dto.coverImageUrl !== undefined) data.coverImageUrl = dto.coverImageUrl;
    if (dto.coverImageAlt !== undefined) {
      data.coverImageAlt = dto.coverImageAlt && sanitizePlainText(dto.coverImageAlt);
    }
    if (dto.metaTitle !== undefined) {
      data.metaTitle = dto.metaTitle && sanitizePlainText(dto.metaTitle);
    }
    if (dto.metaDescription !== undefined) {
      data.metaDescription = dto.metaDescription && sanitizePlainText(dto.metaDescription);
    }
    if (dto.categoryId !== undefined) data.categoryId = dto.categoryId;
    if (dto.campaignId !== undefined) data.campaignId = dto.campaignId;
    if (dto.seriesId !== undefined) data.seriesId = dto.seriesId;
    if (dto.seriesOrder !== undefined) data.seriesOrder = dto.seriesOrder;
    if (dto.allowComments !== undefined) data.allowComments = dto.allowComments;
    if (!options.contributor) {
      if (dto.isFeatured !== undefined) data.isFeatured = dto.isFeatured;
      if (dto.sendNewsletter !== undefined) data.sendNewsletter = dto.sendNewsletter;
    }
    if (dto.tags !== undefined) {
      data.tags = { set: [], connectOrCreate: this.tagConnectOrCreate(dto.tags ?? []) };
    }

    const contentChanged =
      (data.title !== undefined && data.title !== existing.title) ||
      (data.excerpt !== undefined && data.excerpt !== existing.excerpt) ||
      (data.content !== undefined && data.content !== existing.content);

    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data,
      include: { tags: { select: TAG_SELECT }, category: { select: CATEGORY_SELECT } },
    });

    if (contentChanged) await this.recordRevision(updated, actorId);
    await this.cache.invalidate();

    await this.auditLogs.log({
      actorId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_UPDATED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Updated blog post "${updated.title}"`,
      metadata: {
        fields: Object.keys(dto),
        ...(data.slug && { previousSlug: existing.slug, slug: data.slug }),
      },
      ...clientInfo,
    });

    return updated;
  }

  // ── Revisions ─────────────────────────────────────────────────────────────

  // Each revision is a full snapshot of title/excerpt/content as saved by `editedBy`; the
  // newest revision always matches the live post.
  private async recordRevision(
    post: Pick<BlogPost, 'id' | 'title' | 'excerpt' | 'content'>,
    editorId: string,
  ) {
    const latest = await this.prisma.blogPostRevision.findFirst({
      where: { postId: post.id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;

    await this.prisma.blogPostRevision.create({
      data: {
        postId: post.id,
        version,
        title: post.title,
        excerpt: post.excerpt,
        content: post.content,
        editedById: editorId,
      },
    });

    if (version > MAX_REVISIONS_KEPT) {
      await this.prisma.blogPostRevision.deleteMany({
        where: { postId: post.id, version: { lte: version - MAX_REVISIONS_KEPT } },
      });
    }
  }

  async listRevisions(postId: string) {
    await this.findActive(postId);
    return this.prisma.blogPostRevision.findMany({
      where: { postId },
      orderBy: { version: 'desc' },
      select: {
        id: true,
        version: true,
        title: true,
        createdAt: true,
        editedBy: { select: AUTHOR_SELECT },
      },
    });
  }

  async getRevision(postId: string, revisionId: string) {
    const revision = await this.prisma.blogPostRevision.findFirst({
      where: { id: revisionId, postId },
      include: { editedBy: { select: AUTHOR_SELECT } },
    });
    if (!revision) throw new NotFoundException('Revision not found');
    return revision;
  }

  async restoreRevision(
    postId: string,
    revisionId: string,
    adminId: string,
    clientInfo?: ClientInfo,
  ) {
    await this.findActive(postId);
    const revision = await this.getRevision(postId, revisionId);

    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data: {
        title: revision.title,
        excerpt: revision.excerpt,
        content: revision.content,
        readingTimeMinutes: estimateReadingTime(revision.content),
      },
    });
    await this.recordRevision(updated, adminId);
    await this.cache.invalidate();

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_REVISION_RESTORED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Restored "${updated.title}" to revision ${revision.version}`,
      metadata: { revisionId, version: revision.version },
      ...clientInfo,
    });

    return updated;
  }

  // ── Review workflow ───────────────────────────────────────────────────────

  async submitForReview(postId: string, authorId: string, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);
    if (post.status !== BlogPostStatus.DRAFT) {
      throw new BadRequestException(`Cannot submit a post with status ${post.status}`);
    }

    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data: { status: BlogPostStatus.PENDING_REVIEW, submittedAt: new Date() },
    });

    const admins = await this.prisma.user.findMany({
      where: { role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] }, deletedAt: null },
      select: { id: true },
    });
    await Promise.all(
      admins.map((admin) =>
        this.notifications.createNotification({
          userId: admin.id,
          type: NotificationType.BLOG_POST_SUBMITTED,
          title: 'Blog post awaiting review',
          body: `"${post.title}" has been submitted for review.`,
          metadata: { postId },
        }),
      ),
    );

    await this.auditLogs.log({
      actorId: authorId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_SUBMITTED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Submitted blog post "${post.title}" for review`,
      ...clientInfo,
    });

    return updated;
  }

  async withdrawSubmission(postId: string, authorId: string, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);
    if (post.status !== BlogPostStatus.PENDING_REVIEW) {
      throw new BadRequestException('Only posts pending review can be withdrawn');
    }

    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data: { status: BlogPostStatus.DRAFT, submittedAt: null },
    });

    await this.auditLogs.log({
      actorId: authorId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_WITHDRAWN,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Withdrew blog post "${post.title}" from review`,
      ...clientInfo,
    });

    return updated;
  }

  async requestChanges(postId: string, adminId: string, note: string, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);
    if (post.status !== BlogPostStatus.PENDING_REVIEW) {
      throw new BadRequestException('Only posts pending review can be sent back');
    }
    const reviewNote = sanitizePlainText(note).trim();

    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data: {
        status: BlogPostStatus.DRAFT,
        reviewNote,
        reviewedById: adminId,
        reviewedAt: new Date(),
      },
    });

    await this.notifications.createNotification({
      userId: post.authorId,
      type: NotificationType.BLOG_POST_REVIEWED,
      title: 'Changes requested on your blog post',
      body: `"${post.title}" needs a few changes before it can be published: ${reviewNote}`,
      metadata: { postId },
    });

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_CHANGES_REQUESTED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Requested changes on blog post "${post.title}"`,
      metadata: { note: reviewNote },
      ...clientInfo,
    });

    return updated;
  }

  // ── Admin: publish / schedule ─────────────────────────────────────────────

  async publish(postId: string, adminId: string, dto: PublishBlogPostDto, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);
    const publishedAt = dto.publishedAt ? new Date(dto.publishedAt) : new Date();
    const isScheduled = publishedAt.getTime() > Date.now();

    if (post.status === BlogPostStatus.PUBLISHED && !dto.publishedAt) {
      throw new BadRequestException('Post is already published');
    }

    const wasPendingReview = post.status === BlogPostStatus.PENDING_REVIEW;
    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data: {
        status: BlogPostStatus.PUBLISHED,
        publishedAt,
        ...(dto.sendNewsletter !== undefined && { sendNewsletter: dto.sendNewsletter }),
        ...(wasPendingReview && {
          reviewedById: adminId,
          reviewedAt: new Date(),
          reviewNote: null,
        }),
      },
    });
    await this.cache.invalidate();
    if (!isScheduled) await this.newsletter.triggerDispatch();

    this.logger.log(
      `Blog post ${isScheduled ? 'scheduled' : 'published'}: id=${postId} publishedAt=${publishedAt.toISOString()}`,
    );

    if (post.authorId !== adminId) {
      await this.notifications.createNotification({
        userId: post.authorId,
        type: NotificationType.BLOG_POST_REVIEWED,
        title: isScheduled ? 'Your blog post is scheduled' : 'Your blog post is live',
        body: isScheduled
          ? `"${post.title}" will be published on ${publishedAt.toUTCString()}.`
          : `"${post.title}" has been published.`,
        metadata: { postId, slug: post.slug },
      });
    }

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_PUBLISHED,
      targetType: 'BlogPost',
      targetId: postId,
      description: isScheduled
        ? `Scheduled blog post "${post.title}" for ${publishedAt.toISOString()}`
        : `Published blog post "${post.title}"`,
      metadata: { publishedAt: publishedAt.toISOString(), scheduled: isScheduled },
      ...clientInfo,
    });

    return updated;
  }

  // ── Admin: unpublish (back to draft) ──────────────────────────────────────

  async unpublish(postId: string, adminId: string, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);
    if (post.status !== BlogPostStatus.PUBLISHED) {
      throw new BadRequestException(`Cannot unpublish a post with status ${post.status}`);
    }

    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data: { status: BlogPostStatus.DRAFT, publishedAt: null },
    });
    await this.cache.invalidate();

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_UNPUBLISHED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Unpublished blog post "${post.title}"`,
      ...clientInfo,
    });

    return updated;
  }

  // ── Admin: archive ────────────────────────────────────────────────────────

  async archive(postId: string, adminId: string, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);
    if (post.status === BlogPostStatus.ARCHIVED) {
      throw new BadRequestException('Post is already archived');
    }

    const updated = await this.prisma.blogPost.update({
      where: { id: postId },
      data: { status: BlogPostStatus.ARCHIVED, isFeatured: false },
    });
    await this.cache.invalidate();

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_ARCHIVED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Archived blog post "${post.title}"`,
      ...clientInfo,
    });

    return updated;
  }

  // ── Delete (soft) ─────────────────────────────────────────────────────────

  async remove(postId: string, actorId: string, clientInfo?: ClientInfo) {
    const post = await this.findActive(postId);

    // Release the slug (and any redirect slugs) so new posts can reuse them; the original
    // is kept in the audit log.
    await this.prisma.blogPost.update({
      where: { id: postId },
      data: {
        deletedAt: new Date(),
        slug: `${post.slug}--deleted-${post.id}`,
        previousSlugs: [],
      },
    });
    await this.cache.invalidate();

    this.logger.log(`Blog post deleted: id=${postId} actorId=${actorId}`);

    await this.auditLogs.log({
      actorId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_POST_DELETED,
      targetType: 'BlogPost',
      targetId: postId,
      description: `Deleted blog post "${post.title}"`,
      metadata: { slug: post.slug, status: post.status },
      ...clientInfo,
    });

    return { id: postId, deleted: true };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  async findActive(postId: string) {
    const post = await this.prisma.blogPost.findFirst({ where: { id: postId, deletedAt: null } });
    if (!post) throw new NotFoundException('Blog post not found');
    return post;
  }

  private async assertReferencesExist(refs: {
    categoryId?: string | null;
    campaignId?: string | null;
    seriesId?: string | null;
  }) {
    if (refs.categoryId) {
      const category = await this.prisma.blogCategory.findUnique({
        where: { id: refs.categoryId },
        select: { id: true },
      });
      if (!category) throw new BadRequestException('Blog category not found');
    }
    if (refs.campaignId) {
      const campaign = await this.prisma.campaign.findFirst({
        where: { id: refs.campaignId, deletedAt: null },
        select: { id: true },
      });
      if (!campaign) throw new BadRequestException('Campaign not found');
    }
    if (refs.seriesId) {
      const series = await this.prisma.blogSeries.findUnique({
        where: { id: refs.seriesId },
        select: { id: true },
      });
      if (!series) throw new BadRequestException('Blog series not found');
    }
  }

  private assertImagesAllowed(coverImageUrl: string | undefined, content: string | undefined) {
    const rejected = [
      ...(coverImageUrl && !isAllowedImageUrl(coverImageUrl, this.imagePrefix)
        ? [coverImageUrl]
        : []),
      ...(content ? findDisallowedImageSources(content, this.imagePrefix) : []),
    ];
    if (rejected.length) {
      throw new BadRequestException({
        message: 'Images must be uploaded through infaq.ng (POST /uploads/signed-url, type "blog")',
        rejectedImages: rejected,
      });
    }
  }

  // A slug is taken if another live post uses it now or redirects from it. An explicitly
  // requested slug must be free (409 otherwise); a title-derived one gets a numeric suffix.
  private async resolveSlug(
    requested: string | undefined,
    title: string,
    excludeId?: string,
  ): Promise<string> {
    const isTaken = async (slug: string) => {
      const found = await this.prisma.blogPost.findFirst({
        where: {
          OR: [{ slug }, { previousSlugs: { has: slug } }],
          ...(excludeId && { id: { not: excludeId } }),
        },
        select: { id: true },
      });
      return !!found;
    };

    if (requested) {
      if (await isTaken(requested)) throw new ConflictException('Slug is already in use');
      return requested;
    }

    const base = toBlogSlug(stripHtml(title));
    if (!base) throw new BadRequestException('Could not derive a slug from the title');

    for (let suffix = 1; suffix <= 50; suffix++) {
      const candidate = suffix === 1 ? base : `${base}-${suffix}`;
      if (!(await isTaken(candidate))) return candidate;
    }
    throw new ConflictException('Could not generate a unique slug — please provide one');
  }

  // Only slugs that were ever public need to keep redirecting; renaming a draft is free.
  private nextPreviousSlugs(existing: BlogPost, newSlug: string): string[] {
    const wasPublic =
      existing.status === BlogPostStatus.PUBLISHED || existing.status === BlogPostStatus.ARCHIVED;
    const kept = existing.previousSlugs.filter((s) => s !== newSlug);
    return wasPublic && !kept.includes(existing.slug) ? [...kept, existing.slug] : kept;
  }

  private tagConnectOrCreate(names: string[]) {
    const bySlug = new Map<string, string>();
    for (const raw of names) {
      const name = sanitizePlainText(raw).trim();
      const slug = toBlogSlug(name);
      if (slug && !bySlug.has(slug)) bySlug.set(slug, name);
    }
    return [...bySlug].map(([slug, name]) => ({ where: { slug }, create: { slug, name } }));
  }
}
