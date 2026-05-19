import {
  IsString,
  IsEnum,
  IsBoolean,
  IsOptional,
  IsInt,
  Min,
  MaxLength,
  MinLength,
  IsDateString,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { CauseType, GivingType, RecipientType, UrgencyLevel } from '@prisma/client';

export class CreateCampaignDto {
  @ApiProperty()
  @IsString()
  @MinLength(10)
  @MaxLength(200)
  title: string;

  @ApiProperty()
  @IsString()
  @MinLength(10)
  @MaxLength(300)
  tagline: string;

  @ApiProperty({ description: 'Rich text HTML (min 100 chars)' })
  @IsString()
  @MinLength(100)
  story: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  shaykhNote?: string;

  @ApiProperty({ enum: CauseType })
  @IsEnum(CauseType)
  causeType: CauseType;

  @ApiProperty({ enum: GivingType })
  @IsEnum(GivingType)
  givingType: GivingType;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isZakatEligible?: boolean;

  @ApiPropertyOptional({ description: 'Required if isZakatEligible = true, min 50 chars' })
  @IsOptional()
  @IsString()
  @MinLength(50)
  zakatJustification?: string;

  @ApiProperty({ description: 'Goal amount in kobo (e.g. 5000000000 = ₦50,000,000)' })
  @IsInt()
  @Min(5000000)
  @Type(() => Number)
  goalAmountKobo: number;

  @ApiPropertyOptional({ default: 'NGN' })
  @IsOptional()
  @IsString()
  currency?: string;

  @ApiProperty({ enum: RecipientType })
  @IsEnum(RecipientType)
  recipientType: RecipientType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @ApiPropertyOptional({ enum: UrgencyLevel, default: 'NORMAL' })
  @IsOptional()
  @IsEnum(UrgencyLevel)
  urgencyLevel?: UrgencyLevel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  endDate?: string;
}
