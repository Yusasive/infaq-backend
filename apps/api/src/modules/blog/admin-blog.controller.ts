import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { JwtPayload, UserRole } from '@infaq/types';

import { BlogPostsService } from './blog-posts.service';
import { BlogTaxonomyService } from './blog-taxonomy.service';
import { BlogCommentsService } from './blog-comments.service';
import { BlogContributorsService } from './blog-contributors.service';
import { BlogNewsletterService } from './blog-newsletter.service';
import { BlogStatsService } from './blog-stats.service';
import {
  AdminBlogPostQueryDto,
  BlogStatsQueryDto,
  CreateBlogPostDto,
  CreatePreviewLinkDto,
  PublishBlogPostDto,
  RequestChangesDto,
  UpdateBlogPostDto,
} from './dto/blog-post.dto';
import {
  CreateBlogCategoryDto,
  CreateBlogSeriesDto,
  CreateBlogTagDto,
  SetBlogEditorDto,
  UpdateBlogCategoryDto,
  UpdateBlogSeriesDto,
  UpdateBlogTagDto,
} from './dto/blog-taxonomy.dto';
import { AdminSubscriberQueryDto } from './dto/blog-engagement.dto';
import { AdminBlogCommentQueryDto, ModerateBlogCommentDto } from './dto/blog-comment.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminIdentityGuard } from '../auth/guards/admin-identity.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ClientInfo } from '../../common/decorators/client-info.decorator';

