import { UserRole } from '@infaq/types';
import { UserRole as PrismaUserRole } from '@prisma/client';

// @infaq/types.UserRole and @prisma/client's generated UserRole are separate
// nominal enum declarations for the same domain values (the latter is codegen'd
// from schema.prisma and can't import the former, which is also consumed by
// non-backend packages). Call sites pass either depending on whether the role
// came off a JwtPayload or a freshly-queried Prisma User row.
export function isAdminRole(role: UserRole | PrismaUserRole): boolean {
  return role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
}
