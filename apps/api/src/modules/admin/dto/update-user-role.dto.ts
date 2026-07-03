import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { UserRole } from '@infaq/types';

export class UpdateUserRoleDto {
  @ApiProperty({
    enum: UserRole,
    example: UserRole.ADMIN,
    description: 'New role to assign to the target user.',
  })
  @IsEnum(UserRole, { message: 'role must be one of DONOR, ADMIN, SUPER_ADMIN' })
  role: UserRole;
}
