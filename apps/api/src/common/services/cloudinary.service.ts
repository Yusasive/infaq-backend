import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';

@Injectable()
export class CloudinaryService {
  private readonly logger = new Logger(CloudinaryService.name);

  constructor(private readonly config: ConfigService) {
    const cloudinaryUrl = this.config.getOrThrow<string>('CLOUDINARY_URL');
    const url = new URL(cloudinaryUrl.replace('cloudinary://', 'https://'));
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
    _resourceType: 'image' | 'raw' | 'auto' = 'image',
  ): Promise<{
    signature: string;
    timestamp: number;
    cloudName: string;
    apiKey: string;
    folder: string;
    publicId?: string;
  }> {
    const timestamp = Math.round(Date.now() / 1000);
    const params: Record<string, unknown> = { timestamp, folder };
    if (publicId) params.public_id = publicId;

    const signature = cloudinary.utils.api_sign_request(
      params,
      cloudinary.config().api_secret as string,
    );

    return {
      signature,
      timestamp,
      cloudName: cloudinary.config().cloud_name as string,
      apiKey: cloudinary.config().api_key as string,
      folder,
      publicId,
    };
  }

  async generateSignedAccessUrl(publicId: string, expiresInSeconds = 300): Promise<string> {
    return cloudinary.utils.private_download_url(publicId, 'pdf', {
      expires_at: Math.round(Date.now() / 1000) + expiresInSeconds,
    });
  }

  async deleteAsset(publicId: string, resourceType: 'image' | 'raw' = 'image'): Promise<void> {
    try {
      await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
    } catch (err) {
      this.logger.error(`Failed to delete Cloudinary asset ${publicId}:`, (err as Error).message);
    }
  }
}
