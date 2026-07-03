import { describe, it, expect, beforeEach } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { CampaignVerificationService } from '../campaign-verification.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { RedisService } from '../../../common/services/redis.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { PaystackService } from '../../payments/paystack.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

const mockCampaign = {
  id: 'cmp_123',
  slug: 'test-campaign',
  title: 'Test Campaign',
  status: 'PENDING_REVIEW' as const,
  createdById: 'user_123',
  submittedById: 'user_123',
  reviewedById: null,
  resubmissionCount: 0,
  deletedAt: null,
  goalAmountKobo: 1000000n,
  rejectionReason: null,
} as any;

describe('CampaignVerificationService', () => {
  let service: CampaignVerificationService;
  let prisma: DeepMockProxy<PrismaService>;
  let redis: DeepMockProxy<RedisService>;
  let notifications: DeepMockProxy<NotificationsService>;
  let config: DeepMockProxy<ConfigService>;
  let paystack: DeepMockProxy<PaystackService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    redis = mockDeep<RedisService>();
    notifications = mockDeep<NotificationsService>();
    config = mockDeep<ConfigService>();
    paystack = mockDeep<PaystackService>();
    auditLogs = mockDeep<AuditLogsService>();
    auditLogs.buildData.mockImplementation((...args: any[]) => args[0]);

    config.get.mockReturnValue(3);
    config.getOrThrow.mockReturnValue('http://localhost:3000');

    service = new CampaignVerificationService(
      prisma as any,
      redis,
      notifications,
      config,
      paystack,
      auditLogs,
    );
  });

  describe('transitionStatus', () => {
    it('transitions PENDING_REVIEW → UNDER_REVIEW', async () => {
      prisma.campaign.findFirst.mockResolvedValue(mockCampaign);
      prisma.$transaction.mockResolvedValue([
        { ...mockCampaign, status: 'UNDER_REVIEW', reviewedById: 'admin_1' },
      ]);
      redis.del.mockResolvedValue(undefined);
      redis.delPattern.mockResolvedValue(undefined);
      prisma.user.findUnique.mockResolvedValue(null);

      const result = await service.transitionStatus('cmp_123', 'admin_1', 'UNDER_REVIEW' as any);
      expect(result.status).toBe('UNDER_REVIEW');
    });

    it('throws BadRequestException for invalid transition', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ ...mockCampaign, status: 'DRAFT' });

      await expect(service.transitionStatus('cmp_123', 'admin_1', 'LIVE' as any)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws BadRequestException when rejecting without reason', async () => {
      prisma.campaign.findFirst.mockResolvedValue({ ...mockCampaign, status: 'UNDER_REVIEW' });

      await expect(
        service.transitionStatus('cmp_123', 'admin_1', 'REJECTED' as any, {}),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException when campaign already under review by another admin', async () => {
      prisma.campaign.findFirst.mockResolvedValue({
        ...mockCampaign,
        status: 'UNDER_REVIEW',
        reviewedById: 'other_admin',
      });

      await expect(
        service.transitionStatus('cmp_123', 'admin_1', 'UNDER_REVIEW' as any),
      ).rejects.toThrow(ConflictException);
    });

    it('throws NotFoundException for non-existent campaign', async () => {
      prisma.campaign.findFirst.mockResolvedValue(null);

      await expect(
        service.transitionStatus('non_existent', 'admin_1', 'UNDER_REVIEW' as any),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('resubmission limits', () => {
    it('auto-archives on max resubmissions reached', async () => {
      const campaign = { ...mockCampaign, status: 'UNDER_REVIEW', resubmissionCount: 2 };
      prisma.campaign.findFirst.mockResolvedValue(campaign);
      prisma.$transaction.mockResolvedValue([{ ...campaign, status: 'ARCHIVED' }]);
      redis.del.mockResolvedValue(undefined);
      redis.delPattern.mockResolvedValue(undefined);
      prisma.user.findUnique.mockResolvedValue(null);

      const result = await service.transitionStatus('cmp_123', 'admin_1', 'REJECTED' as any, {
        rejectionReason: 'This is the rejection reason for auto archive test',
      });
      expect(result.status).toBe('ARCHIVED');
    });
  });
});
