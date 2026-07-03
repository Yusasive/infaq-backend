import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mockDeep, DeepMockProxy } from 'vitest-mock-extended';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CampaignerTier, KycStatus, KycTierTarget } from '@prisma/client';

import { KycService } from '../kyc.service';
import { PrismaService } from '../../../common/services/prisma.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { MAX_KYC_RESUBMISSIONS } from '../../../common/constants/kyc.constants';
import { SubmitKycDto, KycTierTargetDto } from '../dto/kyc.dto';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

// ─── Shared fixtures ──────────────────────────────────────────────────────────

const CAMPAIGNER_ID = 'user_campaigner';
const ADMIN_ID = 'user_admin';
const SUBMISSION_ID = 'sub_001';

const makeUser = (overrides: Record<string, unknown> = {}) => ({
  id: CAMPAIGNER_ID,
  email: 'campaigner@infaq.ng',
  firstName: 'Yusuf',
  lastName: 'Abdullahi',
  campaignerTier: CampaignerTier.UNVERIFIED,
  role: 'CAMPAIGNER',
  deletedAt: null,
  ...overrides,
});

const makeSubmission = (overrides: Record<string, unknown> = {}) => ({
  id: SUBMISSION_ID,
  userId: CAMPAIGNER_ID,
  targetTier: KycTierTarget.BASIC,
  status: KycStatus.PENDING,
  documentUrls: ['https://res.cloudinary.com/sample/doc.jpg'],
  nin: null,
  bvn: null,
  rejectionReason: null,
  resubmissionCount: 0,
  reviewedById: null,
  reviewedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  user: makeUser(),
  ...overrides,
});

const submitDto = (overrides: Partial<SubmitKycDto> = {}): SubmitKycDto => ({
  targetTier: KycTierTargetDto.BASIC,
  documentUrls: ['https://res.cloudinary.com/sample/doc.jpg'],
  ...overrides,
});

// ─── Test suite ───────────────────────────────────────────────────────────────

