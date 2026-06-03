import { IsString, IsOptional, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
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
