import { PartialType } from '@nestjs/swagger';
import { IsOptional, IsArray, IsString, MaxLength, ArrayMaxSize } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CreateCampaignDto } from './create-campaign.dto';

export class UpdateCampaignDto extends PartialType(CreateCampaignDto) {
  @ApiPropertyOptional({ description: 'Cloudinary URLs (max 3)', type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  coverImages?: string[];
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
  @ApiPropertyOptional()
  @IsString()
  url: string;

  @ApiPropertyOptional()
  @IsString()
  publicId: string;

  @ApiPropertyOptional({ enum: ['pdf', 'jpg', 'png'] })
  @IsString()
  fileType: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  label?: string;
}
