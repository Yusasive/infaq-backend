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

  it('filters DONORS by SUCCESSFUL donations and includes SQL-deduplicated guest donors', async () => {
    notifications.buildUnsubscribeUrl.mockImplementation(
      (email: string) => `https://api.infaq.ng/api/v1/notifications/unsubscribe?token=sig_${email}`,
    );
    notifications.getSuppressedEmailSet.mockResolvedValue(new Set(['suppressed@x.com']));
    prisma.user.count.mockResolvedValue(1);
    prisma.user.findMany.mockResolvedValue([
      { id: 'u1', email: 'registered@x.com', firstName: 'Aisha' },
    ] as never);
    prisma.$queryRaw.mockResolvedValue([
      { email: 'guest@x.com', firstName: 'Guest Donor' },
    ] as never);

    const res = await service.send('admin_1', {
      ...base,
      audience: AdminMessageAudience.DONORS,
      isHtml: true,
      body: '<p>Ramadan Mubarak! <script>alert(1)</script><strong>Join us</strong>.</p>',
      ctaLabel: 'Browse Ramadan',
      ctaUrl: 'https://infaq.ng/ramadan',
    });

    const where = prisma.user.count.mock.calls[0][0]?.where;
    expect(where).toMatchObject({
      deletedAt: null,
      emailVerified: { not: null },
      email: { notIn: ['suppressed@x.com'] },
      donations: { some: { status: 'SUCCESSFUL' } },
    });
    expect(res.registeredCount).toBe(1);
    expect(res.guestCount).toBe(1);
    expect(res.recipientCount).toBe(2);

    const allQueued = notifications.enqueueEmailBatch.mock.calls.flatMap((c) => c[0]);
    expect(allQueued.map((j) => j.to)).toEqual(['registered@x.com', 'guest@x.com']);
    expect(allQueued[0].payload.isHtml).toBe(true);
    expect(allQueued[0].payload.body).not.toContain('<script>');
    expect(allQueued[0].payload.ctaLabel).toBe('Browse Ramadan');
    expect(allQueued[0].payload.ctaUrl).toBe('https://infaq.ng/ramadan');
    expect(allQueued[1].payload.unsubscribeUrl).toBe(
      'https://api.infaq.ng/api/v1/notifications/unsubscribe?token=sig_guest@x.com',
    );
  });

  it('supports CAMPAIGN_DONORS audience and SQL previewAudience count', async () => {
    prisma.campaign.findFirst.mockResolvedValue({ id: 'cmp_1' } as never);
    prisma.user.count.mockResolvedValue(1);
    prisma.$queryRaw.mockResolvedValue([{ count: 1n }] as never);

    const preview = await service.previewAudience({
      audience: AdminMessageAudience.CAMPAIGN_DONORS,
      campaignId: 'cmp_1',
    });

    expect(preview).toEqual({ recipientCount: 2, registeredCount: 1, guestCount: 1 });
  });
});
