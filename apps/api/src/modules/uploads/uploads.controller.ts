import {
  Controller,
  Post,
  Body,
  UseGuards,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

import { CloudinaryService } from '../../common/services/cloudinary.service';
import { PrismaService } from '../../common/services/prisma.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { isAdminRole } from '../../common/utils/role.util';
import { JwtPayload } from '@infaq/types';

class SignedUrlRequestDto {
  @ApiProperty({ enum: ['cover', 'update', 'document', 'kyc', 'org-document', 'blog'] })
  @IsIn(['cover', 'update', 'document', 'kyc', 'org-document', 'blog'])
  type: 'cover' | 'update' | 'document' | 'kyc' | 'org-document' | 'blog';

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
    await this.assertCanUpload(dto, user);

    const folderMap = {
      cover: 'campaigns/covers',
      update: 'campaigns/updates',
      document: 'campaigns/documents/private',
      kyc: 'kyc/documents/private',
      'org-document': 'organizations/documents/private',
      blog: 'blog/images',
    };

    return this.cloudinary.generateSignedUploadUrl(
      folderMap[dto.type],
      undefined,
      dto.type === 'kyc' || dto.type === 'document' || dto.type === 'org-document'
        ? 'raw'
        : 'image',
    );
  }

  // Authorization here depends on the request body's `type`/`campaignId`, not just
  // the caller's role, so a binary RolesGuard-style gate doesn't fit — this stays
  // a controller method (needs `this.prisma` for the ownership lookup) rather than
  // a standalone guard, but is pulled out of the handler so it's independently
  // readable and testable.
  private async assertCanUpload(dto: SignedUrlRequestDto, user: JwtPayload): Promise<void> {
    const isAdmin = isAdminRole(user.role);

    // Blog images (covers + inline editor images): anyone who can write posts — admins, blog
    // editors, and campaigners writing about their campaigns. Editor status is read from the DB
    // so a revoked editor loses upload access immediately.
    if (dto.type === 'blog') {
      if (!isAdmin && !user.isCampaigner) {
        const editor = await this.prisma.user.findFirst({
          where: { id: user.sub, isBlogEditor: true, deletedAt: null },
          select: { id: true },
        });
        if (!editor) {
          throw new ForbiddenException('Only blog authors can upload blog images');
        }
      }
    } else if (dto.type === 'kyc') {
      // KYC uploads are restricted to campaigners and admins; no campaignId needed
      if (!isAdmin && !user.isCampaigner) {
        throw new ForbiddenException('Insufficient permissions to upload KYC documents');
      }
    } else if (dto.type === 'org-document') {
      // Organization registration doc is uploaded before the campaign exists (at
      // creation time), so — like 'kyc' — no campaignId/ownership check applies yet.
      if (!isAdmin && !user.isCampaigner) {
        throw new ForbiddenException('Insufficient permissions to upload organization documents');
      }
    } else if (dto.type === 'document' && !isAdmin && !user.isCampaigner) {
      // Campaign documents are restricted to campaigners and admins
      throw new ForbiddenException('Insufficient permissions to upload documents');
    } else if (dto.campaignId && !isAdmin) {
      // For campaign-scoped uploads, verify the requesting user owns the campaign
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
      throw new BadRequestException('campaignId is required for document and update uploads');
    }
  }
}
