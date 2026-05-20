import {
  Controller,
  Post,
  Body,
  UseGuards,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

import { CloudinaryService } from '../../common/services/cloudinary.service';
import { PrismaService } from '../../common/services/prisma.service';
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
  constructor(
    private readonly cloudinary: CloudinaryService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('signed-url')
  @ApiBearerAuth('access-token')
  @ApiOperation({ summary: 'Generate a Cloudinary signed upload URL' })
  @ApiOkResponse({
    schema: {
      example: {
        success: true,
        data: {
          url: 'https://api.cloudinary.com/v1_1/ddxssowqb/image/upload',
          signature: 'abc123signature',
          timestamp: 1716211200,
          cloudName: 'ddxssowqb',
          apiKey: '945897525253976',
          folder: 'campaigns/covers',
          resourceType: 'image',
        },
      },
    },
  })
  async getSignedUrl(@Body() dto: SignedUrlRequestDto, @CurrentUser() user: JwtPayload) {
    const isAdmin = user.role === UserRole.ADMIN || user.role === UserRole.SUPER_ADMIN;

    // Documents are restricted to campaigners and admins
    if (dto.type === 'document' && !isAdmin && !user.isCampaigner) {
      throw new ForbiddenException('Insufficient permissions to upload documents');
    }

    // For campaign-scoped uploads, verify the requesting user owns the campaign.
    // Admins are exempt — they can upload to any campaign.
    if (dto.campaignId && !isAdmin) {
      if (!user.isCampaigner) {
        throw new ForbiddenException('Only campaigners can upload campaign assets');
      }
      const campaign = await this.prisma.campaign.findFirst({
        where: { id: dto.campaignId, createdById: user.sub, deletedAt: null },
        select: { id: true },
      });
      if (!campaign) {
        throw new ForbiddenException('Campaign not found or access denied');
      }
    } else if (dto.type !== 'cover' && !dto.campaignId && !isAdmin) {
      // Non-cover uploads without a campaignId are ambiguous — require explicit association
      throw new BadRequestException('campaignId is required for document and update uploads');
    }

    const folderMap = {
      cover: 'campaigns/covers',
      update: 'campaigns/updates',
      document: 'campaigns/documents/private',
    };

    return this.cloudinary.generateSignedUploadUrl(
      folderMap[dto.type],
      undefined,
      dto.type === 'document' ? 'raw' : 'image',
    );
  }
}
