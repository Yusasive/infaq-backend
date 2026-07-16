import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class UpdateCampaignerStatusDto {
  @ApiProperty({
    example: true,
    description:
      'Whether the target user should have campaigner access. ' +
      'Granting access does not change their KYC tier — they still start at UNVERIFIED.',
  })
  @IsBoolean({ message: 'isCampaigner must be a boolean' })
  isCampaigner: boolean;
}
