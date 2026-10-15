import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BlogCommentStatus } from '@prisma/client';

export class CreateBlogCommentDto {
  @ApiProperty({ example: 'JazakAllahu khayran for sharing this update.', maxLength: 1000 })
  @IsString()
  @MinLength(2)
  @MaxLength(1000)
  body: string;

  @ApiPropertyOptional({ description: 'Id of the top-level comment this replies to' })
  @IsOptional()
  @IsString()
  parentId?: string;

  // Honeypot: render as a visually hidden input that humans leave empty. Bots that fill every
  // field get a normal-looking response but nothing is stored.
  @ApiPropertyOptional({ description: 'Honeypot — must be left empty (hide it in the form)' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string;
}

export class ModerateBlogCommentDto {
  @ApiProperty({ enum: [BlogCommentStatus.APPROVED, BlogCommentStatus.REJECTED] })
  @IsEnum(BlogCommentStatus)
  status: BlogCommentStatus;
}

export class BlogCommentQueryDto {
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

export class AdminBlogCommentQueryDto extends BlogCommentQueryDto {
  @ApiPropertyOptional({ enum: BlogCommentStatus })
  @IsOptional()
  @IsEnum(BlogCommentStatus)
  status?: BlogCommentStatus;

  @ApiPropertyOptional({ description: 'Filter by BlogPost id' })
  @IsOptional()
  @IsString()
  postId?: string;

  @ApiPropertyOptional({ type: Boolean, description: 'Only comments flagged by the spam filter' })
  @IsOptional()
  @Transform(({ obj, key }) =>
    obj[key] === undefined || obj[key] === ''
      ? undefined
      : obj[key] === true || obj[key] === 'true',
  )
  @IsBoolean()
  flagged?: boolean;
}
