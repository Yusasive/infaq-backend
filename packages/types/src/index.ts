// ─── Enums ────────────────────────────────────────────────────────────────────

export enum UserRole {
  DONOR = 'DONOR',
  ADMIN = 'ADMIN',
  SUPER_ADMIN = 'SUPER_ADMIN',
}

export enum CampaignStatus {
  DRAFT = 'DRAFT',
  PENDING_REVIEW = 'PENDING_REVIEW',
  UNDER_REVIEW = 'UNDER_REVIEW',
  LIVE = 'LIVE',
  PAUSED = 'PAUSED',
  COMPLETED = 'COMPLETED',
  REJECTED = 'REJECTED',
  ARCHIVED = 'ARCHIVED',
}

export enum CauseType {
  HEALTH = 'HEALTH',
  EDUCATION = 'EDUCATION',
  HUMANITARIAN = 'HUMANITARIAN',
  ORPHAN = 'ORPHAN',
  MASJID = 'MASJID',
  EMERGENCY = 'EMERGENCY',
  OTHER = 'OTHER',
}

export enum GivingType {
  INFAQ = 'INFAQ',
  SADAQAH = 'SADAQAH',
  ZAKAT_ELIGIBLE = 'ZAKAT_ELIGIBLE',
}

export enum RecipientType {
  CHARITY = 'CHARITY',
  ORGANISATION = 'ORGANISATION',
  INDIVIDUAL = 'INDIVIDUAL',
}

export enum UrgencyLevel {
  NORMAL = 'NORMAL',
  HIGH = 'HIGH',
  EMERGENCY = 'EMERGENCY',
}

export enum ReviewAction {
  STARTED = 'STARTED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  PAUSED = 'PAUSED',
  RESUMED = 'RESUMED',
  ARCHIVED = 'ARCHIVED',
}

export enum DonationStatus {
  PENDING = 'PENDING',
  SUCCESSFUL = 'SUCCESSFUL',
  FAILED = 'FAILED',
  REFUNDED = 'REFUNDED',
}

export enum DonorVisibility {
  PUBLIC_ALL = 'PUBLIC_ALL',
  PUBLIC_NAME_ONLY = 'PUBLIC_NAME_ONLY',
  ANONYMOUS = 'ANONYMOUS',
}

export enum PaymentGateway {
  PAYSTACK = 'PAYSTACK',
}

export enum RecurringFreq {
  WEEKLY = 'WEEKLY',
  MONTHLY = 'MONTHLY',
}

export enum RecurringStatus {
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  CANCELLED = 'CANCELLED',
}

export enum WithdrawalStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  DISBURSED = 'DISBURSED',
  FAILED = 'FAILED',
}

// ─── Email Job Types ───────────────────────────────────────────────────────────

export enum EmailJobType {
  DONATION_RECEIPT = 'DONATION_RECEIPT',
  CAMPAIGN_SUBMITTED = 'CAMPAIGN_SUBMITTED',
  CAMPAIGN_UNDER_REVIEW = 'CAMPAIGN_UNDER_REVIEW',
  CAMPAIGN_APPROVED = 'CAMPAIGN_APPROVED',
  CAMPAIGN_REJECTED = 'CAMPAIGN_REJECTED',
  CAMPAIGN_RESUBMITTED = 'CAMPAIGN_RESUBMITTED',
  CAMPAIGN_UPDATE = 'CAMPAIGN_UPDATE',
  RECURRING_CONFIRMED = 'RECURRING_CONFIRMED',
  RECURRING_CHARGE = 'RECURRING_CHARGE',
  EMAIL_VERIFICATION = 'EMAIL_VERIFICATION',
  PASSWORD_RESET = 'PASSWORD_RESET',
  WITHDRAWAL_REQUESTED = 'WITHDRAWAL_REQUESTED',
  WITHDRAWAL_REJECTED = 'WITHDRAWAL_REJECTED',
  SECURITY_ALERT = 'SECURITY_ALERT',
  KYC_SUBMITTED = 'KYC_SUBMITTED',
  KYC_APPROVED = 'KYC_APPROVED',
  KYC_DECLINED = 'KYC_DECLINED',
  KYC_PERMANENTLY_REJECTED = 'KYC_PERMANENTLY_REJECTED',
  ADMIN_INVITE = 'ADMIN_INVITE',
  CONTACT_RECEIVED = 'CONTACT_RECEIVED',
  CONTACT_REPLY = 'CONTACT_REPLY',
  ADMIN_MESSAGE = 'ADMIN_MESSAGE',
  BLOG_NEWSLETTER_CONFIRM = 'BLOG_NEWSLETTER_CONFIRM',
  BLOG_NEW_POST = 'BLOG_NEW_POST',
  BLOG_COMMENTS_AWAITING_MODERATION = 'BLOG_COMMENTS_AWAITING_MODERATION',
  CAMPAIGN_TARGET_REACHED = 'CAMPAIGN_TARGET_REACHED',
  CAMPAIGN_CLOSED = 'CAMPAIGN_CLOSED',
  TRANSFER_FAILED = 'TRANSFER_FAILED',
  CAMPAIGN_COMPLETED_DONOR = 'CAMPAIGN_COMPLETED_DONOR',
  CAMPAIGN_COMPLETED_CAMPAIGNER = 'CAMPAIGN_COMPLETED_CAMPAIGNER',
}

// ─── Shared Interfaces ─────────────────────────────────────────────────────────

export interface JwtPayload {
  sub: string;
  email: string;
  role: UserRole;
  isCampaigner: boolean;
  jti: string;
  iat?: number;
  exp?: number;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  meta?: PaginationMeta;
}

export interface ApiError {
  success: false;
  error: {
    code: string;
    message: string;
    statusCode: number;
  };
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface EmailJob {
  type: EmailJobType;
  to: string;
  payload: Record<string, unknown>;
  correlationId?: string;
}

export interface WebhookJob {
  gateway: 'paystack';
  event: string;
  data: Record<string, unknown>;
  receivedAt: string;
  correlationId?: string;
}
