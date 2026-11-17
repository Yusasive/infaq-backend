import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException } from '@nestjs/common';
import { AdminMessageAudience } from '@prisma/client';
import { EmailJobType } from '@infaq/types';

import { AdminMessagesService } from '../admin-messages.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

describe('AdminMessagesService.send', () => {
  let service: AdminMessagesService;
  let prisma: DeepMockProxy<PrismaService>;
  let notifications: DeepMockProxy<NotificationsService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;

  const base = { subject: 'Hello there', body: 'A message long enough to send.' };

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    notifications = mockDeep<NotificationsService>();
    auditLogs = mockDeep<AuditLogsService>();
    service = new AdminMessagesService(prisma, notifications, auditLogs);
    prisma.adminMessage.create.mockResolvedValue({
      id: 'msg_1',
      audience: AdminMessageAudience.SELECTED,
    } as never);
  });

  it('queues one email per recipient and records the send', async () => {
    prisma.user.count.mockResolvedValue(2);
    prisma.user.findMany.mockResolvedValue([
      { id: 'u1', email: 'a@x.com', firstName: 'Aisha' },
      { id: 'u2', email: 'b@x.com', firstName: null },
    ] as never);

    const res = await service.send('admin_1', {
      ...base,
      audience: AdminMessageAudience.SELECTED,
      userIds: ['u1', 'u2'],
    });

    expect(res.recipientCount).toBe(2);
    const jobs = notifications.enqueueEmailBatch.mock.calls[0][0];
    expect(jobs).toHaveLength(2);
    expect(jobs[0]).toMatchObject({ type: EmailJobType.ADMIN_MESSAGE, to: 'a@x.com' });
    expect(auditLogs.log).toHaveBeenCalledOnce();
  });

  it('only targets active users with a verified email', async () => {
    prisma.user.count.mockResolvedValue(1);
    prisma.user.findMany.mockResolvedValue([
      { id: 'u1', email: 'a@x.com', firstName: 'A' },
    ] as never);

    await service.send('admin_1', { ...base, audience: AdminMessageAudience.DONORS });

    const where = prisma.user.count.mock.calls[0][0]?.where;
    expect(where).toMatchObject({ deletedAt: null, emailVerified: { not: null } });
  });

  it('rejects when a selected user is ineligible, sending nothing', async () => {
    prisma.user.count.mockResolvedValue(1);
    await expect(
      service.send('admin_1', {
        ...base,
        audience: AdminMessageAudience.SELECTED,
        userIds: ['u1', 'ghost'],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(notifications.enqueueEmailBatch).not.toHaveBeenCalled();
    expect(prisma.adminMessage.create).not.toHaveBeenCalled();
  });

  it('rejects an audience with no recipients', async () => {
    prisma.user.count.mockResolvedValue(0);
    await expect(
      service.send('admin_1', { ...base, audience: AdminMessageAudience.CAMPAIGNERS }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