describe('KycService', () => {
  let service: KycService;
  let prisma: DeepMockProxy<PrismaService>;
  let notifications: DeepMockProxy<NotificationsService>;
  let config: DeepMockProxy<ConfigService>;
  let auditLogs: DeepMockProxy<AuditLogsService>;

  beforeEach(() => {
    prisma = mockDeep<PrismaService>();
    notifications = mockDeep<NotificationsService>();
    config = mockDeep<ConfigService>();
    auditLogs = mockDeep<AuditLogsService>();
    auditLogs.buildData.mockImplementation((...args: any[]) => args[0]);

    (config.get as any).mockImplementation((key: string, def?: any) =>
      key === 'APP_URL' ? 'http://localhost:3000' : (def ?? 'http://localhost:3000'),
    );

    service = new KycService(prisma as any, notifications, config, auditLogs);
  });

  // ── submit() ───────────────────────────────────────────────────────────────

  describe('submit()', () => {
    it('creates a BASIC submission for an UNVERIFIED user', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);
      prisma.kycSubmission.findFirst
        .mockResolvedValueOnce(null) // no pending
        .mockResolvedValueOnce(null) // no permanently rejected
        .mockResolvedValueOnce(null); // no last declined
      prisma.kycSubmission.create.mockResolvedValue(makeSubmission() as any);
      prisma.user.findMany.mockResolvedValue([]);
      notifications.enqueueEmailBatch.mockResolvedValue(undefined);

      const result = await service.submit(CAMPAIGNER_ID, submitDto());
      expect(result.status).toBe(KycStatus.PENDING);
      expect(result.targetTier).toBe(KycTierTarget.BASIC);
      expect(result.resubmissionCount).toBe(0);
    });

    it('creates a VERIFIED submission for a BASIC user', async () => {
      prisma.user.findUnique.mockResolvedValue(
        makeUser({ campaignerTier: CampaignerTier.BASIC }) as any,
      );
      prisma.kycSubmission.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      const verifiedSub = makeSubmission({ targetTier: KycTierTarget.VERIFIED });
      prisma.kycSubmission.create.mockResolvedValue(verifiedSub as any);
      prisma.user.findMany.mockResolvedValue([]);
      notifications.enqueueEmailBatch.mockResolvedValue(undefined);

      const result = await service.submit(
        CAMPAIGNER_ID,
        submitDto({ targetTier: KycTierTargetDto.VERIFIED }),
      );
      expect(result.targetTier).toBe(KycTierTarget.VERIFIED);
    });

    it('sets resubmissionCount = lastDeclined.resubmissionCount + 1 on resubmission', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);
      prisma.kycSubmission.findFirst
        .mockResolvedValueOnce(null) // no pending
        .mockResolvedValueOnce(null) // no permanently rejected
        .mockResolvedValueOnce(
          makeSubmission({ status: KycStatus.DECLINED, resubmissionCount: 1 }) as any,
        );

      const captured = makeSubmission({ resubmissionCount: 2 });
      prisma.kycSubmission.create.mockResolvedValue(captured as any);
      prisma.user.findMany.mockResolvedValue([]);
      notifications.enqueueEmailBatch.mockResolvedValue(undefined);

      await service.submit(CAMPAIGNER_ID, submitDto());

      expect(prisma.kycSubmission.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ resubmissionCount: 2 }) }),
      );
    });

    it('throws NotFoundException when user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.submit('ghost', submitDto())).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when user is already VERIFIED', async () => {
      prisma.user.findUnique.mockResolvedValue(
        makeUser({ campaignerTier: CampaignerTier.VERIFIED }) as any,
      );

      await expect(service.submit(CAMPAIGNER_ID, submitDto())).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when BASIC user applies for BASIC again', async () => {
      prisma.user.findUnique.mockResolvedValue(
        makeUser({ campaignerTier: CampaignerTier.BASIC }) as any,
      );

      await expect(
        service.submit(CAMPAIGNER_ID, submitDto({ targetTier: KycTierTargetDto.BASIC })),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when UNVERIFIED user applies for VERIFIED', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);

      await expect(
        service.submit(CAMPAIGNER_ID, submitDto({ targetTier: KycTierTargetDto.VERIFIED })),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when a PENDING submission already exists for the tier', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);
      prisma.kycSubmission.findFirst.mockResolvedValueOnce(makeSubmission() as any); // pending exists

      await expect(service.submit(CAMPAIGNER_ID, submitDto())).rejects.toThrow(BadRequestException);
    });

    it('throws ForbiddenException when user has a PERMANENTLY_REJECTED submission', async () => {
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);
      prisma.kycSubmission.findFirst
        .mockResolvedValueOnce(null) // no pending
        .mockResolvedValueOnce(makeSubmission({ status: KycStatus.PERMANENTLY_REJECTED }) as any); // permanently rejected record found

      await expect(service.submit(CAMPAIGNER_ID, submitDto())).rejects.toThrow(ForbiddenException);
    });

    it('notifies all admins via email batch on success', async () => {
      const adminUser = makeUser({ id: ADMIN_ID, role: 'ADMIN', email: 'admin@infaq.ng' });
      prisma.user.findUnique.mockResolvedValue(makeUser() as any);
      prisma.kycSubmission.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      prisma.kycSubmission.create.mockResolvedValue(makeSubmission() as any);
      prisma.user.findMany.mockResolvedValue([adminUser as any]);
      notifications.enqueueEmailBatch.mockResolvedValue(undefined);

      await service.submit(CAMPAIGNER_ID, submitDto());

      expect(notifications.enqueueEmailBatch).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ to: 'admin@infaq.ng' })]),
      );
    });
  });

  // ── getMyStatus() ──────────────────────────────────────────────────────────

  describe('getMyStatus()', () => {
    it('returns currentTier and submission history', async () => {
      prisma.user.findUnique.mockResolvedValue({
        campaignerTier: CampaignerTier.UNVERIFIED,
      } as any);
      prisma.kycSubmission.findMany.mockResolvedValue([makeSubmission() as any]);

      const result = await service.getMyStatus(CAMPAIGNER_ID);
      expect(result.currentTier).toBe(CampaignerTier.UNVERIFIED);
      expect(result.submissions).toHaveLength(1);
    });

    it('throws NotFoundException when user does not exist', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.getMyStatus('ghost')).rejects.toThrow(NotFoundException);
    });
  });

  // ── getPendingQueue() ─────────────────────────────────────────────────────

  describe('getPendingQueue()', () => {
    it('returns paginated PENDING submissions', async () => {
      const sub = makeSubmission();
      prisma.$transaction.mockResolvedValue([[sub], 1] as any);

      const result = await service.getPendingQueue(1, 20);
      expect(result.data).toHaveLength(1);
      expect(result.meta.total).toBe(1);
    });

    it('returns empty list when queue is empty', async () => {
      prisma.$transaction.mockResolvedValue([[], 0] as any);

      const result = await service.getPendingQueue(1, 20);
      expect(result.data).toHaveLength(0);
      expect(result.meta.total).toBe(0);
    });
  });

  // ── getSubmission() ───────────────────────────────────────────────────────

  describe('getSubmission()', () => {
    it('returns the submission with user and reviewer details', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(makeSubmission() as any);

      const result = await service.getSubmission(SUBMISSION_ID);
      expect(result.id).toBe(SUBMISSION_ID);
    });

    it('throws NotFoundException for an unknown submission ID', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(null);

      await expect(service.getSubmission('bogus')).rejects.toThrow(NotFoundException);
    });
  });

  // ── approve() ─────────────────────────────────────────────────────────────

  describe('approve()', () => {
    it('approves BASIC submission and promotes UNVERIFIED user to BASIC', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(makeSubmission() as any);
      prisma.$transaction.mockResolvedValue([{}, {}] as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      const result = await service.approve(SUBMISSION_ID, ADMIN_ID);
      expect(result.message).toContain('BASIC');
    });

    it('approves VERIFIED submission and promotes BASIC user to VERIFIED', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({
          targetTier: KycTierTarget.VERIFIED,
          user: makeUser({ campaignerTier: CampaignerTier.BASIC }),
        }) as any,
      );
      prisma.$transaction.mockResolvedValue([{}, {}] as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      const result = await service.approve(SUBMISSION_ID, ADMIN_ID);
      expect(result.message).toContain('VERIFIED');
    });

    it('throws NotFoundException for unknown submission', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(null);

      await expect(service.approve('bogus', ADMIN_ID)).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException when submission is not PENDING', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ status: KycStatus.APPROVED }) as any,
      );

      await expect(service.approve(SUBMISSION_ID, ADMIN_ID)).rejects.toThrow(BadRequestException);
    });

    it('throws ForbiddenException when admin tries to approve their own submission', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ userId: ADMIN_ID }) as any,
      );

      await expect(service.approve(SUBMISSION_ID, ADMIN_ID)).rejects.toThrow(ForbiddenException);
    });

    it('throws BadRequestException when user already holds the target tier or higher (prevents tier regression)', async () => {
      // User is already VERIFIED; approving a BASIC submission would downgrade them
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({
          targetTier: KycTierTarget.BASIC,
          user: makeUser({ campaignerTier: CampaignerTier.VERIFIED }),
        }) as any,
      );

      await expect(service.approve(SUBMISSION_ID, ADMIN_ID)).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when BASIC user approves another BASIC submission (same tier)', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({
          targetTier: KycTierTarget.BASIC,
          user: makeUser({ campaignerTier: CampaignerTier.BASIC }),
        }) as any,
      );

      await expect(service.approve(SUBMISSION_ID, ADMIN_ID)).rejects.toThrow(BadRequestException);
    });

    it('sends approval email to the campaigner', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(makeSubmission() as any);
      prisma.$transaction.mockResolvedValue([{}, {}] as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      await service.approve(SUBMISSION_ID, ADMIN_ID);

      expect(notifications.enqueueEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'campaigner@infaq.ng' }),
      );
    });
  });

  // ── decline() ────────────────────────────────────────────────────────────

  describe('decline()', () => {
    const declineDto = { reason: 'Document was too blurry to verify identity.' };

    it('declines a first submission and marks it DECLINED (not permanent)', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ resubmissionCount: 0 }) as any,
      );
      prisma.kycSubmission.update.mockResolvedValue({} as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      const result = await service.decline(SUBMISSION_ID, ADMIN_ID, declineDto);
      expect(result.message).toBe('KYC declined');
      expect(prisma.kycSubmission.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: KycStatus.DECLINED }),
        }),
      );
    });

    it(`permanently rejects when resubmissionCount equals MAX_KYC_RESUBMISSIONS (${MAX_KYC_RESUBMISSIONS})`, async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ resubmissionCount: MAX_KYC_RESUBMISSIONS }) as any,
      );
      prisma.kycSubmission.update.mockResolvedValue({} as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      const result = await service.decline(SUBMISSION_ID, ADMIN_ID, declineDto);
      expect(result.message).toBe('KYC permanently rejected');
      expect(prisma.kycSubmission.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: KycStatus.PERMANENTLY_REJECTED }),
        }),
      );
    });

    it(`does NOT permanently reject when resubmissionCount is MAX_KYC_RESUBMISSIONS - 1`, async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ resubmissionCount: MAX_KYC_RESUBMISSIONS - 1 }) as any,
      );
      prisma.kycSubmission.update.mockResolvedValue({} as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      const result = await service.decline(SUBMISSION_ID, ADMIN_ID, declineDto);
      expect(result.message).toBe('KYC declined');
    });

    it('sends correct resubmissionsLeft in decline email', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ resubmissionCount: 1 }) as any,
      );
      prisma.kycSubmission.update.mockResolvedValue({} as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      await service.decline(SUBMISSION_ID, ADMIN_ID, declineDto);

      expect(notifications.enqueueEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({
            resubmissionsLeft: MAX_KYC_RESUBMISSIONS - 1,
          }),
        }),
      );
    });

    it('sends resubmissionsLeft = MAX_KYC_RESUBMISSIONS after first decline (resubmissionCount 0)', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ resubmissionCount: 0 }) as any,
      );
      prisma.kycSubmission.update.mockResolvedValue({} as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      await service.decline(SUBMISSION_ID, ADMIN_ID, declineDto);

      expect(notifications.enqueueEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ resubmissionsLeft: MAX_KYC_RESUBMISSIONS }),
        }),
      );
    });

    it('throws NotFoundException for unknown submission', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(null);

      await expect(service.decline('bogus', ADMIN_ID, declineDto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws BadRequestException when submission is not PENDING', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ status: KycStatus.APPROVED }) as any,
      );

      await expect(service.decline(SUBMISSION_ID, ADMIN_ID, declineDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('throws ForbiddenException when admin tries to decline their own submission', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ userId: ADMIN_ID }) as any,
      );

      await expect(service.decline(SUBMISSION_ID, ADMIN_ID, declineDto)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('sends email to the campaigner with canResubmit=false when permanently rejected', async () => {
      prisma.kycSubmission.findUnique.mockResolvedValue(
        makeSubmission({ resubmissionCount: MAX_KYC_RESUBMISSIONS }) as any,
      );
      prisma.kycSubmission.update.mockResolvedValue({} as any);
      notifications.enqueueEmail.mockResolvedValue(undefined);

      await service.decline(SUBMISSION_ID, ADMIN_ID, declineDto);

      expect(notifications.enqueueEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ canResubmit: false, resubmissionsLeft: 0 }),
        }),
      );
    });
  });

  // ── Resubmission boundary table ───────────────────────────────────────────
  // MAX_KYC_RESUBMISSIONS = 3 → users get 1 initial + 3 resubmissions = 4 total attempts

  describe('resubmission boundary (MAX_KYC_RESUBMISSIONS = 3)', () => {
    const declineDto = { reason: 'Document was too blurry to verify identity.' };

    it.each([
      [0, 'DECLINED', false],
      [1, 'DECLINED', false],
      [2, 'DECLINED', false],
      [3, 'PERMANENTLY_REJECTED', true],
    ] as [number, string, boolean][])(
      'resubmissionCount=%i → status=%s, isPermanent=%s',
      async (resubmissionCount, expectedStatus, isPermanent) => {
        prisma.kycSubmission.findUnique.mockResolvedValue(
          makeSubmission({ resubmissionCount }) as any,
        );
        prisma.kycSubmission.update.mockResolvedValue({} as any);
        notifications.enqueueEmail.mockResolvedValue(undefined);

        await service.decline(SUBMISSION_ID, ADMIN_ID, declineDto);

        expect(prisma.kycSubmission.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: expectedStatus }),
          }),
        );

        const emailCall = vi.mocked(notifications.enqueueEmail).mock.calls[0][0] as any;
        expect(emailCall.payload.canResubmit).toBe(!isPermanent);

        vi.clearAllMocks();
        prisma.kycSubmission.update.mockResolvedValue({} as any);
        notifications.enqueueEmail.mockResolvedValue(undefined);
      },
    );
  });
});
