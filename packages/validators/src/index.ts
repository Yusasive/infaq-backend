import { z } from 'zod';

// ─── Auth Schemas ──────────────────────────────────────────────────────────────

export const RegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(128),
  firstName: z.string().min(1).max(100).optional(),
  lastName: z.string().min(1).max(100).optional(),
  isCampaigner: z.boolean().default(false),
});

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const MfaVerifySchema = z.object({
  tempToken: z.string().min(1),
  totpCode: z.string().length(6),
});

export const ForgotPasswordSchema = z.object({
  email: z.string().email(),
});

export const ResetPasswordSchema = z.object({
  token: z.string().min(1),
  newPassword: z.string().min(8).max(128),
});

// ─── Campaign Schemas ──────────────────────────────────────────────────────────

export const CreateCampaignSchema = z.object({
  title: z.string().min(10).max(200),
  tagline: z.string().min(10).max(300),
  story: z.string().min(100),
  shaykhNote: z.string().max(1000).optional(),
  causeType: z.enum([
    'HEALTH',
    'EDUCATION',
    'HUMANITARIAN',
    'ORPHAN',
    'MASJID',
    'EMERGENCY',
    'OTHER',
  ]),
  givingType: z.enum(['INFAQ', 'SADAQAH', 'ZAKAT_ELIGIBLE']),
  isZakatEligible: z.boolean().default(false),
  zakatJustification: z.string().min(50).optional(),
  goalAmountKobo: z.number().int().min(5000000), // Min ₦50,000 goal
  currency: z.string().default('NGN'),
  recipientType: z.enum(['CHARITY', 'ORGANISATION', 'INDIVIDUAL']),
  location: z.string().max(200).optional(),
  urgencyLevel: z.enum(['NORMAL', 'HIGH', 'EMERGENCY']).default('NORMAL'),
  endDate: z.string().datetime().optional(),
});

export const DonationInitiateSchema = z.object({
  campaignId: z.string().cuid(),
  amountKobo: z.number().int().min(10000).max(100000000),
  currency: z.string().default('NGN'),
  gateway: z.literal('PAYSTACK'),
  donorName: z.string().min(1).max(200).optional(),
  donorEmail: z.string().email().optional(),
  message: z.string().max(200).optional(),
  visibility: z.enum(['PUBLIC_ALL', 'PUBLIC_NAME_ONLY', 'ANONYMOUS']).default('PUBLIC_ALL'),
  isRecurring: z.boolean().default(false),
  frequency: z.enum(['WEEKLY', 'MONTHLY']).optional(),
  coverFee: z.boolean().default(false),
});

export type RegisterInput = z.infer<typeof RegisterSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type MfaVerifyInput = z.infer<typeof MfaVerifySchema>;
export type CreateCampaignInput = z.infer<typeof CreateCampaignSchema>;
export type DonationInitiateInput = z.infer<typeof DonationInitiateSchema>;
