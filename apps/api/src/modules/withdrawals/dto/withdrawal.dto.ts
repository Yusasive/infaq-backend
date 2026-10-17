import { IsString, IsInt, Min, IsOptional, MinLength, MaxLength } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateWithdrawalDto {
  @ApiProperty()
  @IsString()
  campaignId: string;

  @ApiProperty({ description: 'Amount in kobo' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  amountKobo: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  milestoneId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

export class ApproveWithdrawalDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;
}

export class RejectWithdrawalDto {
  @ApiProperty({ minLength: 20 })
  @IsString()
  @MinLength(20)
  rejectionReason: string;
}

export class MarkWithdrawalDisbursedDto {
  @ApiProperty({
    description: 'Reference of the subaccount settlement in the Paystack dashboard',
    example: 'STL_xxxxxxxx',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  settlementReference: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
