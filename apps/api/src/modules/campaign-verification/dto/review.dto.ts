import { IsString, IsOptional, MinLength } from 'class-validator';
import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';

export class ApproveDto {
  @ApiPropertyOptional({ description: 'Internal admin note (never shown to campaigner)' })
  @IsOptional()
  @IsString()
  note?: string;
}

export class RejectDto {
  @ApiProperty({ description: 'Reason shown to campaigner (min 30 chars)' })
  @IsString()
  @MinLength(30)
  rejectionReason: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

export class PauseResumeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}
