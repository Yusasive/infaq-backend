import {
  IsString,
  IsInt,
  Min,
  Max,
  IsEnum,
  IsOptional,
  IsBoolean,
  IsEmail,
  MaxLength,
  Matches,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DonorVisibility, RecurringFreq } from '@prisma/client';

export class InitiateDonationDto {
  @ApiProperty()
  @IsString()
  campaignId: string;

  @ApiProperty({
    description: 'Amount in kobo (e.g. 500000 = ₦5,000)',
    minimum: 10000,
    maximum: 100000000,
  })
  @Type(() => Number)
  @IsInt()
  @Min(10000)
  @Max(100000000)
  amountKobo: number;

  @ApiPropertyOptional({ default: 'NGN' })
  @IsOptional()
  @IsString()
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  donorName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  donorEmail?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  message?: string;

  @ApiPropertyOptional({ enum: DonorVisibility, default: 'PUBLIC_ALL' })
  @IsOptional()
  @IsEnum(DonorVisibility)
  visibility?: DonorVisibility;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isRecurring?: boolean;

  @ApiPropertyOptional({ enum: RecurringFreq })
  @IsOptional()
  @IsEnum(RecurringFreq)
  frequency?: RecurringFreq;

  @ApiPropertyOptional({ description: 'Donor opts to cover Paystack fee', default: false })
  @IsOptional()
  @IsBoolean()
  coverFee?: boolean;

  @ApiPropertyOptional({
    description:
      'Where the donor came from — pass the `ref` query param through, e.g. "blog-<postId>" from a blog post CTA',
    example: 'blog-clx1abc23def',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/, {
    message: 'referralSource may only contain letters, numbers, ":", "_" and "-"',
  })
  referralSource?: string;
}
