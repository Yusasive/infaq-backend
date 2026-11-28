import { describe, it, expect, beforeEach } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { CloudinaryService } from './cloudinary.service';

describe('CloudinaryService', () => {
  let service: CloudinaryService;

  beforeEach(() => {
    const config = {
      getOrThrow: () => 'cloudinary://test_key:test_secret@ddxssowqb',
    } as unknown as ConfigService;

    service = new CloudinaryService(config);
  });

  describe('generateSignedUploadUrl', () => {
    it('returns resourceType and matching upload URL for raw uploads', async () => {
      const result = await service.generateSignedUploadUrl(
        'campaigns/documents/private',
        undefined,
        'raw',
      );

      expect(result.cloudName).toBe('ddxssowqb');
      expect(result.apiKey).toBe('test_key');
      expect(result.folder).toBe('campaigns/documents/private');
      expect(result.resourceType).toBe('raw');
      expect(result.url).toBe('https://api.cloudinary.com/v1_1/ddxssowqb/raw/upload');
      expect(result.signature).toBeTruthy();
      expect(typeof result.timestamp).toBe('number');
    });

    it('defaults resourceType to image', async () => {
      const result = await service.generateSignedUploadUrl('campaigns/covers');

      expect(result.resourceType).toBe('image');
      expect(result.url).toBe('https://api.cloudinary.com/v1_1/ddxssowqb/image/upload');
    });
  });

  describe('parseAssetUrl', () => {
    it('parses an image-uploaded PDF URL with version segment', () => {
      const parsed = service.parseAssetUrl(
        'https://res.cloudinary.com/ddxssowqb/image/upload/v1795646579/campaigns/documents/private/nc8acwgydwpzuoqrldcb.pdf',
      );

      expect(parsed).toEqual({
        resourceType: 'image',
        deliveryType: 'upload',
        publicId: 'campaigns/documents/private/nc8acwgydwpzuoqrldcb',
        format: 'pdf',
        extension: 'pdf',
        fileName: 'nc8acwgydwpzuoqrldcb.pdf',
        folderPath: 'campaigns/documents/private',
      });
    });

    it('parses a raw-uploaded PDF URL preserving extension in publicId', () => {
      const parsed = service.parseAssetUrl(
        'https://res.cloudinary.com/ddxssowqb/raw/upload/v1795646579/campaigns/documents/private/doc.pdf',
      );

      expect(parsed).toEqual({
        resourceType: 'raw',
        deliveryType: 'upload',
        publicId: 'campaigns/documents/private/doc.pdf',
        format: '',
        extension: 'pdf',
        fileName: 'doc.pdf',
        folderPath: 'campaigns/documents/private',
      });
    });

    it('rejects foreign hosts, other clouds, and path traversal', () => {
      expect(service.parseAssetUrl('https://evil.com/ddxssowqb/image/upload/a.pdf')).toBeNull();
      expect(
        service.parseAssetUrl('https://res.cloudinary.com/othercloud/image/upload/a.pdf'),
      ).toBeNull();
      expect(
        service.parseAssetUrl(
          'https://res.cloudinary.com/ddxssowqb/image/upload/campaigns/../secret.pdf',
        ),
      ).toBeNull();
      expect(service.parseAssetUrl('not-a-url')).toBeNull();
    });
  });

  describe('generateSignedAccessUrl', () => {
    it('generates a signed Cloudinary download URL for image PDFs', async () => {
      const url = await service.generateSignedAccessUrl(
        'campaigns/documents/private/nc8acwgydwpzuoqrldcb',
        120,
        { resourceType: 'image', format: 'pdf', deliveryType: 'upload' },
      );

      expect(url).toContain('https://api.cloudinary.com/v1_1/ddxssowqb/image/download?');
      expect(url).toContain('format=pdf');
      expect(url).toContain('signature=');
      expect(url).toContain('api_key=test_key');
    });

    it('generates a signed Cloudinary download URL for raw PDFs', async () => {
      const url = await service.generateSignedAccessUrl(
        'campaigns/documents/private/doc.pdf',
        120,
        { resourceType: 'raw', format: '', deliveryType: 'upload' },
      );

      expect(url).toContain('https://api.cloudinary.com/v1_1/ddxssowqb/raw/download?');
      expect(url).toContain('public_id=campaigns%2Fdocuments%2Fprivate%2Fdoc.pdf');
      expect(url).toContain('signature=');
    });
  });
});
