import { IsString, IsOptional, MinLength, IsInt, IsArray, ValidateNested } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { CreateCampaignDto } from '../../campaigns/dto/create-campaign.dto';

export class AdminCreateCampaignDto extends CreateCampaignDto {}

export class PostCampaignUpdateDto {
  @ApiProperty()
  @IsString()
  @MinLength(3)
  title: string;

  @ApiProperty()
  @IsString()
  @MinLength(10)
  body: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  imageUrl?: string;
}

export class AdminActionNoteDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

export class RejectUpdateDto {
  @ApiProperty({ description: 'Reason shown to the campaigner', minLength: 10 })
  @IsString()
  @MinLength(10)
  reason: string;
}

export class RaisedAdjustmentDto {
  @ApiProperty({
    description:
      'Adjustment in naira. Positive adds to total raised, negative subtracts. Must not be zero.',
    example: 50000,
  })
  @IsInt()
  @Type(() => Number)
  amountNaira: number;

  @ApiProperty({
    description: 'Reason for this adjustment — stored on the donation record for audit trail.',
    example: 'Correcting offline bank transfer received on 2026-07-01',
    minLength: 10,
  })
  @IsString()
  @MinLength(10)
  reason: string;
}

export class DeleteCampaignDto {
  @ApiProperty({
    description:
      'Reason for permanently deleting this campaign — stored in the audit log and shown to the campaign owner.',
    example: 'Duplicate submission of campaign cm_abc123',
    minLength: 10,
  })
  @IsString()
  @MinLength(10)
  reason: string;
}

export class HistoricalImportItemDto {
  @ApiProperty({
    description: 'Paystack transaction reference (e.g. T610579284127444)',
    example: 'T610579284127444',
  })
  @IsString()
  reference: string;

  @ApiProperty({
    description: 'Campaign ID to associate this donation with',
    example: 'cmxyz1234abcd',
  })
  @IsString()
  campaignId: string;
}

export class HistoricalImportDto {
  @ApiProperty({
    type: [HistoricalImportItemDto],
    description: 'Array of Paystack reference → campaign ID mappings',
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HistoricalImportItemDto)
  mappings: HistoricalImportItemDto[];
}
