import { Controller, Post, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

import { CloudinaryService } from '../../common/services/cloudinary.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtPayload, UserRole } from '@infaq/types';

class SignedUrlRequestDto {
  @ApiProperty({ enum: ['cover', 'update', 'document'] })
  @IsEnum(['cover', 'update', 'document'])
  type: 'cover' | 'update' | 'document';

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  campaignId?: string;
}

@ApiTags('Uploads')
@Controller('uploads')
@UseGuards(JwtAuthGuard)
export class UploadsController {
  constructor(private readonly cloudinary: CloudinaryService) {}

  @Post('signed-url')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Generate a Cloudinary signed upload URL' })
  async getSignedUrl(@Body() dto: SignedUrlRequestDto, @CurrentUser() user: JwtPayload) {
    const folderMap = {
      cover: 'campaigns/covers',
      update: 'campaigns/updates',
      document: 'campaigns/documents/private',
    };

    const folder = folderMap[dto.type];

    // Documents restricted to campaigners and admins
    if (
      dto.type === 'document' &&
      user.role !== UserRole.ADMIN &&
      user.role !== UserRole.SUPER_ADMIN &&
      !user.isCampaigner
    ) {
      throw new Error('Unauthorized to upload documents');
    }

    return this.cloudinary.generateSignedUploadUrl(
      folder,
      undefined,
      dto.type === 'document' ? 'raw' : 'image',
    );
  }
}
