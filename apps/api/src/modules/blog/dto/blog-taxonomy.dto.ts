import { IsBoolean, IsOptional, IsString, IsUrl, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';

export class CreateBlogCategoryDto {
  @ApiProperty({ example: 'Impact Stories', maxLength: 60 })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name: string;

  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;
}

export class UpdateBlogCategoryDto extends PartialType(CreateBlogCategoryDto) {}

export class CreateBlogTagDto {
  @ApiProperty({ example: 'Ramadan', maxLength: 40 })
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  name: string;
}

export class UpdateBlogTagDto extends CreateBlogTagDto {}

export class CreateBlogSeriesDto {
  @ApiProperty({ example: 'Zakat Explained', maxLength: 100 })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  title: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ description: 'Must be hosted on our Cloudinary account' })
  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  coverImageUrl?: string;
}

export class UpdateBlogSeriesDto extends PartialType(CreateBlogSeriesDto) {}

export class SetBlogEditorDto {
  @ApiProperty({ description: 'Grant (true) or revoke (false) blog editor access' })
  @IsBoolean()
  isBlogEditor: boolean;
}
