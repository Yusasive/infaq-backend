import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsEnum, IsOptional, IsString, MinLength } from 'class-validator';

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
    description: 'Cloudinary URLs of uploaded identity documents',
  })
  @IsArray()
  @IsString({ each: true })
  documentUrls: string[];

  @ApiPropertyOptional({ description: 'National Identification Number (NIN)' })
  @IsOptional()
  @IsString()
  nin?: string;

  @ApiPropertyOptional({ description: 'Bank Verification Number (BVN)' })
  @IsOptional()
  @IsString()
  bvn?: string;
}

export class DeclineKycDto {
  @ApiProperty({ description: 'Reason shown to the campaigner (min 20 chars)' })
  @IsString()
  @MinLength(20)
  reason: string;
}
