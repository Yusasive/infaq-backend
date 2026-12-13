import {
  IsOptional,
  IsEnum,
  IsIn,
  IsInt,
  IsBoolean,
  IsString,
  MaxLength,
  Min,
  Max,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { CampaignStatus, CauseType, GivingType, RecipientType } from '@prisma/client';

export enum CampaignSortBy {
  MOST_FUNDED = 'mostFunded',
  RECENT = 'recent',
  URGENCY = 'urgency',
  TRENDING = 'trending',
  ENDING_SOON = 'endingSoon',
  PERCENT_FUNDED = 'percentFunded',
}

const PUBLIC_QUERY_STATUSES = [
  CampaignStatus.LIVE,
  CampaignStatus.PAUSED,
  CampaignStatus.COMPLETED,
] as const;

const toOptionalBoolean = ({ value }: { value: unknown }) => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return value;
};

export class QueryCampaignsDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Full-text search query across campaign title, tagline, and location',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Alias for q (full-text search query)',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ enum: PUBLIC_QUERY_STATUSES })
  @IsOptional()
  @IsIn(PUBLIC_QUERY_STATUSES)
  status?: CampaignStatus;

  @ApiPropertyOptional({ enum: CauseType })
  @IsOptional()
  @IsEnum(CauseType)
  causeType?: CauseType;

  @ApiPropertyOptional({ enum: GivingType })
  @IsOptional()
  @IsEnum(GivingType)
  givingType?: GivingType;

  @ApiPropertyOptional({ enum: RecipientType })
  @IsOptional()
  @IsEnum(RecipientType)
  recipientType?: RecipientType;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Filter featured campaigns (?isFeatured=true)',
  })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  isFeatured?: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Filter Zakat-eligible campaigns (?isZakatEligible=true)',
  })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  isZakatEligible?: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Filter to Ramadan campaigns (?isRamadan=true)',
  })
  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  isRamadan?: boolean;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter by campaign tag (e.g. iftar, ramadan)',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @MaxLength(40)
  tag?: string;

  @ApiPropertyOptional({ enum: CampaignSortBy, default: 'recent' })
  @IsOptional()
  @IsEnum(CampaignSortBy)
  sort?: CampaignSortBy;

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
