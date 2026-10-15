import { IsEmail, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BlogReactionType, BlogSubscriberStatus } from '@prisma/client';

export class BlogReactionParamsDto {
  @ApiProperty()
  @IsString()
  @MaxLength(200)
  slug: string;

  @ApiProperty({ enum: BlogReactionType })
  @IsEnum(BlogReactionType)
  type: BlogReactionType;
}

export class SubscribeNewsletterDto {
  @ApiProperty({ example: 'reader@example.com' })
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class NewsletterTokenDto {
  @ApiProperty({ description: 'Token from the confirmation / unsubscribe email link' })
  @IsString()
  @MaxLength(200)
  token: string;
}

export class AdminSubscriberQueryDto {
  @ApiPropertyOptional({ enum: BlogSubscriberStatus })
  @IsOptional()
  @IsEnum(BlogSubscriberStatus)
  status?: BlogSubscriberStatus;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 50;
}
