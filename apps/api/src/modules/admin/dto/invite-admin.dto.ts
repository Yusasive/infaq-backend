import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { UserRole } from '@infaq/types';

export class InviteAdminDto {
  @ApiProperty({ example: 'newadmin@infaq.ng' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'Fatima' })
  @IsString()
  @IsNotEmpty()
  firstName: string;

  @ApiProperty({ example: 'Al-Zahraa' })
  @IsString()
  @IsNotEmpty()
  lastName: string;

  @ApiPropertyOptional({
    enum: [UserRole.ADMIN, UserRole.SUPER_ADMIN],
    default: UserRole.ADMIN,
    description: 'Role to assign — ADMIN or SUPER_ADMIN. Defaults to ADMIN.',
  })
  @IsOptional()
  @IsEnum([UserRole.ADMIN, UserRole.SUPER_ADMIN], {
    message: 'role must be ADMIN or SUPER_ADMIN',
  })
  role?: UserRole.ADMIN | UserRole.SUPER_ADMIN;
}
