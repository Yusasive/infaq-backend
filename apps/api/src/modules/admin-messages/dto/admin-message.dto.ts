import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AdminMessageAudience } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';

export const MAX_SELECTED_RECIPIENTS = 200;

export class SendAdminMessageDto {
  @ApiProperty({ example: 'Update on your campaign' })
  @IsString()
  @MinLength(3)
  @MaxLength(150)
  subject: string;

  @ApiProperty({
    description: 'Plain text. Blank lines start a new paragraph.',
    example: 'We have reviewed your documents and...',
  })
  @IsString()
  @MinLength(10)
  @MaxLength(5000)
  body: string;

  @ApiProperty({ enum: AdminMessageAudience, example: AdminMessageAudience.SELECTED })
  @IsEnum(AdminMessageAudience)
  audience: AdminMessageAudience;

  @ApiPropertyOptional({
    type: [String],
    description: `Required when audience is SELECTED (max ${MAX_SELECTED_RECIPIENTS})`,
  })
  @ValidateIf((o: SendAdminMessageDto) => o.audience === AdminMessageAudience.SELECTED)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SELECTED_RECIPIENTS)
  @ArrayUnique()
  @IsString({ each: true })
  userIds?: string[];
}

export class QueryAdminMessagesDto {
  @ApiPropertyOptional({ example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
