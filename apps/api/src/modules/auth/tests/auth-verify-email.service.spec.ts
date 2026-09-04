import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

import { AuthService } from '../auth.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

const TOKEN = 'verify_token_abc';
const USER_ID = 'user_verify_001';

describe('AuthService.verifyEmail', () => {
  let service: AuthService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();

    service = new AuthService(
      prisma as any,
      mockDeep<JwtService>(),
      redis,
      mockDeep<NotificationsService>(),
      mockDeep<ConfigService>(),
      mockDeep<AuditLogsService>(),
    );
  });

  it('throws when the token has no matching redis entry', async () => {
    redis.get.mockResolvedValue(null);

    await expect(service.verifyEmail(TOKEN)).rejects.toThrow(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('throws when the token resolves to a user that no longer exists', async () => {
    redis.get.mockResolvedValue(USER_ID);
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(service.verifyEmail(TOKEN)).rejects.toThrow(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('marks the user verified on first use', async () => {
    redis.get.mockResolvedValue(USER_ID);
    prisma.user.findUnique.mockResolvedValue({ emailVerified: null } as any);

    const result = await service.verifyEmail(TOKEN);

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: USER_ID },
        data: expect.objectContaining({ emailVerified: expect.any(Date) }),
      }),
    );
    expect(result).toEqual({ message: 'Email verified successfully' });
  });

  it('is idempotent: a repeat call for an already-verified user succeeds without re-updating', async () => {
    redis.get.mockResolvedValue(USER_ID);
    prisma.user.findUnique.mockResolvedValue({ emailVerified: new Date('2026-01-01') } as any);

    const result = await service.verifyEmail(TOKEN);

    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(result).toEqual({ message: 'Email verified successfully' });
  });

  it('does not delete the verify token, letting scanner-prefetched links stay valid for the human click', async () => {
    redis.get.mockResolvedValue(USER_ID);
    prisma.user.findUnique.mockResolvedValue({ emailVerified: null } as any);

    await service.verifyEmail(TOKEN);

    expect(redis.del).not.toHaveBeenCalledWith(`verify:${TOKEN}`);
  });
});
