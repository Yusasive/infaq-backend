import {
  IsString,
  IsOptional,
  MinLength,
  MaxLength,
  IsInt,
  IsArray,
  ArrayNotEmpty,
  ArrayMaxSize,
  ValidateNested,
} from 'class-validator';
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

export class RegenerateDonationAccountDto {
  @ApiProperty({
    description:
      "Reason for rotating this campaign's donation account — stored in the audit log and shown to the campaign owner. The old account number stops accepting transfers immediately once the new one is confirmed live.",
    example: 'Account details were exposed publicly and need to be reissued',
    minLength: 10,
  })
  @IsString()
  @MinLength(10)
  reason: string;
}

export class BulkDeleteCampaignsDto {
  @ApiProperty({
    type: [String],
    description:
      'Campaign IDs to permanently delete (max 100 per request). Each is processed independently — ' +
      'one with donation/withdrawal/recurring-plan history or a bad ID is reported per-item instead of failing the whole batch.',
    example: ['cuid_1', 'cuid_2'],
  })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  campaignIds: string[];

  @ApiProperty({
    description:
      'Reason applied to every campaign in this batch — stored in the audit log and sent to each owner.',
    example: 'Bulk removal of spam submissions flagged 2026-07-27',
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

export class SetDonationAccountDisplayNameDto {
  @ApiProperty({
    description:
      "Short name used as the Paystack customer's first name on the next (re)provision — " +
      'controls the human-readable part of the bank-displayed donation account name. ' +
      'Does not rename an already-issued account; call reprovision afterward to apply it.',
    example: 'Ahmed Future Fund',
    minLength: 3,
    maxLength: 40,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(40)
  displayName: string;
}

export class ReprovisionPaymentAccountsDto {
  @ApiProperty({
    description:
      "Reason for rotating this campaign's subaccount and donation account — stored in the audit log.",
    example: 'Paystack account migrated 2026-08-02 — old subaccount/DVA are orphaned',
    minLength: 10,
  })
  @IsString()
  @MinLength(10)
  reason: string;
}

export class BulkReprovisionPaymentAccountsDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      'Campaign IDs to reprovision (max 100 per request). If omitted, every LIVE campaign with a ' +
      'Paystack subaccount code is targeted — use this for a full sweep after rotating Paystack API keys.',
    example: ['cuid_1', 'cuid_2'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  campaignIds?: string[];

  @ApiProperty({
    description:
      'Reason for reprovisioning — stored in the audit log (e.g. "Paystack API keys rotated 2026-08-02").',
    example: 'Paystack account migrated 2026-08-02 — old subaccounts/DVAs are orphaned',
    minLength: 10,
  })
  @IsString()
  @MinLength(10)
  reason: string;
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
