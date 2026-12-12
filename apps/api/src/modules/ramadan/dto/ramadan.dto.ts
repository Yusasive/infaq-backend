import {
  IsString,
  IsInt,
  IsOptional,
  IsEnum,
  IsDateString,
  IsBoolean,
  IsArray,
  IsUrl,
  Min,
  Max,
  MinLength,
  MaxLength,
  ArrayMinSize,
  ArrayMaxSize,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { RamadanSeasonStatus } from '@prisma/client';

// ── Seasons ───────────────────────────────────────────────────────────────────

export class CreateRamadanSeasonDto {
  @ApiProperty({ example: 2027, description: 'Calendar year for this Ramadan season (unique)' })
  @IsInt()
  @Min(2020)
  @Max(2100)
  @Type(() => Number)
  year: number;

  @ApiProperty({ example: 'Ramadan 1448 AH (2027)' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @ApiPropertyOptional({
    example: 'ramadan-2027',
    description: 'URL slug (auto-generated if omitted)',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  slug?: string;

  @ApiPropertyOptional({
    example: 'Multiply your charity this Ramadan with verified causes across Nigeria.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({ example: '2027-02-08T00:00:00.000Z' })
  @IsDateString()
  startDate: string;

  @ApiProperty({ example: '2027-03-10T23:59:59.000Z' })
  @IsDateString()
  endDate: string;

  @ApiProperty({
    example: 5000000000,
    description: 'Season fundraising goal in kobo (₦1 = 100 kobo)',
  })
  @IsInt()
  @Min(100)
  @Type(() => Number)
  goalAmountKobo: number;

  @ApiPropertyOptional({ default: 'NGN', example: 'NGN' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiPropertyOptional({ enum: RamadanSeasonStatus, default: RamadanSeasonStatus.DRAFT })
  @IsOptional()
  @IsEnum(RamadanSeasonStatus)
  status?: RamadanSeasonStatus;
}

export class UpdateRamadanSeasonDto extends PartialType(CreateRamadanSeasonDto) {}

// ── Campaign Types (Badges) ───────────────────────────────────────────────────

export class CreateRamadanCampaignTypeDto {
  @ApiProperty({ example: 'Ramadan Waqf', description: 'Badge label displayed on campaign cards' })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name: string;

  @ApiPropertyOptional({ example: 'Perpetual charity projects funded during Ramadan' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateRamadanCampaignTypeDto extends PartialType(CreateRamadanCampaignTypeDto) {}

// ── Campaign Assignment & Ordering ────────────────────────────────────────────

export class AssignRamadanCampaignDto {
  @ApiProperty({ example: 'cuid_campaign_id' })
  @IsString()
  @MinLength(1)
  campaignId: string;

  @ApiPropertyOptional({
    example: 'cuid_campaign_type_id',
    nullable: true,
    description: 'ID of an admin-managed RamadanCampaignType whose name becomes the card badge',
  })
  @IsOptional()
  @IsString()
  campaignTypeId?: string | null;

  @ApiPropertyOptional({
    example: 0,
    description: 'Display order (ascending). Appends to end if omitted.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Type(() => Number)
  displayOrder?: number;
}

export class ReorderRamadanCampaignItemDto {
  @ApiProperty({ example: 'cuid_campaign_id' })
  @IsString()
  @MinLength(1)
  campaignId: string;

  @ApiProperty({ example: 0 })
  @IsInt()
  @Min(0)
  @Type(() => Number)
  displayOrder: number;

  @ApiPropertyOptional({ example: 'cuid_campaign_type_id', nullable: true })
  @IsOptional()
  @IsString()
  campaignTypeId?: string | null;
}

export class ReorderRamadanCampaignsDto {
  @ApiProperty({ type: [ReorderRamadanCampaignItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ReorderRamadanCampaignItemDto)
  items: ReorderRamadanCampaignItemDto[];
}

// ── Webinars ──────────────────────────────────────────────────────────────────

export class CreateRamadanWebinarDto {
  @ApiProperty({ example: 'Maximizing the Last 10 Nights of Ramadan' })
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({
    example: 'A live spiritual & charitable reflections session with scholars.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: '2027-02-28T19:00:00.000Z' })
  @IsDateString()
  scheduledAt: string;

  @ApiPropertyOptional({ example: '2027-02-28T20:30:00.000Z', nullable: true })
  @IsOptional()
  @IsDateString()
  endAt?: string | null;

  @ApiProperty({ type: [String], example: ['Sheikh Abdullah Ibrahim', 'Dr. Amina Bello'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  speakers: string[];

  @ApiProperty({ example: 'https://zoom.us/j/1234567890' })
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true })
  attendanceUrl: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Type(() => Number)
  displayOrder?: number;
}

export class UpdateRamadanWebinarDto extends PartialType(CreateRamadanWebinarDto) {}
