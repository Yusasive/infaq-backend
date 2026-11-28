import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';

export interface ParsedCloudinaryAsset {
  resourceType: 'image' | 'raw';
  deliveryType: 'upload' | 'authenticated' | 'private';
  publicId: string;
  format: string;
  extension: string;
  fileName: string;
  folderPath: string;
}

const MIME_TYPE_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

@Injectable()
export class CloudinaryService {
  private readonly logger = new Logger(CloudinaryService.name);
  private readonly cloudName: string;

  constructor(private readonly config: ConfigService) {
    const cloudinaryUrl = this.config.getOrThrow<string>('CLOUDINARY_URL');
    const url = new URL(cloudinaryUrl.replace('cloudinary://', 'https://'));
    this.cloudName = url.hostname;
    cloudinary.config({
      cloud_name: url.hostname,
      api_key: url.username,
      api_secret: url.password,
      secure: true,
    });
  }

  async generateSignedUploadUrl(
    folder: string,
    publicId?: string,
    resourceType: 'image' | 'raw' | 'auto' = 'image',
  ): Promise<{
    url: string;
    signature: string;
    timestamp: number;
    cloudName: string;
    apiKey: string;
    folder: string;
    resourceType: 'image' | 'raw' | 'auto';
    publicId?: string;
  }> {
    const timestamp = Math.round(Date.now() / 1000);
    const params: Record<string, unknown> = { timestamp, folder };
    if (publicId) params.public_id = publicId;

    const signature = cloudinary.utils.api_sign_request(
      params,
      cloudinary.config().api_secret as string,
    );

    const cloudName = this.cloudName;

    return {
      url: `https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`,
      signature,
      timestamp,
      cloudName,
      apiKey: cloudinary.config().api_key as string,
      folder,
      resourceType,
      publicId,
    };
  }

  parseAssetUrl(assetUrl: string): ParsedCloudinaryAsset | null {
    if (/(?:^|\/|\\)\.\.(?:\/|\\|$)|%2e%2e/i.test(assetUrl)) {
      return null;
    }

    let parsed: URL;
    try {
      parsed = new URL(assetUrl);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
      return null;
    }

    const segments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => {
        try {
          return decodeURIComponent(segment);
        } catch {
          return segment;
        }
      });

    // Expected: /<cloudName>/<resourceType>/<deliveryType>/[v<version>/]<publicId...>
    if (segments.length < 4) return null;

    const [cloud, resourceType, deliveryType, ...rest] = segments;
    if (cloud !== this.cloudName) return null;
    if (resourceType !== 'image' && resourceType !== 'raw') return null;
    if (
      deliveryType !== 'upload' &&
      deliveryType !== 'authenticated' &&
      deliveryType !== 'private'
    ) {
      return null;
    }

    // Reject path traversal
    if (rest.some((seg) => seg === '..' || seg === '.' || seg.includes('\\'))) {
      return null;
    }

    // Drop optional version segment (e.g. v1795646579)
    const assetSegments = /^v\d+$/.test(rest[0]) ? rest.slice(1) : rest;
    if (assetSegments.length === 0) return null;

    const fullPath = assetSegments.join('/');
    const fileName = assetSegments[assetSegments.length - 1];
    const folderPath = assetSegments.slice(0, -1).join('/');
    const dotIndex = fileName.lastIndexOf('.');
    const extension = dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : '';

    // For Cloudinary `image` resources, the extension is separate from `public_id`.
    // For `raw` resources, the extension is part of `public_id` and `format` is empty.
    const publicId =
      resourceType === 'image' && extension
        ? fullPath.slice(0, fullPath.length - extension.length - 1)
        : fullPath;
    const format = resourceType === 'image' ? extension : '';

    return {
      resourceType,
      deliveryType,
      publicId,
      format,
      extension,
      fileName,
      folderPath,
    };
  }

  async generateSignedAccessUrl(
    publicId: string,
    expiresInSeconds = 300,
    options?: {
      resourceType?: 'image' | 'raw';
      format?: string;
      deliveryType?: 'upload' | 'authenticated' | 'private';
    },
  ): Promise<string> {
    return cloudinary.utils.private_download_url(publicId, options?.format ?? 'pdf', {
      resource_type: options?.resourceType ?? 'image',
      type: options?.deliveryType ?? 'upload',
      expires_at: Math.round(Date.now() / 1000) + expiresInSeconds,
    });
  }

  async fetchSignedAsset(asset: ParsedCloudinaryAsset): Promise<{
    buffer: Buffer;
    contentType: string;
    fileName: string;
  }> {
    const signedUrl = await this.generateSignedAccessUrl(asset.publicId, 120, {
      resourceType: asset.resourceType,
      format: asset.format,
      deliveryType: asset.deliveryType,
    });

    const response = await fetch(signedUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      throw new Error(`Cloudinary asset fetch failed with status ${response.status}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const contentType =
      MIME_TYPE_BY_EXT[asset.extension] ??
      response.headers.get('content-type') ??
      'application/octet-stream';

    return {
      buffer: Buffer.from(arrayBuffer),
      contentType,
      fileName: asset.fileName.replace(/["\r\n]/g, '_'),
    };
  }

  async deleteAsset(publicId: string, resourceType: 'image' | 'raw' = 'image'): Promise<void> {
    try {
      await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
    } catch (err) {
      this.logger.error(`Failed to delete Cloudinary asset ${publicId}:`, (err as Error).message);
    }
  }
}
