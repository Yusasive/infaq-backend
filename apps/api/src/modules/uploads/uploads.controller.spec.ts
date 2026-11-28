import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { UploadsController } from './uploads.controller';
import type {
  CloudinaryService,
  ParsedCloudinaryAsset,
} from '../../common/services/cloudinary.service';
import type { PrismaService } from '../../common/services/prisma.service';
import type { JwtPayload } from '@infaq/types';

function createMockResponse() {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: vi.fn((key: string, value: string) => {
      headers[key] = value;
    }),
    send: vi.fn(),
  };
  return { res: res as unknown as Response, headers, mocks: res };
}

describe('UploadsController', () => {
  let controller: UploadsController;
  let cloudinary: {
    generateSignedUploadUrl: ReturnType<typeof vi.fn>;
    parseAssetUrl: ReturnType<typeof vi.fn>;
    fetchSignedAsset: ReturnType<typeof vi.fn>;
  };
  let prisma: {
    campaign: { findFirst: ReturnType<typeof vi.fn> };
    user: { findFirst: ReturnType<typeof vi.fn> };
    kycSubmission: { findFirst: ReturnType<typeof vi.fn> };
  };

  beforeEach(() => {
    cloudinary = {
      generateSignedUploadUrl: vi.fn().mockResolvedValue({
        url: 'https://api.cloudinary.com/v1_1/ddxssowqb/raw/upload',
        signature: 'sig',
        timestamp: 1700000000,
        cloudName: 'ddxssowqb',
        apiKey: 'key',
        folder: 'campaigns/documents/private',
        resourceType: 'raw',
      }),
      parseAssetUrl: vi.fn(),
      fetchSignedAsset: vi.fn().mockResolvedValue({
        buffer: Buffer.from('%PDF-1.4'),
        contentType: 'application/pdf',
        fileName: 'doc.pdf',
      }),
    };

    prisma = {
      campaign: { findFirst: vi.fn() },
      user: { findFirst: vi.fn() },
      kycSubmission: { findFirst: vi.fn() },
    };

    controller = new UploadsController(
      cloudinary as unknown as CloudinaryService,
      prisma as unknown as PrismaService,
    );
  });

  describe('getSignedUrl', () => {
    it('uses raw by default for document uploads and honors image override for image documents', async () => {
      const admin = { sub: 'admin-1', role: 'ADMIN', isCampaigner: false } as JwtPayload;

      await controller.getSignedUrl({ type: 'document', campaignId: 'c1' }, admin);
      expect(cloudinary.generateSignedUploadUrl).toHaveBeenLastCalledWith(
        'campaigns/documents/private',
        undefined,
        'raw',
      );

      await controller.getSignedUrl(
        { type: 'document', campaignId: 'c1', resourceType: 'image' },
        admin,
      );
      expect(cloudinary.generateSignedUploadUrl).toHaveBeenLastCalledWith(
        'campaigns/documents/private',
        undefined,
        'image',
      );
    });

    it('always enforces image resourceType for cover uploads even if raw is requested', async () => {
      const user = { sub: 'u1', role: 'DONOR', isCampaigner: false } as JwtPayload;

      await controller.getSignedUrl({ type: 'cover', resourceType: 'raw' }, user);
      expect(cloudinary.generateSignedUploadUrl).toHaveBeenLastCalledWith(
        'campaigns/covers',
        undefined,
        'image',
      );
    });
  });

  describe('viewDocument', () => {
    const campaignPdfAsset: ParsedCloudinaryAsset = {
      resourceType: 'image',
      deliveryType: 'upload',
      publicId: 'campaigns/documents/private/doc',
      format: 'pdf',
      extension: 'pdf',
      fileName: 'doc.pdf',
      folderPath: 'campaigns/documents/private',
    };

    const kycPdfAsset: ParsedCloudinaryAsset = {
      resourceType: 'raw',
      deliveryType: 'upload',
      publicId: 'kyc/documents/private/id.pdf',
      format: '',
      extension: 'pdf',
      fileName: 'id.pdf',
      folderPath: 'kyc/documents/private',
    };

    it('streams public campaign documents inline without auth', async () => {
      cloudinary.parseAssetUrl.mockReturnValue(campaignPdfAsset);
      const { res, headers, mocks } = createMockResponse();

      await controller.viewDocument(
        'https://res.cloudinary.com/ddxssowqb/image/upload/v1/campaigns/documents/private/doc.pdf',
        { user: null } as unknown as Request & { user?: JwtPayload | null },
        res,
      );

      expect(headers['Content-Type']).toBe('application/pdf');
      expect(headers['Content-Disposition']).toBe('inline; filename="doc.pdf"');
      expect(mocks.send).toHaveBeenCalledWith(Buffer.from('%PDF-1.4'));
    });

    it('rejects unauthenticated access to KYC documents', async () => {
      cloudinary.parseAssetUrl.mockReturnValue(kycPdfAsset);
      const { res } = createMockResponse();

      await expect(
        controller.viewDocument(
          'https://res.cloudinary.com/ddxssowqb/raw/upload/v1/kyc/documents/private/id.pdf',
          { user: null } as unknown as Request & { user?: JwtPayload | null },
          res,
        ),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('allows admins to view KYC documents', async () => {
      cloudinary.parseAssetUrl.mockReturnValue(kycPdfAsset);
      const { res, headers, mocks } = createMockResponse();

      await controller.viewDocument(
        'https://res.cloudinary.com/ddxssowqb/raw/upload/v1/kyc/documents/private/id.pdf',
        {
          user: { sub: 'admin-1', role: 'ADMIN', isCampaigner: false },
        } as unknown as Request & { user?: JwtPayload | null },
        res,
      );

      expect(headers['Cache-Control']).toBe('private, no-store');
      expect(mocks.send).toHaveBeenCalled();
    });

    it('rejects non-owner non-admin users viewing KYC documents', async () => {
      cloudinary.parseAssetUrl.mockReturnValue(kycPdfAsset);
      prisma.kycSubmission.findFirst.mockResolvedValue(null);
      const { res } = createMockResponse();

      await expect(
        controller.viewDocument(
          'https://res.cloudinary.com/ddxssowqb/raw/upload/v1/kyc/documents/private/id.pdf',
          {
            user: { sub: 'user-2', role: 'DONOR', isCampaigner: true },
          } as unknown as Request & { user?: JwtPayload | null },
          res,
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects invalid URLs', async () => {
      cloudinary.parseAssetUrl.mockReturnValue(null);
      const { res } = createMockResponse();

      await expect(
        controller.viewDocument(
          'https://example.com/evil.pdf',
          { user: null } as unknown as Request & { user?: JwtPayload | null },
          res,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
