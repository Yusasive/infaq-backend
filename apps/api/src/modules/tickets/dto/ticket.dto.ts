import { IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TicketCategory } from '@prisma/client';

export class CreateTicketDto {
  @ApiProperty({ enum: TicketCategory, example: TicketCategory.REFUND })
  @IsEnum(TicketCategory)
  category: TicketCategory;

  @ApiProperty({ example: 'Request for refund of donation INF-abc123', maxLength: 150 })
  @IsString()
  @MinLength(5)
  @MaxLength(150)
  subject: string;

  @ApiProperty({
    example: 'I donated ₦5,000 to this campaign on 20 June but I would like a refund because...',
    minLength: 20,
  })
  @IsString()
  @MinLength(20)
  @MaxLength(2000)
  description: string;

  @ApiPropertyOptional({ description: 'Donation ID — required when category is REFUND' })
  @IsOptional()
  @IsString()
  donationId?: string;
}

export class ResolveTicketDto {
  @ApiProperty({ description: 'Resolution note shown to the user', minLength: 10 })
  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  resolution: string;
}
