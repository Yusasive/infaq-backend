import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { UserRole } from '@infaq/types';
import { CampaignerTier } from '@prisma/client';

export class QueryUsersDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive search across email, first name, last name, and phone',
    example: 'yusuf',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: UserRole })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @ApiPropertyOptional({ enum: CampaignerTier })
  @IsOptional()
  @IsEnum(CampaignerTier)
  campaignerTier?: CampaignerTier;

  @ApiPropertyOptional({ description: 'Filter to users who have created at least one campaign' })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  isCampaigner?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Include soft-deleted accounts' })
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  includeDeleted?: boolean = false;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
