import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { BlogPostStatus } from '@prisma/client';

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// The global ValidationPipe runs with enableImplicitConversion, which turns the query string
// "false" into boolean true — read the raw value instead so ?featured=false behaves.
const toBoolean = () =>
  Transform(({ obj, key }) => {
    const raw = obj[key];
    if (raw === undefined || raw === null || raw === '') return undefined;
    return raw === true || raw === 'true' || raw === '1';
  });

export class CreateBlogPostDto {
  @ApiProperty({ example: 'How your Zakat reached 300 families this Ramadan', maxLength: 150 })
  @IsString()
  @MinLength(5)
  @MaxLength(150)
  title: string;

  @ApiPropertyOptional({
    description: 'URL slug — generated from the title when omitted',
    example: 'how-your-zakat-reached-300-families',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(SLUG_PATTERN, { message: 'slug must be lowercase letters, numbers and hyphens' })
  slug?: string;

  @ApiPropertyOptional({
    description: 'Short summary for listings — derived from the content when omitted',
    maxLength: 300,
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  excerpt?: string;

  @ApiProperty({ description: 'Rich-text HTML body (sanitized server-side)' })
  @IsString()
  @MinLength(20)
  @MaxLength(200_000)
  content: string;

  @ApiPropertyOptional({ example: 'https://res.cloudinary.com/x/image/upload/blog/images/a.jpg' })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  coverImageUrl?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  coverImageAlt?: string;

  @ApiPropertyOptional({ description: 'BlogCategory id' })
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Tag names — tags that do not exist yet are created',
    example: ['Ramadan', 'Impact report'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MinLength(2, { each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

  @ApiPropertyOptional({ description: 'Campaign id to feature as a call-to-action on the post' })
  @IsOptional()
  @IsString()
  campaignId?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  allowComments?: boolean;

  @ApiPropertyOptional({ maxLength: 70 })
  @IsOptional()
  @IsString()
  @MaxLength(70)
  metaTitle?: string;

  @ApiPropertyOptional({ maxLength: 160 })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  metaDescription?: string;

  @ApiPropertyOptional({ description: 'BlogSeries id' })
  @IsOptional()
  @IsString()
  seriesId?: string;

  @ApiPropertyOptional({ description: 'Position within the series (1-based)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  seriesOrder?: number;

  @ApiPropertyOptional({
    default: true,
    description: 'Email the post to newsletter subscribers when it goes live (admin only)',
  })
  @IsOptional()
  @IsBoolean()
  sendNewsletter?: boolean;
}

// categoryId / campaignId / coverImageUrl accept null on update to clear them.
export class UpdateBlogPostDto extends PartialType(CreateBlogPostDto) {}

export class PublishBlogPostDto {
  @ApiPropertyOptional({
    description: 'ISO 8601 date — a future date schedules the post; defaults to now',
    example: '2026-10-15T08:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  publishedAt?: string;

  @ApiPropertyOptional({ description: 'Override the post-level sendNewsletter flag' })
  @IsOptional()
  @IsBoolean()
  sendNewsletter?: boolean;
}

export class RequestChangesDto {
  @ApiProperty({ description: 'Feedback shown to the contributor', minLength: 5 })
  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  note: string;
}

export class CreatePreviewLinkDto {
  @ApiPropertyOptional({ default: 48, minimum: 1, maximum: 168 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  expiresInHours?: number = 48;
}

export class ContributorBlogPostQueryDto {
  @ApiPropertyOptional({ enum: BlogPostStatus })
  @IsOptional()
  @IsEnum(BlogPostStatus)
  status?: BlogPostStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class BlogStatsQueryDto {
  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 365 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  days?: number = 30;
}

export class PublicBlogPostQueryDto {
  @ApiPropertyOptional({ description: 'Category slug' })
  @IsOptional()
  @IsString()
  category?: string;

  @ApiPropertyOptional({ description: 'Tag slug' })
  @IsOptional()
  @IsString()
  tag?: string;

  @ApiPropertyOptional({ description: 'Search title and excerpt' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @toBoolean()
  @IsBoolean()
  featured?: boolean;

  @ApiPropertyOptional({ enum: ['latest', 'popular'], default: 'latest' })
  @IsOptional()
  @IsIn(['latest', 'popular'])
  sort?: 'latest' | 'popular' = 'latest';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 12;
}

export class AdminBlogPostQueryDto {
  @ApiPropertyOptional({ enum: BlogPostStatus })
  @IsOptional()
  @IsEnum(BlogPostStatus)
  status?: BlogPostStatus;

  @ApiPropertyOptional({ description: 'BlogCategory id' })
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Search title and excerpt' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
