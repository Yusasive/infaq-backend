import {
  IsString,
  IsEnum,
  IsBoolean,
  IsOptional,
  IsInt,
  Min,
  MaxLength,
  MinLength,
  IsDateString,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  IsPhoneNumber,
  IsUrl,
  IsDefined,
  ValidateIf,
  ValidateNested,
  Matches,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  CauseType,
  GivingType,
  OrganizationType,
  RecipientType,
  UrgencyLevel,
} from '@prisma/client';

export class OrganizationDetailInputDto {
  @ApiProperty({ example: 'Masjid Al-Noor Foundation' })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  organizationName: string;

  @ApiProperty({ enum: OrganizationType, example: OrganizationType.NGO })
  @IsEnum(OrganizationType)
  organizationType: OrganizationType;

  @ApiProperty({ example: 'RC1234567' })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  registrationNumber: string;

  @ApiProperty({
    example:
      'https://res.cloudinary.com/example/raw/upload/organizations/documents/private/doc.pdf',
  })
  @IsUrl()
  registrationDocumentUrl: string;

  @ApiProperty({ example: 'Jane Doe' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  contactPersonName: string;

  @ApiProperty({ example: '+2348012345678' })
  @IsString()
  contactPersonPhone: string;
}

export class CreateCampaignDto {
  @ApiProperty({ example: 'Help Rebuild Masjid Al-Noor' })
  @IsString()
  @MinLength(10)
  @MaxLength(200)
  title: string;

  @ApiProperty({ example: 'Support the reconstruction of our community masjid after the fire.' })
  @IsString()
  @MinLength(10)
  @MaxLength(300)
  tagline: string;

  @ApiPropertyOptional({
    example: '+2348012345678',
    description: "Campaigner's phone number. Saved to their profile if not already set.",
  })
  @IsOptional()
  @IsPhoneNumber()
  phone?: string;

  @ApiProperty({
    description: 'Rich text HTML (min 100 chars)',
    example:
      '<p>Assalamu Alaikum. Masjid Al-Noor has been the heart of our community for over 30 years. Last month, a devastating fire destroyed a large portion of the prayer hall. We are seeking your generous donations to rebuild this sacred space. Every kobo raised goes directly to construction costs.</p>',
  })
  @IsString()
  @MinLength(100)
  story: string;

  @ApiPropertyOptional({ example: 'Verified by Sheikh Abdullah.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  shaykhNote?: string;

  @ApiProperty({ enum: CauseType, example: CauseType.MASJID })
  @IsEnum(CauseType)
  causeType: CauseType;

  @ApiProperty({ enum: GivingType, example: GivingType.SADAQAH })
  @IsEnum(GivingType)
  givingType: GivingType;

  @ApiPropertyOptional({ default: false, example: false })
  @IsOptional()
  @IsBoolean()
  isZakatEligible?: boolean;

  @ApiPropertyOptional({
    description: 'Required if isZakatEligible = true, min 50 chars',
    example: 'This campaign qualifies for Zakat as it supports individuals in dire need.',
  })
  @IsOptional()
  @IsString()
  @MinLength(50)
  zakatJustification?: string;

  @ApiProperty({
    description: 'Goal amount in kobo (₦1 = 100 kobo)',
    example: 5000000000,
  })
  @IsInt()
  @Min(5000000)
  @Type(() => Number)
  goalAmountKobo: number;

  @ApiPropertyOptional({ default: 'NGN', example: 'NGN' })
  @IsOptional()
  @IsString()
  currency?: string;

  @ApiProperty({ enum: RecipientType, example: RecipientType.CHARITY })
  @IsEnum(RecipientType)
  recipientType: RecipientType;

  @ApiPropertyOptional({
    type: OrganizationDetailInputDto,
    description: 'Required when recipientType = ORGANISATION',
  })
  @ValidateIf((o) => o.recipientType === RecipientType.ORGANISATION)
  @IsDefined()
  @ValidateNested()
  @Type(() => OrganizationDetailInputDto)
  organization?: OrganizationDetailInputDto;

  @ApiPropertyOptional({ example: 'Lagos, Nigeria' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @ApiPropertyOptional({ enum: UrgencyLevel, default: 'NORMAL', example: UrgencyLevel.HIGH })
  @IsOptional()
  @IsEnum(UrgencyLevel)
  urgencyLevel?: UrgencyLevel;

  @ApiPropertyOptional({
    description:
      'ISO 8601 date string, must be in the future. Send null on update to remove the deadline.',
    example: '2026-12-31T23:59:59.000Z',
    nullable: true,
  })
  @IsOptional()
  @IsDateString()
  endDate?: string | null;

  @ApiProperty({ description: 'Cloudinary URLs (min 1, max 3)', type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsString({ each: true })
  coverImages: string[];

  @ApiPropertyOptional({
    default: false,
    example: true,
    description: 'Marks the campaign as part of the Raise for Ramadan collection',
  })
  @IsOptional()
  @IsBoolean()
  isRamadan?: boolean;

  @ApiPropertyOptional({
    type: [String],
    example: ['ramadan', 'iftar', 'zakat'],
    description: 'Optional discovery tags (max 10, lowercase normalized)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    example: 'Ahmed Future Fund',
    description:
      'Name the campaigner wants on the donation bank account donors transfer to. ' +
      'Used when the account is provisioned at approval; falls back to the campaign title when empty.',
    minLength: 3,
    maxLength: 40,
  })
  // Blank -> null so clearing the field on edit reverts to the title fallback.
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') || null : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(40)
  @Matches(/^[A-Za-z0-9 .,'&-]+$/, {
    message: "donationAccountDisplayName may only contain letters, numbers, spaces and . , ' & -",
  })
  donationAccountDisplayName?: string | null;
}
