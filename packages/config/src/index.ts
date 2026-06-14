import { z } from 'zod';

const EnvSchema = z.object({
  // Database
  DATABASE_URL: z.string().url(),
  DATABASE_URL_TEST: z.string().url().optional(),

  // Redis
  REDIS_URL: z.string(),

  // JWT
  JWT_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_MFA_SECRET: z.string().min(32),
  JWT_ACCESS_EXPIRY: z.string().default('15m'),
  JWT_REFRESH_EXPIRY_DONOR: z.string().default('7d'),
  JWT_REFRESH_EXPIRY_ADMIN: z.string().default('8h'),

  // Encryption
  ENCRYPTION_KEY: z.string().length(64), // 32-byte hex = 64 chars

  // Paystack
  PAYSTACK_SECRET_KEY: z.string().startsWith('sk_'),
  PAYSTACK_PUBLIC_KEY: z.string().startsWith('pk_'),
  PAYSTACK_WEBHOOK_SECRET: z.string(),

  // Cloudinary
  CLOUDINARY_URL: z.string(),
  CLOUDINARY_PRIVATE_FOLDER: z.string().default('campaigns/documents/private'),

  // Email
  EMAIL_DRIVER: z.enum(['smtp', 'zoho', 'ses']).default('ses'),
  EMAIL_FROM: z.string().email().default('noreply@infaq.ng'),
  // Required when EMAIL_DRIVER=smtp or EMAIL_DRIVER=zoho
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.string().transform(Number).default('465'),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),

  // App
  APP_URL: z.string().url().default('https://infaq.ng'),
  API_URL: z.string().url().default('https://api.infaq.ng'),
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  PORT: z.string().transform(Number).default('3001'),

  // Business Rules
  ADMIN_WITHDRAWAL_THRESHOLD_KOBO: z.string().transform(Number).default('50000000'),
  MAX_CAMPAIGN_RESUBMISSIONS: z.string().transform(Number).default('3'),
  CAMPAIGN_REVIEW_SLA_HOURS: z.string().transform(Number).default('48'),
  MIN_DONATION_KOBO: z.string().transform(Number).default('50000'),
  MAX_DONATION_KOBO: z.string().transform(Number).default('100000000'),

  // Monitoring
  SENTRY_DSN: z.string().url().optional(),
});

export type Env = z.infer<typeof EnvSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const result = EnvSchema.safeParse(config);
  if (!result.success) {
    console.error('Invalid environment variables:', result.error.format());
    throw new Error('Invalid environment variables');
  }
  return result.data;
}
