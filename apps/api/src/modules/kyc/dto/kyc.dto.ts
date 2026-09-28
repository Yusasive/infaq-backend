import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MinLength,
} from 'class-validator';

export enum KycTierTargetDto {
  BASIC = 'BASIC',
  VERIFIED = 'VERIFIED',
}

export class SubmitKycDto {
  @ApiProperty({ enum: KycTierTargetDto, description: 'Tier you are applying for' })
  @IsEnum(KycTierTargetDto)
  targetTier: KycTierTargetDto;

  @ApiProperty({
    type: [String],
    description: 'Cloudinary URLs of uploaded identity documents (at least 1 required)',
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsUrl({}, { each: true })
  documentUrls: string[];

  @ApiPropertyOptional({ description: 'National Identification Number (NIN) — 11 digits' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{11}$/, { message: 'NIN must be exactly 11 digits' })
  nin?: string;
}

export class DeclineKycDto {
  @ApiProperty({ description: 'Reason shown to the campaigner (min 20 chars)' })
  @IsString()
  @MinLength(20)
  reason: string;
}

export class UpdateKycSubmissionDto {
  @ApiPropertyOptional({ enum: KycTierTargetDto, description: 'Tier being applied for' })
  @IsOptional()
  @IsEnum(KycTierTargetDto)
  targetTier?: KycTierTargetDto;

  @ApiPropertyOptional({
    type: [String],
    description: 'Cloudinary URLs of uploaded identity documents (at least 1 required)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsUrl({}, { each: true })
  documentUrls?: string[];

  @ApiPropertyOptional({ description: 'National Identification Number (NIN) — 11 digits' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{11}$/, { message: 'NIN must be exactly 11 digits' })
  nin?: string;
}
