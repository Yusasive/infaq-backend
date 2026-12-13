import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AdminMessageAudience } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export const MAX_SELECTED_RECIPIENTS = 200;

export class SendAdminMessageDto {
  @ApiProperty({ example: 'Update on your campaign' })
  @IsString()
  @MinLength(3)
  @MaxLength(150)
  subject: string;

  @ApiProperty({
    description: 'Plain text (blank lines start paragraphs) or sanitized HTML when isHtml = true.',
    example: 'We have reviewed your documents and...',
  })
  @IsString()
  @MinLength(10)
  @MaxLength(20000)
  body: string;

  @ApiPropertyOptional({
    default: false,
    description: 'When true, body is sanitized as rich HTML instead of plain text',
  })
  @IsOptional()
  @IsBoolean()
  isHtml?: boolean;

  @ApiPropertyOptional({
    example: 'View Ramadan Campaigns',
    description: 'Optional CTA button label (requires ctaUrl)',
  })
  @ValidateIf((o: SendAdminMessageDto) => Boolean(o.ctaUrl || o.ctaLabel))
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  ctaLabel?: string;

  @ApiPropertyOptional({
    example: 'https://infaq.ng/ramadan',
    description: 'Optional CTA button URL (requires ctaLabel)',
  })
  @ValidateIf((o: SendAdminMessageDto) => Boolean(o.ctaLabel || o.ctaUrl))
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  @MaxLength(500)
  ctaUrl?: string;

  @ApiProperty({ enum: AdminMessageAudience, example: AdminMessageAudience.SELECTED })
  @IsEnum(AdminMessageAudience)
  audience: AdminMessageAudience;

  @ApiPropertyOptional({
    type: [String],
    description: `Required when audience is SELECTED (max ${MAX_SELECTED_RECIPIENTS})`,
  })
  @ValidateIf((o: SendAdminMessageDto) => o.audience === AdminMessageAudience.SELECTED)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SELECTED_RECIPIENTS)
  @ArrayUnique()
  @IsString({ each: true })
  userIds?: string[];

  @ApiPropertyOptional({
    example: 'cuid_campaign_id',
    description: 'Required when audience is CAMPAIGN_DONORS',
  })
  @ValidateIf((o: SendAdminMessageDto) => o.audience === AdminMessageAudience.CAMPAIGN_DONORS)
  @IsString()
  @MinLength(1)
  campaignId?: string;
}

export class PreviewAdminMessageAudienceDto {
  @ApiProperty({ enum: AdminMessageAudience })
  @IsEnum(AdminMessageAudience)
  audience: AdminMessageAudience;

  @ApiPropertyOptional({ type: [String] })
  @ValidateIf((o: PreviewAdminMessageAudienceDto) => o.audience === AdminMessageAudience.SELECTED)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SELECTED_RECIPIENTS)
  @ArrayUnique()
  @IsString({ each: true })
  userIds?: string[];

  @ApiPropertyOptional({ example: 'cuid_campaign_id' })
  @ValidateIf(
    (o: PreviewAdminMessageAudienceDto) => o.audience === AdminMessageAudience.CAMPAIGN_DONORS,
  )
  @IsString()
  @MinLength(1)
  campaignId?: string;
}

export class QueryAdminMessagesDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
