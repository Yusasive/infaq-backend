import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { KycStatus, KycTierTarget, CampaignerTier } from '@prisma/client';
import { PrismaService } from '../../common/services/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { paginate, buildPaginatedResponse } from '../../common/utils/pagination.util';
import { EmailJobType, UserRole } from '@infaq/types';
import { MAX_KYC_RESUBMISSIONS } from '../../common/constants/kyc.constants';
import { SubmitKycDto, DeclineKycDto } from './dto/kyc.dto';

@Injectable()
export class KycService {
  private readonly logger = new Logger(KycService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigService,
  ) {}

  // ── Campaigner: Submit KYC ────────────────────────────────────────────────

  async submit(userId: string, dto: SubmitKycDto) {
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

    // Check resubmission count from most recent declined submission
    const lastDeclined = await this.prisma.kycSubmission.findFirst({
      where: {
        userId,
        targetTier,
        status: { in: [KycStatus.DECLINED, KycStatus.PERMANENTLY_REJECTED] },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (lastDeclined?.status === KycStatus.PERMANENTLY_REJECTED) {
      throw new ForbiddenException(
        'Your KYC application has been permanently rejected for this tier',
      );
    }

    const resubmissionCount = lastDeclined ? lastDeclined.resubmissionCount + 1 : 0;

    const submission = await this.prisma.kycSubmission.create({
      data: {
        userId,
        targetTier,
        documentUrls: dto.documentUrls,
        nin: dto.nin,
        bvn: dto.bvn,
        resubmissionCount,
      },
    });

    // Notify all admins
    const admins = await this.prisma.user.findMany({
      where: {
        role: { in: [UserRole.ADMIN as any, UserRole.SUPER_ADMIN as any] },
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
    const { skip, take } = paginate(page, limit);
    const where = { status: KycStatus.PENDING };

    const [submissions, total] = await this.prisma.$transaction([
      this.prisma.kycSubmission.findMany({
        where,
        orderBy: { createdAt: 'asc' },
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

  async approve(submissionId: string, adminId: string) {
    const submission = await this.prisma.kycSubmission.findUnique({
      where: { id: submissionId },
      include: { user: true },
    });
    if (!submission) throw new NotFoundException('KYC submission not found');
    if (submission.status !== KycStatus.PENDING) {
      throw new BadRequestException(`Cannot approve a submission with status ${submission.status}`);
    }

    const newTier =
      submission.targetTier === KycTierTarget.BASIC
        ? CampaignerTier.BASIC
        : CampaignerTier.VERIFIED;

    await this.prisma.$transaction([
      this.prisma.kycSubmission.update({
        where: { id: submissionId },
        data: { status: KycStatus.APPROVED, reviewedById: adminId, reviewedAt: new Date() },
      }),
      this.prisma.user.update({
        where: { id: submission.userId },
        data: { campaignerTier: newTier },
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

    this.logger.log(`KYC approved: submission=${submissionId} newTier=${newTier}`);
    return { message: `KYC approved. User promoted to ${newTier}` };
  }

  // ── Admin: Decline KYC ───────────────────────────────────────────────────

  async decline(submissionId: string, adminId: string, dto: DeclineKycDto) {
    const submission = await this.prisma.kycSubmission.findUnique({
      where: { id: submissionId },
      include: { user: true },
    });
    if (!submission) throw new NotFoundException('KYC submission not found');
    if (submission.status !== KycStatus.PENDING) {
      throw new BadRequestException(`Cannot decline a submission with status ${submission.status}`);
    }

    const isPermanent = submission.resubmissionCount >= MAX_KYC_RESUBMISSIONS - 1;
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
        resubmissionsLeft: isPermanent
          ? 0
          : MAX_KYC_RESUBMISSIONS - submission.resubmissionCount - 1,
        dashboardUrl: `${this.config.get('APP_URL')}/dashboard`,
      },
    });

    this.logger.log(`KYC ${newStatus}: submission=${submissionId}`);
    return { message: `KYC ${isPermanent ? 'permanently rejected' : 'declined'}` };
  }
}
