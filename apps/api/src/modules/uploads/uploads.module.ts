import { Module } from '@nestjs/common';
import { UploadsController } from './uploads.controller';
import { CloudinaryService } from '../../common/services/cloudinary.service';
import { PrismaService } from '../../common/services/prisma.service';

@Module({
  controllers: [UploadsController],
  providers: [CloudinaryService, PrismaService],
  exports: [CloudinaryService],
})
export class UploadsModule {}
