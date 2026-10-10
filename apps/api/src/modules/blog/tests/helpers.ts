import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '../../../common/services/prisma.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { BlogCacheService } from '../blog-cache.service';

export const CLOUD_PREFIX = 'https://res.cloudinary.com/infaqcloud/';

export const TEST_CONFIG: Record<string, string> = {
  CLOUDINARY_URL: 'cloudinary://key:secret@infaqcloud',
  APP_URL: 'https://infaq.ng',
  JWT_SECRET: 'test-jwt-secret',
};

export function makeConfig(overrides: Record<string, string> = {}) {
  const values = { ...TEST_CONFIG, ...overrides };
  const config = mockDeep<ConfigService>();
  config.get.mockImplementation(
    ((key: string, fallback?: unknown) => values[key] ?? fallback) as any,
  );
  config.getOrThrow.mockImplementation(((key: string) => {
    if (!(key in values)) throw new Error(`missing ${key}`);
    return values[key];
  }) as any);
  return config;
}

export function makeCommonMocks() {
  const prisma = mockDeep<PrismaService>();
  prisma.$transaction.mockImplementation((ops: any) => Promise.all(ops) as any);

  const auditLogs = mockDeep<AuditLogsService>();
  auditLogs.log.mockResolvedValue(undefined as any);

  const notifications = mockDeep<NotificationsService>();

  // Pass-through cache: always runs the loader.
  const cache = mockDeep<BlogCacheService>();
  cache.wrap.mockImplementation(((_key: string, load: () => Promise<unknown>) => load()) as any);
  cache.invalidate.mockResolvedValue(undefined);

  return { prisma, auditLogs, notifications, cache } as {
    prisma: DeepMockProxy<PrismaService>;
    auditLogs: DeepMockProxy<AuditLogsService>;
    notifications: DeepMockProxy<NotificationsService>;
    cache: DeepMockProxy<BlogCacheService>;
  };
}
