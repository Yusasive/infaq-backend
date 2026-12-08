import {
  IsOptional,
  IsEnum,
  IsInt,
  IsBoolean,
  IsString,
  MaxLength,
  Min,
  Max,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { CauseType, GivingType } from '@prisma/client';

export enum CampaignSortBy {
  MOST_FUNDED = 'mostFunded',
  RECENT = 'recent',
  URGENCY = 'urgency',
}

export class QueryCampaignsDto {
  @ApiPropertyOptional({ enum: CauseType })
  @IsOptional()
  @IsEnum(CauseType)
  causeType?: CauseType;

  @ApiPropertyOptional({ enum: GivingType })
  @IsOptional()
  @IsEnum(GivingType)
  givingType?: GivingType;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Filter to Ramadan campaigns (?isRamadan=true)',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    return value;
  })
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
