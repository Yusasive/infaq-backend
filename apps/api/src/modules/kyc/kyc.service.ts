import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KycStatus, KycTierTarget, CampaignerTier, NotificationType } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { EmailJobType, UserRole } from '@infaq/types';
import { MAX_KYC_RESUBMISSIONS } from '../../common/constants/kyc.constants';
import { SubmitKycDto, DeclineKycDto, UpdateKycSubmissionDto } from './dto/kyc.dto';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AUDIT_ACTIONS } from '../audit-logs/audit-log-actions.constant';
import { ClientInfo } from '../../common/decorators/client-info.decorator';
import { AuditCategory } from '@prisma/client';

@Injectable()
export class KycService {
  private readonly logger = new Logger(KycService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ── Campaigner: Submit KYC ────────────────────────────────────────────────

  async submit(userId: string, dto: SubmitKycDto, clientInfo?: ClientInfo) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const targetTier = dto.targetTier as KycTierTarget;

    // Cannot apply for a tier you already have or lower
    if (
      user.campaignerTier === CampaignerTier.VERIFIED ||
      (user.campaignerTier === CampaignerTier.BASIC && targetTier === KycTierTarget.BASIC)
    ) {
      throw new BadRequestException('You already have this tier or higher');
    }

    // Must reach BASIC before applying for VERIFIED
    if (
      targetTier === KycTierTarget.VERIFIED &&
      user.campaignerTier === CampaignerTier.UNVERIFIED
    ) {
      throw new BadRequestException('You must reach BASIC tier before applying for VERIFIED');
    }

    // Check for an existing active (PENDING) submission for this target
    const pending = await this.prisma.kycSubmission.findFirst({
      where: { userId, targetTier, status: KycStatus.PENDING },
    });
    if (pending) {
      throw new BadRequestException('You already have a pending KYC submission for this tier');
    }

    // Dedicated check for permanent rejection — safer than relying on findFirst ordering
    const permanentlyRejected = await this.prisma.kycSubmission.findFirst({
      where: { userId, targetTier, status: KycStatus.PERMANENTLY_REJECTED },
    });
    if (permanentlyRejected) {
      throw new ForbiddenException(
        'Your KYC application has been permanently rejected for this tier',
      );
    }

    // Derive resubmission count from most-recent declined submission
    const lastDeclined = await this.prisma.kycSubmission.findFirst({
      where: { userId, targetTier, status: KycStatus.DECLINED },
      orderBy: { createdAt: 'desc' },
    });

    const resubmissionCount = lastDeclined ? lastDeclined.resubmissionCount + 1 : 0;

    const submission = await this.prisma.kycSubmission.create({
      data: {
        userId,
        targetTier,
        documentUrls: dto.documentUrls,
        nin: dto.nin,
        resubmissionCount,
      },
    });

    // Notify all admins
    const admins = await this.prisma.user.findMany({
      where: {
        role: { in: [UserRole.ADMIN, UserRole.SUPER_ADMIN] },
        deletedAt: null,
      },
    });

    await this.notifications.enqueueEmailBatch(
      admins.map((admin) => ({
        type: EmailJobType.KYC_SUBMITTED,
        to: admin.email,
        payload: {
          campaignerName: `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.email,
          campaignerEmail: user.email,
          targetTier,
          resubmissionCount,
          reviewUrl: `${this.config.get('APP_URL')}/admin/kyc/${submission.id}`,
        },
      })),
    );

    this.logger.log(`KYC submitted: user=${userId} targetTier=${targetTier}`);

    await this.auditLogs.log({
      actorId: userId,
      actorEmail: user.email,
      actorRole: user.role,
      category: AuditCategory.KYC,
      action: AUDIT_ACTIONS.KYC_SUBMITTED,
      targetType: 'KycSubmission',
      targetId: submission.id,
      description: `${user.email} submitted KYC for ${targetTier} tier`,
      metadata: { targetTier, resubmissionCount },
      ...clientInfo,
    });

    return submission;
  }

  // ── Campaigner: Get own KYC status ────────────────────────────────────────

  async getMyStatus(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { campaignerTier: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const submissions = await this.prisma.kycSubmission.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });

    return { currentTier: user.campaignerTier, submissions };
  }

  // ── Admin: Pending KYC queue ──────────────────────────────────────────────

  async getPendingQueue(page = 1, limit = 20) {
    return this.getSubmissions(KycStatus.PENDING, page, limit);
  }

  // ── Admin: KYC submissions, optionally filtered by status ─────────────────
  // Unlike getPendingQueue() (PENDING only, oldest-first — a work queue), this
  // covers APPROVED/DECLINED/PERMANENTLY_REJECTED too (or all statuses when
  // omitted), newest-first, so approved/declined submissions remain visible
  // after they're reviewed instead of disappearing once cleared from the queue.
  async getSubmissions(status?: KycStatus, page = 1, limit = 20) {
    const { skip, take } = paginate(page, limit);
    const where = status ? { status } : {};

    const [submissions, total] = await this.prisma.$transaction([
      this.prisma.kycSubmission.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              campaignerTier: true,
            },
          },
          reviewedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
        },
      }),
      this.prisma.kycSubmission.count({ where }),
    ]);

    return buildPaginatedResponse(submissions, total, page, limit);
  }

  // ── Admin: Get single submission ──────────────────────────────────────────

  async getSubmission(submissionId: string) {
    const submission = await this.prisma.kycSubmission.findUnique({
      where: { id: submissionId },
      include: {
        user: {
          select: { id: true, email: true, firstName: true, lastName: true, campaignerTier: true },
        },
        reviewedBy: { select: { id: true, email: true, firstName: true, lastName: true } },
      },
    });
    if (!submission) throw new NotFoundException('KYC submission not found');
    return submission;
  }

  // ── Admin: Approve KYC ────────────────────────────────────────────────────

  async approve(submissionId: string, adminId: string, clientInfo?: ClientInfo) {
    const submission = await this.prisma.kycSubmission.findUnique({
      where: { id: submissionId },
      include: { user: true },
    });
    if (!submission) throw new NotFoundException('KYC submission not found');
    if (submission.status !== KycStatus.PENDING) {
      throw new BadRequestException(`Cannot approve a submission with status ${submission.status}`);
    }
    if (submission.userId === adminId) {
      throw new ForbiddenException('You cannot approve your own KYC submission');
    }

    const tierOrder: Record<CampaignerTier, number> = {
      [CampaignerTier.UNVERIFIED]: 0,
      [CampaignerTier.BASIC]: 1,
      [CampaignerTier.VERIFIED]: 2,
    };
    const newTier =
      submission.targetTier === KycTierTarget.BASIC
        ? CampaignerTier.BASIC
        : CampaignerTier.VERIFIED;

    // Guard against downgrading a user who was already promoted to a higher tier
    if (tierOrder[submission.user.campaignerTier] >= tierOrder[newTier]) {
      throw new BadRequestException(
        `User already holds ${submission.user.campaignerTier} tier — approving this would not upgrade them`,
      );
    }

    await this.prisma.$transaction([
      this.prisma.kycSubmission.update({
        where: { id: submissionId },
        data: { status: KycStatus.APPROVED, reviewedById: adminId, reviewedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: submission.userId },
        data: { campaignerTier: newTier },
      }),
      this.prisma.auditLog.create({
        data: this.auditLogs.buildData({
          actorId: adminId,
          category: AuditCategory.KYC,
          action: AUDIT_ACTIONS.KYC_APPROVED,
          targetType: 'KycSubmission',
          targetId: submissionId,
          description: `Approved KYC for ${submission.user.email}, promoted to ${newTier}`,
          metadata: {
            targetTier: submission.targetTier,
            newTier,
            submissionUserId: submission.userId,
          },
          ...clientInfo,
        }),
      }),
    ]);

    await this.notifications.enqueueEmail({
      type: EmailJobType.KYC_APPROVED,
      to: submission.user.email,
      payload: {
        name: submission.user.firstName ?? submission.user.email,
        newTier,
        dashboardUrl: `${this.config.get('APP_URL')}/dashboard`,
      },
    });

    await this.notifications.createNotification({
      userId: submission.userId,
      type: NotificationType.KYC_APPROVED,
      title: 'KYC verification approved',
      body: `Your identity verification has been approved. You've been promoted to ${newTier} tier.`,
      metadata: { submissionId, newTier },
    });

    this.logger.log(`KYC approved: submission=${submissionId} newTier=${newTier}`);
    return { message: `KYC approved. User promoted to ${newTier}` };
  }

  // ── Admin: Decline KYC ───────────────────────────────────────────────────

  async decline(
    submissionId: string,
    adminId: string,
    dto: DeclineKycDto,
    clientInfo?: ClientInfo,
  ) {
    const submission = await this.prisma.kycSubmission.findUnique({
      where: { id: submissionId },
      include: { user: true },
    });
    if (!submission) throw new NotFoundException('KYC submission not found');
    if (submission.status !== KycStatus.PENDING) {
      throw new BadRequestException(`Cannot decline a submission with status ${submission.status}`);
    }
    if (submission.userId === adminId) {
      throw new ForbiddenException('You cannot decline your own KYC submission');
    }

    // Permanent rejection once the user has exhausted all resubmissions allowed by policy.
    // resubmissionCount on the current submission equals how many prior resubmissions were done,
    // so >= maxResubmissions means this is the (max+1)-th attempt overall.
    // Sourced from config (falling back to MAX_KYC_RESUBMISSIONS) so this policy can be
    // tuned without a deploy, matching how MAX_CAMPAIGN_RESUBMISSIONS works.
    const maxResubmissions = this.config.get<number>(
      'MAX_KYC_RESUBMISSIONS',
      MAX_KYC_RESUBMISSIONS,
    );
    const isPermanent = submission.resubmissionCount >= maxResubmissions;
    const newStatus = isPermanent ? KycStatus.PERMANENTLY_REJECTED : KycStatus.DECLINED;

    await this.prisma.kycSubmission.update({
      where: { id: submissionId },
      data: {
        status: newStatus,
        rejectionReason: dto.reason,
        reviewedById: adminId,
        reviewedAt: new Date(),
      },
    });

    await this.notifications.enqueueEmail({
      type: isPermanent ? EmailJobType.KYC_PERMANENTLY_REJECTED : EmailJobType.KYC_DECLINED,
      to: submission.user.email,
      payload: {
        name: submission.user.firstName ?? submission.user.email,
        targetTier: submission.targetTier,
        reason: dto.reason,
        canResubmit: !isPermanent,
        resubmissionsLeft: isPermanent ? 0 : maxResubmissions - submission.resubmissionCount,
        dashboardUrl: `${this.config.get('APP_URL')}/dashboard`,
      },
    });

    await this.notifications.createNotification({
      userId: submission.userId,
      type: NotificationType.KYC_DECLINED,
      title: isPermanent
        ? 'KYC verification permanently rejected'
        : 'KYC verification not approved',
      body: isPermanent
        ? `Your identity verification was permanently rejected. Reason: ${dto.reason}`
        : `Your identity verification was not approved. Reason: ${dto.reason}${!isPermanent ? ` You have ${maxResubmissions - submission.resubmissionCount} resubmission(s) remaining.` : ''}`,
      metadata: { submissionId, isPermanent, targetTier: submission.targetTier },
    });

    this.logger.log(`KYC ${newStatus}: submission=${submissionId}`);

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.KYC,
      action: AUDIT_ACTIONS.KYC_DECLINED,
      targetType: 'KycSubmission',
      targetId: submissionId,
      description: `Declined KYC for ${submission.user.email}: ${dto.reason}`,
      metadata: { targetTier: submission.targetTier, isPermanent, reason: dto.reason },
      ...clientInfo,
    });

    return { message: `KYC ${isPermanent ? 'permanently rejected' : 'declined'}` };
  }

  // ── Admin: Correct a submission's fields before deciding ──────────────────
  // Restricted to PENDING submissions only — once a submission has been
  // approved/declined it's a decided record and shouldn't be edited, to keep
  // the audit trail (what was actually reviewed) intact.

  async adminUpdate(
    submissionId: string,
    adminId: string,
    dto: UpdateKycSubmissionDto,
    clientInfo?: ClientInfo,
  ) {
    const submission = await this.prisma.kycSubmission.findUnique({
      where: { id: submissionId },
      include: { user: true },
    });
    if (!submission) throw new NotFoundException('KYC submission not found');
    if (submission.status !== KycStatus.PENDING) {
      throw new BadRequestException(`Cannot edit a submission with status ${submission.status}`);
    }

    const updated = await this.prisma.kycSubmission.update({
      where: { id: submissionId },
      data: {
        targetTier: dto.targetTier as KycTierTarget | undefined,
        documentUrls: dto.documentUrls,
        nin: dto.nin,
      },
    });

    await this.auditLogs.log({
      actorId: adminId,
      category: AuditCategory.KYC,
      action: AUDIT_ACTIONS.KYC_SUBMISSION_UPDATED,
      targetType: 'KycSubmission',
      targetId: submissionId,
      description: `Edited KYC submission for ${submission.user.email}`,
      metadata: { fields: Object.keys(dto) },
      ...clientInfo,
    });

    this.logger.log(`KYC submission updated: submission=${submissionId} by admin=${adminId}`);

    return updated;
  }

  // ── Campaigner: Withdraw your own pending submission ───────────────────────
  // Only PENDING is withdrawable — an already-decided (APPROVED/DECLINED/
  // PERMANENTLY_REJECTED) submission is a review outcome that must stay for
  // the audit trail, so it can't be withdrawn. A pending one was never
  // decided, so deleting it outright (rather than soft-deleting) is fine.

  async withdraw(submissionId: string, userId: string, clientInfo?: ClientInfo): Promise<void> {
    const submission = await this.prisma.kycSubmission.findFirst({
      where: { id: submissionId, userId },
    });
    if (!submission) throw new NotFoundException('KYC submission not found');
    if (submission.status !== KycStatus.PENDING) {
      throw new BadRequestException(
        `Cannot withdraw a submission with status ${submission.status}`,
      );
    }

    await this.prisma.kycSubmission.delete({ where: { id: submissionId } });

    await this.auditLogs.log({
      actorId: userId,
      category: AuditCategory.KYC,
      action: AUDIT_ACTIONS.KYC_SUBMISSION_WITHDRAWN,
      targetType: 'KycSubmission',
      targetId: submissionId,
      description: `Campaigner withdrew their pending KYC submission (${submission.targetTier})`,
      metadata: { targetTier: submission.targetTier },
      ...clientInfo,
    });

    this.logger.log(`KYC submission withdrawn: submission=${submissionId} user=${userId}`);
  }
}
