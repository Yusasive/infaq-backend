import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditCategory, Prisma } from '@prisma/client';

import { PrismaService } from '../../common/services/prisma.service';
import { sanitizePlainText } from '../../common/utils/sanitize.util';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import {
  CreateBlogCategoryDto,
  CreateBlogSeriesDto,
  CreateBlogTagDto,
  UpdateBlogCategoryDto,
  UpdateBlogSeriesDto,
  UpdateBlogTagDto,
} from './dto/blog-taxonomy.dto';
import { cloudinaryImagePrefix, isAllowedImageUrl, toBlogSlug } from './blog.util';
import { POST_SUMMARY_SELECT, publicPostWhere } from './blog.selects';
import { BlogCacheService } from './blog-cache.service';

// Counts on public endpoints only include posts a reader could actually open.
const publishedPostFilter = (): Prisma.BlogPostWhereInput => publicPostWhere();

@Injectable()
export class BlogTaxonomyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    private readonly cache: BlogCacheService,
    private readonly config: ConfigService,
  ) {}

  // ── Categories ────────────────────────────────────────────────────────────

  async listCategories(publicOnly: boolean) {
    if (publicOnly) return this.cache.wrap('categories', () => this.loadCategories(true));
    return this.loadCategories(false);
  }

  private async loadCategories(publicOnly: boolean) {
    const categories = await this.prisma.blogCategory.findMany({
      orderBy: { name: 'asc' },
      include: {
        _count: {
          select: {
            posts: { where: publicOnly ? publishedPostFilter() : { deletedAt: null } },
          },
        },
      },
    });
    return categories.map(({ _count, ...category }) => ({
      ...category,
      postCount: _count.posts,
    }));
  }

  async getCategoryBySlug(slug: string) {
    const category = await this.prisma.blogCategory.findUnique({ where: { slug } });
    if (!category) throw new NotFoundException('Blog category not found');
    return category;
  }

  async createCategory(adminId: string, dto: CreateBlogCategoryDto, clientInfo?: ClientInfo) {
    const name = sanitizePlainText(dto.name).trim();
    const category = await this.withUniqueGuard('category', () =>
      this.prisma.blogCategory.create({
        data: {
          name,
          slug: this.requireSlug(name),
          description: dto.description && sanitizePlainText(dto.description),
        },
      }),
    );

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_CATEGORY_CREATED,
      targetType: 'BlogCategory',
      targetId: category.id,
      description: `Created blog category "${name}"`,
      ...clientInfo,
    });

    return category;
  }

  async updateCategory(
    categoryId: string,
    adminId: string,
    dto: UpdateBlogCategoryDto,
    clientInfo?: ClientInfo,
  ) {
    await this.findCategory(categoryId);
    const name = dto.name !== undefined ? sanitizePlainText(dto.name).trim() : undefined;

    const updated = await this.withUniqueGuard('category', () =>
      this.prisma.blogCategory.update({
        where: { id: categoryId },
        data: {
          ...(name !== undefined && { name, slug: this.requireSlug(name) }),
          ...(dto.description !== undefined && {
            description: dto.description && sanitizePlainText(dto.description),
          }),
        },
      }),
    );

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_CATEGORY_UPDATED,
      targetType: 'BlogCategory',
      targetId: categoryId,
      description: `Updated blog category "${updated.name}"`,
      metadata: { fields: Object.keys(dto) },
      ...clientInfo,
    });

    return updated;
  }

  // Posts in the category are kept and become uncategorised (FK is ON DELETE SET NULL).
  async deleteCategory(categoryId: string, adminId: string, clientInfo?: ClientInfo) {
    const category = await this.findCategory(categoryId);
    await this.prisma.blogCategory.delete({ where: { id: categoryId } });

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_CATEGORY_DELETED,
      targetType: 'BlogCategory',
      targetId: categoryId,
      description: `Deleted blog category "${category.name}"`,
      ...clientInfo,
    });

    return { id: categoryId, deleted: true };
  }

  // ── Tags ──────────────────────────────────────────────────────────────────

  async listTags(publicOnly: boolean) {
    if (publicOnly) return this.cache.wrap('tags', () => this.loadTags(true));
    return this.loadTags(false);
  }

  private async loadTags(publicOnly: boolean) {
    const tags = await this.prisma.blogTag.findMany({
      orderBy: { name: 'asc' },
      include: {
        _count: {
          select: {
            posts: { where: publicOnly ? publishedPostFilter() : { deletedAt: null } },
          },
        },
      },
    });
    const withCounts = tags.map(({ _count, ...tag }) => ({ ...tag, postCount: _count.posts }));
    // Hide tags with nothing readable behind them from the public tag cloud.
    return publicOnly ? withCounts.filter((t) => t.postCount > 0) : withCounts;
  }

  async createTag(adminId: string, dto: CreateBlogTagDto, clientInfo?: ClientInfo) {
    const name = sanitizePlainText(dto.name).trim();
    const tag = await this.withUniqueGuard('tag', () =>
      this.prisma.blogTag.create({ data: { name, slug: this.requireSlug(name) } }),
    );

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_TAG_CREATED,
      targetType: 'BlogTag',
      targetId: tag.id,
      description: `Created blog tag "${name}"`,
      ...clientInfo,
    });

    return tag;
  }

  async updateTag(tagId: string, adminId: string, dto: UpdateBlogTagDto, clientInfo?: ClientInfo) {
    await this.findTag(tagId);
    const name = sanitizePlainText(dto.name).trim();

    const updated = await this.withUniqueGuard('tag', () =>
      this.prisma.blogTag.update({
        where: { id: tagId },
        data: { name, slug: this.requireSlug(name) },
      }),
    );

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_TAG_UPDATED,
      targetType: 'BlogTag',
      targetId: tagId,
      description: `Renamed blog tag to "${name}"`,
      ...clientInfo,
    });

    return updated;
  }

  async deleteTag(tagId: string, adminId: string, clientInfo?: ClientInfo) {
    const tag = await this.findTag(tagId);
    await this.prisma.blogTag.delete({ where: { id: tagId } });

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_TAG_DELETED,
      targetType: 'BlogTag',
      targetId: tagId,
      description: `Deleted blog tag "${tag.name}"`,
      ...clientInfo,
    });

    return { id: tagId, deleted: true };
  }

  // ── Series ────────────────────────────────────────────────────────────────

  async listSeries(publicOnly: boolean) {
    const load = async () => {
      const series = await this.prisma.blogSeries.findMany({
        orderBy: { title: 'asc' },
        include: {
          _count: {
            select: {
              posts: { where: publicOnly ? publishedPostFilter() : { deletedAt: null } },
            },
          },
        },
      });
      const withCounts = series.map(({ _count, ...s }) => ({ ...s, postCount: _count.posts }));
      return publicOnly ? withCounts.filter((s) => s.postCount > 0) : withCounts;
    };
    return publicOnly ? this.cache.wrap('series', load) : load();
  }

  // Series landing page: the series plus its published posts in reading order.
  async getSeriesBySlug(slug: string) {
    return this.cache.wrap(`series:${slug}`, async () => {
      const series = await this.prisma.blogSeries.findUnique({ where: { slug } });
      if (!series) throw new NotFoundException('Blog series not found');
      const posts = await this.prisma.blogPost.findMany({
        where: { ...publishedPostFilter(), seriesId: series.id },
        orderBy: [{ seriesOrder: { sort: 'asc', nulls: 'last' } }, { publishedAt: 'asc' }],
        select: POST_SUMMARY_SELECT,
      });
      return { ...series, posts };
    });
  }

  async createSeries(adminId: string, dto: CreateBlogSeriesDto, clientInfo?: ClientInfo) {
    const title = sanitizePlainText(dto.title).trim();
    this.assertCoverAllowed(dto.coverImageUrl);
    const series = await this.withUniqueGuard('series', () =>
      this.prisma.blogSeries.create({
        data: {
          title,
          slug: this.requireSlug(title),
          description: dto.description && sanitizePlainText(dto.description),
          coverImageUrl: dto.coverImageUrl,
        },
      }),
    );

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_SERIES_CREATED,
      targetType: 'BlogSeries',
      targetId: series.id,
      description: `Created blog series "${title}"`,
      ...clientInfo,
    });

    return series;
  }

  async updateSeries(
    seriesId: string,
    adminId: string,
    dto: UpdateBlogSeriesDto,
    clientInfo?: ClientInfo,
  ) {
    await this.findSeries(seriesId);
    if (dto.coverImageUrl) this.assertCoverAllowed(dto.coverImageUrl);
    const title = dto.title !== undefined ? sanitizePlainText(dto.title).trim() : undefined;

    const updated = await this.withUniqueGuard('series', () =>
      this.prisma.blogSeries.update({
        where: { id: seriesId },
        data: {
          ...(title !== undefined && { title, slug: this.requireSlug(title) }),
          ...(dto.description !== undefined && {
            description: dto.description && sanitizePlainText(dto.description),
          }),
          ...(dto.coverImageUrl !== undefined && { coverImageUrl: dto.coverImageUrl }),
        },
      }),
    );

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_SERIES_UPDATED,
      targetType: 'BlogSeries',
      targetId: seriesId,
      description: `Updated blog series "${updated.title}"`,
      metadata: { fields: Object.keys(dto) },
      ...clientInfo,
    });

    return updated;
  }

  // Posts in the series are kept and simply leave it (FK is ON DELETE SET NULL).
  async deleteSeries(seriesId: string, adminId: string, clientInfo?: ClientInfo) {
    const series = await this.findSeries(seriesId);
    await this.prisma.$transaction([
      this.prisma.blogPost.updateMany({ where: { seriesId }, data: { seriesOrder: null } }),
      this.prisma.blogSeries.delete({ where: { id: seriesId } }),
    ]);

    await this.cache.invalidate();
    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.BLOG,
      action: AUDIT_ACTIONS.BLOG_SERIES_DELETED,
      targetType: 'BlogSeries',
      targetId: seriesId,
      description: `Deleted blog series "${series.title}"`,
      ...clientInfo,
    });

    return { id: seriesId, deleted: true };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async findSeries(seriesId: string) {
    const series = await this.prisma.blogSeries.findUnique({ where: { id: seriesId } });
    if (!series) throw new NotFoundException('Blog series not found');
    return series;
  }

  private assertCoverAllowed(url: string | undefined) {
    const prefix = cloudinaryImagePrefix(this.config.get<string>('CLOUDINARY_URL'));
    if (url && !isAllowedImageUrl(url, prefix)) {
      throw new BadRequestException(
        'Images must be uploaded through infaq.ng (POST /uploads/signed-url, type "blog")',
      );
    }
  }

  private async findCategory(categoryId: string) {
    const category = await this.prisma.blogCategory.findUnique({ where: { id: categoryId } });
    if (!category) throw new NotFoundException('Blog category not found');
    return category;
  }

  private async findTag(tagId: string) {
    const tag = await this.prisma.blogTag.findUnique({ where: { id: tagId } });
    if (!tag) throw new NotFoundException('Blog tag not found');
    return tag;
  }

  private requireSlug(name: string): string {
    const slug = toBlogSlug(name);
    if (!slug) throw new ConflictException('Name must contain at least one letter or number');
    return slug;
  }

  private async withUniqueGuard<T>(
    entity: 'category' | 'tag' | 'series',
    op: () => Promise<T>,
  ): Promise<T> {
    try {
      return await op();
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException(`A ${entity} with this name already exists`);
      }
      throw err;
    }
  }
}
