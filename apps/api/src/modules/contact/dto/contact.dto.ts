import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CreateContactDto {
  @ApiProperty({ example: 'Yusuf Abdullahi' })
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string;

  @ApiProperty({ example: 'yusuf@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'Question about my donation refund' })
  @IsString()
  @MinLength(5)
  @MaxLength(150)
  subject: string;

  @ApiProperty({ example: 'I made a donation last week and I would like to...' })
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  message: string;
}

export class ReplyContactDto {
  @ApiProperty({ example: 'Thank you for reaching out. We have reviewed your request...' })
  @IsString()
  @MinLength(10)
  @MaxLength(2000)
  replyMessage: string;
}