@ApiTags('Admin')
@Controller('admin/blog')
@UseGuards(JwtAuthGuard, AdminIdentityGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('access-token')
export class AdminBlogController {
  constructor(
    private readonly posts: BlogPostsService,
    private readonly taxonomy: BlogTaxonomyService,
    private readonly comments: BlogCommentsService,
    private readonly contributors: BlogContributorsService,
    private readonly newsletter: BlogNewsletterService,
    private readonly stats: BlogStatsService,
  ) {}

  // ── Stats ──────────────────────────────────────────────────────────────────

  @Get('stats')
  @ApiOperation({
    summary:
      'Blog overview: views, top posts, comment queue, subscribers, donations attributed to posts',
  })
  overview(@Query() query: BlogStatsQueryDto) {
    return this.stats.overview(query.days ?? 30);
  }

  @Get('posts/:id/stats')
  @ApiOperation({
    summary: 'Per-post stats: daily unique views, reactions, donations from its CTA',
  })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          post: { id: 'cuid_post', slug: 'hello', title: 'Hello', status: 'PUBLISHED' },
          periodDays: 30,
          totalViews: 1203,
          periodViews: 412,
          dailyViews: [{ date: '2026-10-09', views: 37 }],
          reactions: { LIKE: 12, JAZAKALLAH_KHAYR: 30 },
          bookmarks: 18,
          comments: { APPROVED: 9, PENDING: 2 },
          donations: { referralSource: 'blog-cuid_post', count: 7, amountKobo: '3500000' },
        },
      },
    },
  })
  postStats(@Param('id') id: string, @Query() query: BlogStatsQueryDto) {
    return this.stats.postStats(id, query.days ?? 30);
  }

  // ── Posts ──────────────────────────────────────────────────────────────────

  @Get('posts')
  @ApiOperation({ summary: 'List all blog posts (any status) with filters' })
  listPosts(@Query() query: AdminBlogPostQueryDto) {
    return this.posts.adminList(query);
  }

  @Get('posts/:id')
  @ApiOperation({ summary: 'Get a blog post by id, including drafts' })
  getPost(@Param('id') id: string) {
    return this.posts.adminGetOne(id);
  }

  @Post('posts')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a blog post (starts as DRAFT)' })
  @ApiBody({ type: CreateBlogPostDto })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          id: 'cuid_post',
          slug: 'how-your-zakat-reached-300-families',
          title: 'How your Zakat reached 300 families this Ramadan',
          status: 'DRAFT',
          readingTimeMinutes: 4,
          tags: [{ id: 'cuid_tag', slug: 'ramadan', name: 'Ramadan' }],
          category: null,
        },
      },
    },
  })
  createPost(
    @CurrentUser() admin: JwtPayload,
    @Body() dto: CreateBlogPostDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.create(admin.sub, dto, clientInfo);
  }

  @Patch('posts/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update a blog post — send null to clear optional fields' })
  @ApiBody({ type: UpdateBlogPostDto })
  updatePost(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: UpdateBlogPostDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.update(id, admin.sub, dto, clientInfo);
  }

  @Patch('posts/:id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish now, or schedule with a future publishedAt' })
  @ApiBody({ type: PublishBlogPostDto, required: false })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: { id: 'cuid_post', status: 'PUBLISHED', publishedAt: '2026-10-15T08:00:00.000Z' },
      },
    },
  })
  publishPost(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: PublishBlogPostDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.publish(id, admin.sub, dto ?? {}, clientInfo);
  }

  @Patch('posts/:id/request-changes')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a PENDING_REVIEW post back to its author with feedback' })
  @ApiBody({ type: RequestChangesDto })
  requestChanges(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: RequestChangesDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.requestChanges(id, admin.sub, dto.note, clientInfo);
  }

  @Post('posts/:id/preview-link')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a signed, time-limited preview link (1–168h, default 48h)' })
  @ApiBody({ type: CreatePreviewLinkDto, required: false })
  @ApiCreatedResponse({
    schema: {
      example: {
        success: true,
        data: {
          token: 'cuid_post.0.1760342400.k3Jx…',
          url: 'https://infaq.ng/blog/preview/cuid_post.0.1760342400.k3Jx…',
          expiresAt: '2026-10-11T12:00:00.000Z',
        },
      },
    },
  })
  createPreviewLink(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: CreatePreviewLinkDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.createPreviewLink(id, admin.sub, dto.expiresInHours ?? 48, clientInfo);
  }

  @Delete('posts/:id/preview-links')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke every preview link issued for this post' })
  revokePreviewLinks(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.revokePreviewLinks(id, admin.sub, clientInfo);
  }

  @Get('posts/:id/revisions')
  @ApiOperation({ summary: 'Revision history (newest first, last 50 kept)' })
  listRevisions(@Param('id') id: string) {
    return this.posts.listRevisions(id);
  }

  @Get('posts/:id/revisions/:revisionId')
  @ApiOperation({ summary: 'Full content of one revision, for comparing versions' })
  getRevision(@Param('id') id: string, @Param('revisionId') revisionId: string) {
    return this.posts.getRevision(id, revisionId);
  }

  @Post('posts/:id/revisions/:revisionId/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Roll title/excerpt/content back to a revision (recorded as a new one)',
  })
  restoreRevision(
    @Param('id') id: string,
    @Param('revisionId') revisionId: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.restoreRevision(id, revisionId, admin.sub, clientInfo);
  }

  @Patch('posts/:id/unpublish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Move a published/scheduled post back to DRAFT' })
  unpublishPost(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.unpublish(id, admin.sub, clientInfo);
  }

  @Patch('posts/:id/archive')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Archive a post (hidden from the public blog)' })
  archivePost(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.archive(id, admin.sub, clientInfo);
  }

  @Delete('posts/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a blog post' })
  deletePost(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.posts.remove(id, admin.sub, clientInfo);
  }

  // ── Categories ─────────────────────────────────────────────────────────────

  @Get('categories')
  @ApiOperation({ summary: 'List categories with total (non-deleted) post counts' })
  listCategories() {
    return this.taxonomy.listCategories(false);
  }

  @Post('categories')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a blog category' })
  @ApiBody({ type: CreateBlogCategoryDto })
  createCategory(
    @CurrentUser() admin: JwtPayload,
    @Body() dto: CreateBlogCategoryDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.createCategory(admin.sub, dto, clientInfo);
  }

  @Patch('categories/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update a blog category (renaming also changes its slug)' })
  @ApiBody({ type: UpdateBlogCategoryDto })
  updateCategory(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: UpdateBlogCategoryDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.updateCategory(id, admin.sub, dto, clientInfo);
  }

  @Delete('categories/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a category — its posts become uncategorised' })
  deleteCategory(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.deleteCategory(id, admin.sub, clientInfo);
  }

  // ── Tags ───────────────────────────────────────────────────────────────────

  @Get('tags')
  @ApiOperation({ summary: 'List all tags with post counts' })
  listTags() {
    return this.taxonomy.listTags(false);
  }

  @Post('tags')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a tag' })
  @ApiBody({ type: CreateBlogTagDto })
  createTag(
    @CurrentUser() admin: JwtPayload,
    @Body() dto: CreateBlogTagDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.createTag(admin.sub, dto, clientInfo);
  }

  @Patch('tags/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rename a tag' })
  @ApiBody({ type: UpdateBlogTagDto })
  updateTag(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: UpdateBlogTagDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.updateTag(id, admin.sub, dto, clientInfo);
  }

  @Delete('tags/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a tag (removed from all posts)' })
  deleteTag(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.deleteTag(id, admin.sub, clientInfo);
  }

  // ── Series ─────────────────────────────────────────────────────────────────

  @Get('series')
  @ApiOperation({ summary: 'List all series with post counts' })
  listSeries() {
    return this.taxonomy.listSeries(false);
  }

  @Post('series')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a series — assign posts via seriesId/seriesOrder on the post' })
  @ApiBody({ type: CreateBlogSeriesDto })
  createSeries(
    @CurrentUser() admin: JwtPayload,
    @Body() dto: CreateBlogSeriesDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.createSeries(admin.sub, dto, clientInfo);
  }

  @Patch('series/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update a series (renaming also changes its slug)' })
  @ApiBody({ type: UpdateBlogSeriesDto })
  updateSeries(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: UpdateBlogSeriesDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.updateSeries(id, admin.sub, dto, clientInfo);
  }

  @Delete('series/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a series — its posts are kept and leave the series' })
  deleteSeries(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.taxonomy.deleteSeries(id, admin.sub, clientInfo);
  }

  // ── Editors ────────────────────────────────────────────────────────────────

  @Get('editors')
  @ApiOperation({ summary: 'List users with blog editor access' })
  listEditors() {
    return this.contributors.listEditors();
  }

  @Patch('editors/:userId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Grant or revoke blog editor access (write + submit for review, never publish)',
  })
  @ApiBody({ type: SetBlogEditorDto })
  setEditor(
    @Param('userId') userId: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: SetBlogEditorDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.contributors.setEditor(userId, admin.sub, dto.isBlogEditor, clientInfo);
  }

  // ── Newsletter ─────────────────────────────────────────────────────────────

  @Get('newsletter/subscribers')
  @ApiOperation({ summary: 'List newsletter subscribers' })
  listSubscribers(@Query() query: AdminSubscriberQueryDto) {
    return this.newsletter.adminList(query);
  }

  @Get('newsletter/stats')
  @ApiOperation({ summary: 'Subscriber counts by status' })
  subscriberStats() {
    return this.newsletter.countsByStatus();
  }

  // ── Comment moderation ─────────────────────────────────────────────────────

  @Get('comments')
  @ApiOperation({
    summary: 'Comment moderation queue — filter by status / post / flagged; flagged sort first',
  })
  listComments(@Query() query: AdminBlogCommentQueryDto) {
    return this.comments.adminList(query);
  }

  @Patch('comments/:id/moderate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or reject a comment' })
  @ApiBody({ type: ModerateBlogCommentDto })
  moderateComment(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @Body() dto: ModerateBlogCommentDto,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.comments.moderate(id, admin.sub, dto, clientInfo);
  }

  @Delete('comments/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete any comment (and its replies)' })
  deleteComment(
    @Param('id') id: string,
    @CurrentUser() admin: JwtPayload,
    @ClientInfo() clientInfo: ClientInfo,
  ) {
    return this.comments.remove(id, admin, clientInfo);
  }
}
