import { IsBoolean, IsEnum, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum NotificationPrefType {
  CAMPAIGN_UPDATE = 'CAMPAIGN_UPDATE',
  DONATION_RECEIPT = 'DONATION_RECEIPT',
}

export class UpsertNotificationPreferenceDto {
  @ApiPropertyOptional({ description: 'Campaign ID — null means global preference' })
  @IsOptional()
  @IsString()
  campaignId?: string;

  @ApiProperty({ enum: NotificationPrefType })
  @IsEnum(NotificationPrefType)
  type: NotificationPrefType;

  @ApiProperty()
  @IsBoolean()
  enabled: boolean;
}
