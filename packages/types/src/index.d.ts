export declare enum UserRole {
  DONOR = 'DONOR',
  ADMIN = 'ADMIN',
  SUPER_ADMIN = 'SUPER_ADMIN',
}
export declare enum CampaignStatus {
  DRAFT = 'DRAFT',
  PENDING_REVIEW = 'PENDING_REVIEW',
  UNDER_REVIEW = 'UNDER_REVIEW',
  LIVE = 'LIVE',
  PAUSED = 'PAUSED',
  COMPLETED = 'COMPLETED',
  REJECTED = 'REJECTED',
  ARCHIVED = 'ARCHIVED',
}
export declare enum CauseType {
  HEALTH = 'HEALTH',
  EDUCATION = 'EDUCATION',
  HUMANITARIAN = 'HUMANITARIAN',
  ORPHAN = 'ORPHAN',
  MASJID = 'MASJID',
  EMERGENCY = 'EMERGENCY',
  OTHER = 'OTHER',
}
export declare enum GivingType {
  INFAQ = 'INFAQ',
  SADAQAH = 'SADAQAH',
  ZAKAT_ELIGIBLE = 'ZAKAT_ELIGIBLE',
}
export declare enum RecipientType {
  CHARITY = 'CHARITY',
  ORGANISATION = 'ORGANISATION',
  INDIVIDUAL = 'INDIVIDUAL',
}
export declare enum UrgencyLevel {
  NORMAL = 'NORMAL',
  HIGH = 'HIGH',
  EMERGENCY = 'EMERGENCY',
}
export declare enum ReviewAction {
  STARTED = 'STARTED',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  PAUSED = 'PAUSED',
  RESUMED = 'RESUMED',
  ARCHIVED = 'ARCHIVED',
}
export declare enum DonationStatus {
  PENDING = 'PENDING',
  SUCCESSFUL = 'SUCCESSFUL',
  FAILED = 'FAILED',
  REFUNDED = 'REFUNDED',
}
export declare enum DonorVisibility {
  PUBLIC_ALL = 'PUBLIC_ALL',
  PUBLIC_NAME_ONLY = 'PUBLIC_NAME_ONLY',
  ANONYMOUS = 'ANONYMOUS',
}
export declare enum PaymentGateway {
  PAYSTACK = 'PAYSTACK',
}
export declare enum RecurringFreq {
  WEEKLY = 'WEEKLY',
  MONTHLY = 'MONTHLY',
}
export declare enum RecurringStatus {
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  CANCELLED = 'CANCELLED',
}
export declare enum WithdrawalStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  DISBURSED = 'DISBURSED',
  FAILED = 'FAILED',
}
export declare enum EmailJobType {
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
}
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
}
export interface WebhookJob {
  gateway: 'paystack';
  event: string;
  data: Record<string, unknown>;
  receivedAt: string;
}
//# sourceMappingURL=index.d.ts.map
