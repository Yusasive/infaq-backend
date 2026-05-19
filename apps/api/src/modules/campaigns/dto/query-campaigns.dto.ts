import { IsOptional, IsEnum, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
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
