import { PartialType } from '@nestjs/swagger';
import {
  IsOptional,
  IsArray,
  IsBoolean,
  IsString,
  MaxLength,
  ArrayMaxSize,
  ValidateNested,
  IsInt,
  Min,
  MinLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { CreateCampaignDto } from './create-campaign.dto';

export class MilestoneDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  id?: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  label: string;

  @ApiProperty({ description: 'Target amount in kobo' })
  @IsInt()
  @Min(1)
  @Type(() => Number)
  targetKobo: number;
}

export class UpdateCampaignDto extends PartialType(CreateCampaignDto) {
  @ApiPropertyOptional({ description: 'Cloudinary URLs (max 3)', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  coverImages?: string[];

  @ApiPropertyOptional({ description: 'Campaign milestones (max 3)', type: [MilestoneDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => MilestoneDto)
  milestones?: MilestoneDto[];

  @ApiPropertyOptional({
    description: 'Admin-only: feature this campaign on homepage/discovery rails',
  })
  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;
}

export class AddBankDetailDto {
  @ApiProperty()
  @IsString()
  accountNumber: string;

  @ApiProperty()
  @IsString()
  bankCode: string;

  @ApiProperty()
  @IsString()
  bankName: string;
}

export class AddDocumentDto {
  @ApiProperty({ example: 'https://res.cloudinary.com/example/raw/upload/campaigns/doc.pdf' })
  @IsString()
  url: string;

  @ApiProperty({ example: 'campaigns/documents/private/doc' })
  @IsString()
  publicId: string;

  @ApiProperty({ enum: ['pdf', 'jpg', 'png'], example: 'pdf' })
  @IsString()
  fileType: string;

  @ApiPropertyOptional({ example: 'Registration Certificate' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;
}
