# infaq.ng — Backend Technical Requirements Document

**Document Type:** Technical Requirements Document (TRD) — Backend  
**Product:** infaq.ng (Shariah-Compliant Donation Crowdfunding Platform)  
**Version:** 1.0 — March 2026  
**Status:** DRAFT — FOR ENGINEERING REVIEW  
**Derived From:** PRD v1.0 (March 2026)

---

## Table of Contents

1. [Overview](#1-overview)
2. [Technology Stack](#2-technology-stack)
3. [Repository & Project Structure](#3-repository--project-structure)
4. [Database Schema & Prisma Models](#4-database-schema--prisma-models)
5. [Module Architecture](#5-module-architecture)
6. [Authentication & Authorization](#6-authentication--authorization)
7. [Campaign Lifecycle & State Machine](#7-campaign-lifecycle--state-machine)
8. [API Endpoints](#8-api-endpoints)
9. [Payment Integration](#9-payment-integration)
10. [Background Jobs & Queues (BullMQ)](#10-background-jobs--queues-bullmq)
11. [Email Notification System](#11-email-notification-system)
12. [Caching Strategy (Redis)](#12-caching-strategy-redis)
13. [File Storage (Cloudinary)](#13-file-storage-cloudinary)
14. [Security Requirements](#14-security-requirements)
15. [Non-Functional Requirements](#15-non-functional-requirements)
16. [Environment Variables Reference](#16-environment-variables-reference)
17. [Testing Strategy](#17-testing-strategy)
18. [DevOps & CI/CD](#18-devops--cicd)
19. [Open Engineering Decisions](#19-open-engineering-decisions)

---

## 1. Overview

### 1.1 Scope

This document defines all backend technical requirements for the infaq.ng platform MVP (Phase 1). It covers the NestJS API application only. Frontend requirements are out of scope unless they directly define API contracts.

### 1.2 Backend Responsibilities

The NestJS API (`api.infaq.ng`) is the single source of truth for:

- All business logic (campaign lifecycle, donation flow, withdrawal management)
- Data persistence and integrity (PostgreSQL via Prisma)
- Authentication and authorisation (JWT + RBAC + MFA)
- Payment processing integration (Paystack primary; Stripe Phase 2)
- Asynchronous background processing (BullMQ + Redis)
- Email dispatch coordination (Resend via queue)
- File upload orchestration (Cloudinary signed URLs)
- Webhook verification and handling (Paystack, Stripe)

### 1.3 Critical Financial Data Rule

> **All monetary amounts are stored as integers in the smallest currency unit (kobo for NGN, cents for USD). NEVER store money as a float or Decimal in the application layer.**
>
> - 1,000 NGN = 100,000 kobo
> - Prisma field type: `BigInt` (or `Int` for smaller amounts)
> - Division by 100 and formatting is done exclusively in the display/frontend layer
> - This rule must be enforced in code reviews as a hard blocker

---

## 2. Technology Stack

| Layer                 | Technology                          | Version         | Notes                                             |
| --------------------- | ----------------------------------- | --------------- | ------------------------------------------------- |
| Framework             | NestJS                              | Latest stable   | Module-based, DI, Guards, Interceptors, Pipes     |
| Language              | TypeScript                          | 5.x             | Strict mode enabled                               |
| ORM                   | Prisma                              | Latest stable   | Type-safe queries, auto-migrations                |
| Database              | PostgreSQL                          | 16              | ACID-compliant; primary data store                |
| Cache / Queue Backend | Redis                               | 7               | Sessions, rate limiting, stats cache, BullMQ      |
| Redis Client          | ioredis                             | Latest          | Used by NestJS cache manager + BullMQ             |
| Job Queue             | BullMQ                              | Latest          | Email jobs, webhook processing, recurring charges |
| Payment (NGN)         | Paystack                            | API v1          | Cards, bank transfer, USSD, recurring plans       |
| Payment (USD)         | Stripe                              | API v3          | Phase 2 only; scaffolded in Phase 1               |
| Email                 | Resend                              | Latest          | Transactional email; React Email templates        |
| File Storage          | Cloudinary                          | v2 SDK          | Campaign images, identity documents               |
| Validation            | class-validator + class-transformer | Latest          | NestJS DTOs; shared Zod schemas in monorepo       |
| API Docs              | Swagger / OpenAPI                   | NestJS built-in | Auto-generated at `/api/docs`                     |
| Process Monitor       | Sentry                              | Latest          | Error tracking, performance tracing               |
| Deployment            | Railway                             | —               | Docker-based; managed Postgres + Redis optional   |

---

## 3. Repository & Project Structure

The backend lives in a Turborepo monorepo at `apps/api/`. Shared code is consumed from workspace packages.

```
infaq.ng/                        ← Turborepo root
├── apps/
│   ├── web/                     ← Next.js (out of scope here)
│   └── api/                     ← NestJS application
│       └── src/
│           ├── main.ts          ← Bootstrap, global pipes, Swagger setup
│           ├── app.module.ts    ← Root module
│           └── modules/
│               ├── auth/
│               │   ├── auth.module.ts
│               │   ├── auth.controller.ts
│               │   ├── auth.service.ts
│               │   ├── strategies/
│               │   │   ├── jwt.strategy.ts
│               │   │   └── refresh-token.strategy.ts
│               │   ├── guards/
│               │   │   ├── jwt-auth.guard.ts
│               │   │   ├── roles.guard.ts
│               │   │   └── admin-mfa.guard.ts
│               │   └── dto/
│               ├── campaigns/
│               │   ├── campaigns.module.ts
│               │   ├── campaigns.controller.ts
│               │   ├── campaigns.service.ts
│               │   └── dto/
│               ├── campaign-verification/
│               │   ├── campaign-verification.module.ts
│               │   ├── campaign-verification.controller.ts
│               │   ├── campaign-verification.service.ts
│               │   └── dto/
│               ├── donations/
│               │   ├── donations.module.ts
│               │   ├── donations.controller.ts
│               │   ├── donations.service.ts
│               │   └── dto/
│               ├── payments/
│               │   ├── payments.module.ts
│               │   ├── paystack.service.ts
│               │   ├── stripe.service.ts         ← Phase 2, scaffolded
│               │   └── webhooks.controller.ts
│               ├── withdrawals/
│               │   ├── withdrawals.module.ts
│               │   ├── withdrawals.controller.ts
│               │   ├── withdrawals.service.ts
│               │   └── dto/
│               ├── notifications/
│               │   ├── notifications.module.ts
│               │   └── notifications.service.ts
│               ├── admin/
│               │   ├── admin.module.ts
│               │   ├── admin.controller.ts
│               │   └── admin.service.ts
│               ├── queue/
│               │   ├── queue.module.ts
│               │   └── processors/
│               │       ├── email.processor.ts
│               │       ├── webhook.processor.ts
│               │       └── recurring-charge.processor.ts
│               └── common/
│                   ├── filters/          ← Global exception filter
│                   ├── interceptors/     ← Response transform, logging
│                   ├── decorators/       ← @CurrentUser, @Roles, etc.
│                   └── utils/            ← Money formatting, slug gen, etc.
├── packages/
│   ├── types/         ← @infaq/types — shared TypeScript interfaces
│   ├── validators/    ← @infaq/validators — shared Zod schemas
│   └── config/        ← @infaq/config — t3-env env schema
├── turbo.json
├── package.json
└── docker-compose.yml   ← Local Postgres + Redis
```

### 3.1 Global API Configuration

```ts
// main.ts bootstrapping requirements
app.setGlobalPrefix('api/v1');
app.useGlobalPipes(
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }),
);
app.useGlobalFilters(new HttpExceptionFilter());
app.useGlobalInterceptors(new ResponseTransformInterceptor());
// Swagger at /api/docs (non-production only)
// Helmet, CORS configured here
```

### 3.2 Response Envelope

All API responses must conform to this envelope:

```json
// Success
{ "success": true, "data": <T>, "meta"?: { "page": 1, "limit": 12, "total": 100 } }

// Error
{ "success": false, "error": { "code": "CAMPAIGN_NOT_FOUND", "message": "...", "statusCode": 404 } }
```

A global `ResponseTransformInterceptor` wraps all successful responses. A global `HttpExceptionFilter` formats all errors.

---

## 4. Database Schema & Prisma Models

### 4.1 General Rules

- All models include `createdAt DateTime @default(now())` and `updatedAt DateTime @updatedAt`
- Soft delete via `deletedAt DateTime?` where applicable (Users, Campaigns)
- All monetary amounts use `BigInt` (kobo / cents)
- Immutable audit log tables (CampaignReviewLog, WithdrawalAuditLog) must never be updated or deleted — enforced at the service layer and ideally at the DB level via row-level triggers

### 4.2 Enums

```prisma
enum UserRole        { DONOR | ADMIN | SUPER_ADMIN }
enum CampaignStatus  { DRAFT | PENDING_REVIEW | UNDER_REVIEW | LIVE | PAUSED | COMPLETED | REJECTED | ARCHIVED }
enum CauseType       { HEALTH | EDUCATION | HUMANITARIAN | ORPHAN | MASJID | EMERGENCY | OTHER }
enum GivingType      { INFAQ | SADAQAH | ZAKAT_ELIGIBLE }
enum RecipientType   { CHARITY | ORGANISATION | INDIVIDUAL }
enum UrgencyLevel    { NORMAL | HIGH | EMERGENCY }
enum ReviewAction    { STARTED | APPROVED | REJECTED | PAUSED | RESUMED | ARCHIVED }
enum DonationStatus  { PENDING | SUCCESSFUL | FAILED | REFUNDED }
enum DonorVisibility { PUBLIC_ALL | PUBLIC_NAME_ONLY | ANONYMOUS }
enum PaymentGateway  { PAYSTACK | STRIPE }
enum RecurringFreq   { WEEKLY | MONTHLY }
enum RecurringStatus { ACTIVE | PAUSED | CANCELLED }
enum WithdrawalStatus { PENDING | APPROVED | REJECTED | DISBURSED | FAILED }
enum Gender           { MALE | FEMALE | OTHER | PREFER_NOT_TO_SAY }
enum CampaignerTier   { UNVERIFIED | BASIC | VERIFIED }
enum KycStatus        { PENDING | APPROVED | DECLINED | PERMANENTLY_REJECTED }
enum KycTierTarget    { BASIC | VERIFIED }
```

### 4.3 User

```prisma
model User {
  id             String         @id @default(cuid())
  email          String         @unique
  passwordHash   String?        // null for OAuth users (Phase 2)
  role           UserRole       @default(DONOR)
  isCampaigner   Boolean        @default(false)
  firstName      String?
  lastName       String?
  phone          String?
  avatarUrl      String?
  bio            String?
  dateOfBirth    DateTime?
  gender         Gender?
  country        String?
  city           String?
  emailVerified  DateTime?
  lastLoginAt    DateTime?
  mfaEnabled     Boolean        @default(false)   // Required for ADMIN/SUPER_ADMIN
  mfaSecret      String?                           // AES-256 encrypted TOTP secret
  createdAt      DateTime       @default(now())
  updatedAt      DateTime       @updatedAt
  deletedAt      DateTime?                         // Soft delete
  campaignerTier CampaignerTier @default(UNVERIFIED)

  donations               Donation[]
  subscriptions           RecurringPlan[]
  campaignsOwned          Campaign[]              @relation("CampaignOwner")
  reviewLogs              CampaignReviewLog[]
  refreshTokens           RefreshToken[]
  notificationPreferences NotificationPreference[]
  kycSubmissions          KycSubmission[]
  kycReviews              KycSubmission[]         @relation("KycReviewer")
  inAppNotifications      Notification[]
}
```

### 4.4 Campaign

```prisma
model Campaign {
  id                   String          @id @default(cuid())
  slug                 String          @unique
  title                String
  tagline              String
  story                String          // Rich text stored as sanitised HTML
  shaykhNote           String?
  status               CampaignStatus  @default(DRAFT)
  causeType            CauseType
  givingType           GivingType
  isZakatEligible      Boolean         @default(false)
  zakatJustification   String?         // Required if isZakatEligible = true
  goalAmountKobo       BigInt
  currency             String          @default("NGN")
  recipientType        RecipientType
  location             String?
  urgencyLevel         UrgencyLevel    @default(NORMAL)
  endDate              DateTime?
  coverImages          String[]        // Cloudinary URLs (max 3)
  source               String          @default("USER") // "USER" | "ADMIN"

  // Submission tracking
  submittedById        String?
  submittedAt          DateTime?

  // Review tracking
  reviewStartedAt      DateTime?
  reviewedById         String?
  reviewedAt           DateTime?
  rejectionReason      String?         // Shown to campaigner on rejection
  resubmissionCount    Int             @default(0)
  maxResubmissions     Int             @default(3) // Env-configurable

  // Verification (set on approval)
  verifiedAt           DateTime?
  verifiedById         String?

  createdById          String
  createdAt            DateTime        @default(now())
  updatedAt            DateTime        @updatedAt
  deletedAt            DateTime?

  donations            Donation[]
  milestones           CampaignMilestone[]
  updates              CampaignUpdate[]
  bankDetails          CampaignBankDetail?
  documents            CampaignDocument[]
  withdrawals          Withdrawal[]
  reviewLogs           CampaignReviewLog[]
}
```

### 4.5 CampaignReviewLog

```prisma
model CampaignReviewLog {
  id               String          @id @default(cuid())
  campaignId       String
  actorId          String
  action           ReviewAction
  fromStatus       CampaignStatus
  toStatus         CampaignStatus
  note             String?         // Internal admin note — never shown to campaigner
  rejectionReason  String?         // Shown to campaigner when action = REJECTED
  createdAt        DateTime        @default(now())

  campaign  Campaign @relation(...)
  actor     User     @relation(...)
}
// IMMUTABLE: No UPDATE or DELETE operations permitted on this table
```

### 4.6 Donation

```prisma
model Donation {
  id                String           @id @default(cuid())
  campaignId        String
  donorId           String?          // null = anonymous/guest
  amountKobo        BigInt
  currency          String           @default("NGN")
  feeCoveredKobo    BigInt           @default(0)
  netAmountKobo     BigInt
  paymentGateway    PaymentGateway
  gatewayReference  String           @unique
  gatewayChargeId   String?
  status            DonationStatus   @default(PENDING)
  donorName         String?
  donorEmail        String?
  message           String?          // max 200 chars
  visibility        DonorVisibility  @default(PUBLIC_ALL)
  isRecurring       Boolean          @default(false)
  recurringPlanId   String?
  receiptSentAt     DateTime?
  ipAddress         String?          // Restricted to SUPER_ADMIN only
  createdAt         DateTime         @default(now())
  updatedAt         DateTime         @updatedAt
}
```

### 4.7 RecurringPlan

```prisma
model RecurringPlan {
  id              String          @id @default(cuid())
  donorId         String
  campaignId      String
  amountKobo      BigInt
  currency        String          @default("NGN")
  frequency       RecurringFreq
  gatewayPlanId   String          // Paystack Plan ID or Stripe Subscription ID
  status          RecurringStatus @default(ACTIVE)
  nextChargeDate  DateTime
  createdAt       DateTime        @default(now())
}
```

### 4.8 Withdrawal

```prisma
model Withdrawal {
  id               String            @id @default(cuid())
  campaignId       String
  requestedById    String
  approvedById     String?
  amountKobo       BigInt
  currency         String            @default("NGN")
  status           WithdrawalStatus  @default(PENDING)
  milestoneId      String?
  rejectionReason  String?
  disbursedAt      DateTime?
  transferRef      String?           // Paystack Transfer reference
  notes            String?
  createdAt        DateTime          @default(now())
  updatedAt        DateTime          @updatedAt

  auditLogs        WithdrawalAuditLog[]
}

model WithdrawalAuditLog {
  id              String           @id @default(cuid())
  withdrawalId    String
  actorId         String
  action          String
  previousStatus  WithdrawalStatus
  newStatus       WithdrawalStatus
  notes           String?
  createdAt       DateTime         @default(now())
}
// IMMUTABLE: No UPDATE or DELETE operations permitted
```

### 4.9 Supporting Models

```prisma
model CampaignBankDetail {
  id             String   @id @default(cuid())
  campaignId     String   @unique
  accountNumber  String   // Encrypted at rest (AES-256)
  bankCode       String
  bankName       String
  accountName    String   // Resolved via Paystack account lookup
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
}

model CampaignDocument {
  id          String   @id @default(cuid())
  campaignId  String
  url         String   // Private Cloudinary URL
  fileType    String   // "pdf" | "jpg" | "png"
  label       String?  // e.g. "Hospital Letter", "Charity Certificate"
  createdAt   DateTime @default(now())
}
// Documents are NEVER served publicly. Admin access via signed URLs only.

model CampaignUpdate {
  id          String   @id @default(cuid())
  campaignId  String
  title       String
  body        String
  imageUrl    String?
  postedById  String
  createdAt   DateTime @default(now())
}

model CampaignMilestone {
  id          String    @id @default(cuid())
  campaignId  String
  label       String
  targetKobo  BigInt
  reachedAt   DateTime?
}

model RefreshToken {
  id          String   @id @default(cuid())
  userId      String
  tokenHash   String   @unique  // SHA-256 hash of the opaque token
  expiresAt   DateTime
  createdAt   DateTime @default(now())

  user        User     @relation(...)
}
```

---

## 5. Module Architecture

Each NestJS module owns its domain entirely. Cross-module calls go through injected services — never direct DB access from another module.

| Module                       | Responsibility                                                  | Key Dependencies                                  |
| ---------------------------- | --------------------------------------------------------------- | ------------------------------------------------- |
| `AuthModule`                 | Registration, login, JWT issuance, MFA, token refresh/blacklist | PrismaService, RedisService, NotificationsService |
| `CampaignsModule`            | Campaign CRUD, slug generation, state read, draft management    | PrismaService, CloudinaryService                  |
| `CampaignVerificationModule` | State transitions, review log, checklist enforcement            | PrismaService, QueueService, NotificationsService |
| `DonationsModule`            | Donation creation, verification, receipt, history               | PrismaService, PaymentsModule, QueueService       |
| `PaymentsModule`             | Paystack + Stripe API clients, webhook handlers, fee calc       | DonationsService, RedisService                    |
| `WithdrawalsModule`          | Withdrawal requests, approval, disbursement, audit log          | PrismaService, PaystackService, QueueService      |
| `NotificationsModule`        | Email job enqueueing (never sends directly)                     | QueueModule                                       |
| `AdminModule`                | Admin dashboard stats, donor export CSV, admin campaign actions | PrismaService, CampaignsService                   |
| `QueueModule`                | BullMQ queue definitions and worker processors                  | RedisService                                      |

---

## 6. Authentication & Authorization

### 6.1 Token Architecture

| Token                            | Type        | Expiry     | Storage                                  |
| -------------------------------- | ----------- | ---------- | ---------------------------------------- |
| Access Token                     | JWT (HS256) | 15 minutes | In-memory on client (Zustand)            |
| Refresh Token (DONOR/CAMPAIGNER) | Opaque UUID | 7 days     | httpOnly, Secure, SameSite=Strict cookie |
| Refresh Token (ADMIN)            | Opaque UUID | 8 hours    | httpOnly, Secure, SameSite=Strict cookie |

**JWT Payload:**

```json
{
  "sub": "<userId>",
  "email": "...",
  "role": "DONOR|ADMIN|SUPER_ADMIN",
  "isCampaigner": true,
  "jti": "<unique token id>",
  "iat": 0,
  "exp": 0
}
```

### 6.2 JWT Blacklist

On logout (or forced session invalidation), the access token's `jti` is written to Redis with TTL = remaining token lifetime. Every protected endpoint validates the JTI against Redis before processing the request.

```
Redis Key: blacklist:<jti>
Value:     "1"
TTL:       Remaining token lifetime in seconds
```

### 6.3 Refresh Token Rotation

- Refresh tokens are stored hashed (`SHA-256`) in the `RefreshToken` table
- On use, the old token is deleted and a new token is issued (rotation)
- Detection of a reused (already-deleted) refresh token triggers all tokens for that user to be invalidated

### 6.4 Admin MFA (TOTP)

- Required for all `ADMIN` and `SUPER_ADMIN` roles
- Library: `otpauth`
- Login flow: `POST /auth/login` → password verified → temporary `tempToken` (JWT, 5-minute expiry) returned → client sends `POST /auth/mfa/verify` with `{ tempToken, totpCode }` → full access and refresh tokens issued
- TOTP secret encrypted at rest with AES-256 using `ENCRYPTION_KEY` env var
- QR code shown once during admin account setup
- Admin lockout recovery must be documented before Sprint 3b (SUPER_ADMIN can reset via service layer)

### 6.5 Guards & Decorators

| Guard / Decorator   | Purpose                                                             |
| ------------------- | ------------------------------------------------------------------- |
| `JwtAuthGuard`      | Verifies access token, checks Redis blacklist                       |
| `RolesGuard`        | `@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)` decorator-based RBAC |
| `AdminMfaGuard`     | Confirms admin has completed MFA before accessing admin routes      |
| `IsCampaignerGuard` | Checks `user.isCampaigner === true` on campaigner routes            |
| `@CurrentUser()`    | Custom decorator to extract typed user from request                 |
| `@Roles(...)`       | Custom metadata decorator consumed by RolesGuard                    |

### 6.6 Auth Endpoints

| Endpoint                       | Method | Auth            | Description                                                 |
| ------------------------------ | ------ | --------------- | ----------------------------------------------------------- |
| `/api/v1/auth/register`        | POST   | None            | Register donor/campaigner. Sends email verification.        |
| `/api/v1/auth/login`           | POST   | None            | Authenticate. Returns tokens. Admin triggers MFA challenge. |
| `/api/v1/auth/refresh`         | POST   | httpOnly cookie | Rotate refresh token. Return new access token.              |
| `/api/v1/auth/logout`          | POST   | Bearer          | Blacklist JTI in Redis. Clear refresh token cookie.         |
| `/api/v1/auth/mfa/verify`      | POST   | tempToken       | Verify TOTP. Issue full tokens.                             |
| `/api/v1/auth/forgot-password` | POST   | None            | Send time-limited password reset link (1h).                 |
| `/api/v1/auth/reset-password`  | POST   | None            | Consume reset token, update passwordHash.                   |
| `/api/v1/auth/verify-email`    | GET    | None            | Consume email verification token (24h).                     |

---

## 7. Campaign Lifecycle & State Machine

### 7.1 States

| Status           | Public?     | Description                                      |
| ---------------- | ----------- | ------------------------------------------------ |
| `DRAFT`          | No          | Campaigner is building the submission            |
| `PENDING_REVIEW` | No          | Submitted; awaiting admin assignment             |
| `UNDER_REVIEW`   | No          | Assigned admin has opened the review             |
| `LIVE`           | Yes         | Approved; accepting donations                    |
| `PAUSED`         | Yes (badge) | Temporarily paused; no donations                 |
| `COMPLETED`      | Yes (badge) | Goal reached or end date passed                  |
| `REJECTED`       | No          | Admin rejected; campaigner can edit and resubmit |
| `ARCHIVED`       | No          | Manually archived; no longer shown               |

### 7.2 Permitted Transitions

| From             | To               | Actor              | Trigger / Rule                                  |
| ---------------- | ---------------- | ------------------ | ----------------------------------------------- |
| `DRAFT`          | `PENDING_REVIEW` | Campaigner         | All required fields validated; idempotent       |
| `PENDING_REVIEW` | `UNDER_REVIEW`   | Admin              | Admin opens review page                         |
| `UNDER_REVIEW`   | `LIVE`           | Admin              | Approval: all checklist items confirmed         |
| `UNDER_REVIEW`   | `REJECTED`       | Admin              | Rejection reason required (min 30 chars)        |
| `REJECTED`       | `DRAFT`          | Campaigner         | "Edit & Resubmit" action                        |
| `DRAFT`          | `PENDING_REVIEW` | Campaigner         | Resubmission; increments `resubmissionCount`    |
| `LIVE`           | `PAUSED`         | Admin / Campaigner | Manual pause                                    |
| `PAUSED`         | `LIVE`           | Admin / Campaigner | Resume                                          |
| `LIVE`           | `COMPLETED`      | System             | End date passed OR goal reached (scheduled job) |
| `ANY`            | `ARCHIVED`       | Admin              | Manual archive                                  |

### 7.3 State Machine Service Contract

The `CampaignVerificationService` must expose a single `transitionStatus()` method that:

1. Validates the requested transition is permitted (throws `BadRequestException` if not)
2. Updates `campaign.status` and all associated timestamp/actor fields atomically via Prisma transaction
3. Creates an immutable `CampaignReviewLog` entry in the same transaction
4. Enqueues the appropriate notification job via `NotificationsService`

```ts
// Signature
transitionStatus(
  campaignId: string,
  actorId: string,
  targetStatus: CampaignStatus,
  options?: { rejectionReason?: string; note?: string }
): Promise<Campaign>
```

### 7.4 Resubmission Rules

- Maximum resubmissions: 3 (configurable via `MAX_CAMPAIGN_RESUBMISSIONS` env var)
- On 3rd rejection, the service automatically transitions to `ARCHIVED` instead of `REJECTED`
- Each resubmission increments `resubmissionCount`
- The prior rejection reason is made available to the reviewing admin via the review log

### 7.5 Concurrency Protection

When an admin starts reviewing a campaign (`PENDING_REVIEW → UNDER_REVIEW`), the system must prevent two admins from simultaneously reviewing the same campaign. Implementation:

- The `reviewedById` is set on `UNDER_REVIEW` transition
- If `campaign.status === UNDER_REVIEW && campaign.reviewedById !== currentAdminId`, the API returns `409 Conflict` with message: `"This campaign is already being reviewed by another admin"`

### 7.6 System-Driven Completion

A scheduled BullMQ job runs daily to:

- Query campaigns where `status = LIVE AND endDate < NOW()`
- Transition each to `COMPLETED` via `transitionStatus()`
- Optionally: transition campaigns where `totalRaised >= goalAmountKobo` (configurable)

---

## 8. API Endpoints

All endpoints are prefixed `/api/v1`. Auth column indicates required guard.

### 8.1 Public Campaign Endpoints

| Endpoint                   | Method | Auth | Description                                                                                                                                                                                       |
| -------------------------- | ------ | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/campaigns`               | GET    | None | List `LIVE` campaigns. Query: `causeType`, `givingType`, `sort` (`mostFunded`\|`recent`\|`urgency`), `page`, `limit` (default 12). Returns paginated envelope. Results cached in Redis (30s TTL). |
| `/campaigns/:slug`         | GET    | None | Single campaign by slug. Includes: campaign data, stats (`totalRaisedKobo`, `donorCount`, `daysLeft`), recent donations, updates, milestones. Stats cached (30s TTL).                             |
| `/campaigns/:id/donations` | GET    | None | Paginated public donation feed. Respects `DonorVisibility`. Excludes `donorEmail` and `ipAddress`.                                                                                                |
| `/campaigns/:id/updates`   | GET    | None | Campaign updates ordered by most recent.                                                                                                                                                          |
| `/stats`                   | GET    | None | Platform-wide stats: total raised, active campaigns, donor count. Cached (300s TTL).                                                                                                              |
| `/causes/stats`            | GET    | None | Active campaign count per `CauseType`. Cached (600s TTL).                                                                                                                                         |

### 8.2 Campaigner Endpoints

> Guard: `JwtAuthGuard` + `IsCampaignerGuard`

| Endpoint                | Method | Auth               | Description                                                                                                           |
| ----------------------- | ------ | ------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `/campaigns`            | POST   | Campaigner         | Create new campaign as `DRAFT`. Auto-generates slug from title. Sets `isCampaigner = true` on user if first campaign. |
| `/campaigns/:id`        | PATCH  | Campaigner (owner) | Partial update. Permitted only in `DRAFT` or `REJECTED` status.                                                       |
| `/campaigns/:id/submit` | POST   | Campaigner (owner) | Submit for review. Validates all required fields. Transitions `DRAFT → PENDING_REVIEW`. Idempotent.                   |
| `/me/campaigns`         | GET    | Campaigner         | All campaigns owned by authenticated user. All statuses. Paginated.                                                   |
| `/me/campaigns/:id`     | GET    | Campaigner (owner) | Single campaign detail including rejection reason from review log.                                                    |
| `/campaigns/:id`        | DELETE | Campaigner (owner) | Soft-delete. Only in `DRAFT` or `REJECTED` state.                                                                     |

**Campaign Submission Validation (required fields before `PENDING_REVIEW`):**

- `title`, `tagline`, `story` (min 100 chars), `causeType`, `givingType`, `goalAmountKobo`, `recipientType`
- `coverImages` (min 1)
- `bankDetails` (accountNumber, bankCode, accountName)
- `documents` (min 1)
- `zakatJustification` (min 50 chars) if `isZakatEligible = true`

### 8.3 Donation Endpoints

| Endpoint                       | Method | Auth                   | Description                                                                                                                                                                                                  |
| ------------------------------ | ------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------------ |
| `/donations/initiate`          | POST   | None                   | Create `PENDING` donation. Return Paystack `accessCode` or Stripe `clientSecret`. Body: `{ campaignId, amountKobo, currency, gateway, donorName, donorEmail, message, visibility, isRecurring, frequency }`. |
| `/donations/verify/:reference` | POST   | None                   | Verify payment server-side with gateway. Update status to `SUCCESSFUL`. Enqueue receipt email. Invalidate campaign stats cache.                                                                              |
| `/webhooks/paystack`           | POST   | HMAC sig               | Validate `X-Paystack-Signature`. Handle: `charge.success`, `subscription.charge`, `transfer.success`, `transfer.failed`. Return `200` immediately; process async via BullMQ.                                 |
| `/webhooks/stripe`             | POST   | Stripe sig             | Validate `Stripe-Signature`. Handle: `payment_intent.succeeded`, `invoice.paid`, `customer.subscription.deleted`. Return `200` immediately; process async.                                                   |
| `/donations/receipt/:id`       | GET    | Bearer or signed token | Return PDF receipt. Auth: donor JWT **or** time-limited signed token from email.                                                                                                                             |
| `/me/donations`                | GET    | Bearer (Donor)         | Authenticated donor's donation history. Paginated. Filterable by date range.                                                                                                                                 |
| `/me/recurring/:planId`        | PATCH  | Bearer (Donor)         | Pause, resume, or cancel recurring plan. Syncs with Paystack/Stripe. Body: `{ action: "pause"                                                                                                                | "resume" | "cancel" }`. |

**Donation Limits:**

- Minimum: 50,000 kobo (₦500) — configurable
- Maximum: 100,000,000 kobo (₦1,000,000) — configurable
- Rate limit: 10 initiate requests/min per IP

### 8.4 Admin Endpoints

> Guard: `JwtAuthGuard` + `AdminMfaGuard` + `RolesGuard([ADMIN, SUPER_ADMIN])`

#### Campaign Verification

| Endpoint                              | Method | Auth  | Description                                                                                                                                 |
| ------------------------------------- | ------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin/campaigns/review-queue`       | GET    | Admin | List `PENDING_REVIEW` and `UNDER_REVIEW` campaigns, oldest first. Includes campaigner info. Paginated.                                      |
| `/admin/campaigns/:id/review/start`   | POST   | Admin | Transition to `UNDER_REVIEW`. Assign current admin. Creates review log entry. Returns `409` if already assigned to another admin.           |
| `/admin/campaigns/:id/review/approve` | POST   | Admin | Transition to `LIVE`. Set `verifiedAt`, `verifiedById`. Enqueue approval email. Body: `{ note? }`. All 5 checklist items must be submitted. |
| `/admin/campaigns/:id/review/reject`  | POST   | Admin | Transition to `REJECTED`. Set `rejectionReason`. Enqueue rejection email. Body: `{ rejectionReason: string (min 30 chars), note? }`.        |
| `/admin/campaigns/:id/review-log`     | GET    | Admin | Full immutable review history for a campaign.                                                                                               |

#### Admin Campaign Management

| Endpoint                             | Method | Auth  | Description                                                                                 |
| ------------------------------------ | ------ | ----- | ------------------------------------------------------------------------------------------- |
| `/admin/campaigns`                   | POST   | Admin | Admin-direct campaign creation (bypasses queue). Saves as `DRAFT`. Sets `source = "ADMIN"`. |
| `/admin/campaigns/:id/publish`       | POST   | Admin | Publish admin-created campaign directly to `LIVE`. Only for `source = "ADMIN"` campaigns.   |
| `/admin/campaigns/:id`               | PATCH  | Admin | Update any campaign field (any status except `ARCHIVED`).                                   |
| `/admin/campaigns/:id/pause`         | POST   | Admin | Transition `LIVE → PAUSED`.                                                                 |
| `/admin/campaigns/:id/resume`        | POST   | Admin | Transition `PAUSED → LIVE`.                                                                 |
| `/admin/campaigns/:id/archive`       | POST   | Admin | Transition any status to `ARCHIVED`.                                                        |
| `/admin/campaigns/:id/updates`       | POST   | Admin | Post campaign update. Enqueues email to opted-in donors.                                    |
| `/admin/campaigns/:id/donors/export` | GET    | Admin | Export donor report as CSV.                                                                 |

#### Withdrawals

| Endpoint                         | Method | Auth                                | Description                                                                                                                            |
| -------------------------------- | ------ | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin/withdrawals`             | POST   | Admin                               | Create withdrawal request for a campaign. Body: `{ campaignId, amountKobo, milestoneId?, notes? }`.                                    |
| `/admin/withdrawals`             | GET    | Admin                               | List all withdrawal requests. Filterable by status.                                                                                    |
| `/admin/withdrawals/:id/approve` | PATCH  | SUPER_ADMIN (if amount > threshold) | Approve withdrawal. Initiates Paystack Transfer. Creates audit log. Amounts > `ADMIN_WITHDRAWAL_THRESHOLD_KOBO` require `SUPER_ADMIN`. |
| `/admin/withdrawals/:id/reject`  | PATCH  | Admin                               | Reject withdrawal. Rejection reason required (min 20 chars). Creates audit log.                                                        |

#### Admin Dashboard

| Endpoint                  | Method | Auth  | Description                                                                                                                            |
| ------------------------- | ------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `/admin/dashboard/stats`  | GET    | Admin | `pendingReviewCount`, `liveCampaignCount`, `totalRaisedKobo`, `pendingWithdrawalsCount`, `pendingWithdrawalsAmountKobo`. Cached (60s). |
| `/admin/donations/recent` | GET    | Admin | Last 20 donations across all campaigns.                                                                                                |

---

## 9. Payment Integration

### 9.1 Paystack (Phase 1 — NGN)

**Service:** `PaystackService`

**Methods required:**

```ts
initializeTransaction(params: { email: string; amount: number; reference: string; metadata: object }): Promise<{ accessCode: string; authorizationUrl: string }>

verifyTransaction(reference: string): Promise<PaystackVerifyResponse>

createPlan(params: { name: string; amount: number; interval: "weekly"|"monthly" }): Promise<{ planCode: string }>

createSubscription(params: { customerEmail: string; planCode: string; startDate: string }): Promise<{ subscriptionCode: string }>

pauseSubscription(subscriptionCode: string): Promise<void>

cancelSubscription(subscriptionCode: string): Promise<void>

initiateTransfer(params: { amount: number; reference: string; recipient: string; reason: string }): Promise<{ transferCode: string }>

resolveAccountNumber(accountNumber: string, bankCode: string): Promise<{ accountName: string }>

listBanks(): Promise<Array<{ name: string; code: string }>>
```

**NGN Donation Flow:**

```
1. Frontend → POST /donations/initiate
2. API creates PENDING Donation record with reference: "INF-{cuid()}"
3. API calls Paystack initializeTransaction
4. Returns { reference, accessCode } to frontend
5. Frontend loads Paystack Inline popup with accessCode
6. On popup success → Frontend calls POST /donations/verify/:reference
7. API calls Paystack verifyTransaction (server-side — always verify independently)
8. If status = "success": update Donation → SUCCESSFUL, enqueue receipt email, invalidate Redis cache
9. Paystack also sends charge.success webhook (handled as idempotent backup)
```

**Webhook Events to Handle:**

| Event                 | Handler Action                                                              |
| --------------------- | --------------------------------------------------------------------------- |
| `charge.success`      | Idempotent: if donation still `PENDING`, mark `SUCCESSFUL`                  |
| `subscription.create` | Update `RecurringPlan.gatewayPlanId`                                        |
| `subscription.charge` | Create new `Donation` record as `SUCCESSFUL`                                |
| `transfer.success`    | Update `Withdrawal.status = DISBURSED`, set `disbursedAt` and `transferRef` |
| `transfer.failed`     | Update `Withdrawal.status = FAILED`, alert SUPER_ADMIN                      |

**Webhook Security:** Validate `HMAC-SHA512` of request body using `PAYSTACK_WEBHOOK_SECRET` against `X-Paystack-Signature` header **before any DB write**.

### 9.2 Fee Calculation

Fee calculation is **server-side only**. The client displays computed values from the `/donations/initiate` response.

```
Paystack fee: 1.5% + ₦100 (capped at ₦2,000 for domestic)
If donor opts to cover fee:
  netAmountKobo = amountKobo
  feeCoveredKobo = calculatedFee
  totalChargedKobo = amountKobo + feeCoveredKobo

If donor does not cover fee:
  totalChargedKobo = amountKobo
  feeCoveredKobo = 0
  netAmountKobo = amountKobo - calculatedFee
```

### 9.3 Stripe (Phase 2 — USD/GBP)

`StripeService` must be scaffolded in Phase 1 with the module wired up but inactive. All Stripe-specific routes guarded with a `STRIPE_ENABLED` feature flag (env var). No Phase 2 Stripe logic should block Phase 1 launch.

---

## 10. Background Jobs & Queues (BullMQ)

### 10.1 Queue Definitions

| Queue Name                  | Purpose                                            |
| --------------------------- | -------------------------------------------------- |
| `email-queue`               | All transactional email sending via Resend         |
| `webhook-queue`             | Async processing of Paystack/Stripe webhook events |
| `recurring-charge-queue`    | Scheduled recurring donation charges               |
| `campaign-completion-queue` | Daily check for campaigns to mark COMPLETED        |

### 10.2 Queue Configuration

```ts
// All queues backed by Redis
// Default job options:
{
  attempts: 3,
  backoff: { type: "exponential", delay: 5000 },
  removeOnComplete: { count: 100 },
  removeOnFail: { count: 500 }
}
```

### 10.3 Job Schemas

**Email Job:**

```ts
interface EmailJob {
  type: EmailJobType; // enum of all email types
  to: string;
  payload: Record<string, unknown>; // typed per email template
}
```

**Webhook Job:**

```ts
interface WebhookJob {
  gateway: 'paystack' | 'stripe';
  event: string;
  data: Record<string, unknown>;
  receivedAt: string;
}
```

### 10.4 Idempotency

All webhook processors must be idempotent. Before processing, check if the `gatewayReference` already has `status = SUCCESSFUL` in the database. If so, skip and return success (do not process twice).

---

## 11. Email Notification System

Emails are **never sent synchronously**. All email dispatch goes through the `NotificationsService`, which enqueues jobs to `email-queue`. The `EmailProcessor` then uses the Resend SDK to send.

### 11.1 Email Templates

All templates live in `packages/emails/` and receive typed props from `@infaq/types`. Templates are built with React Email.

### 11.2 Email Triggers & Priority

| Trigger                       | Recipient        | Queue Priority | SLA                           |
| ----------------------------- | ---------------- | -------------- | ----------------------------- |
| Donation receipt              | Donor            | HIGH           | < 30s from payment            |
| Campaign submitted            | All Admins       | HIGH           | < 60s from submission         |
| Campaign under review         | Campaigner       | NORMAL         | < 5 min                       |
| Campaign approved             | Campaigner       | HIGH           | Immediate                     |
| Campaign rejected             | Campaigner       | HIGH           | Immediate                     |
| Resubmission received         | All Admins       | HIGH           | < 60s                         |
| Campaign update               | Opted-in Donors  | NORMAL         | < 5 min (batched)             |
| Recurring donation confirmed  | Donor            | HIGH           | Immediate                     |
| Recurring charge notification | Donor            | NORMAL         | < 5 min                       |
| Email verification            | New User         | HIGH           | Immediate (blocks activation) |
| Password reset                | User             | HIGH           | Immediate                     |
| Withdrawal requested          | Super Admin      | HIGH           | Immediate                     |
| Withdrawal rejected           | Requesting Admin | NORMAL         | < 5 min                       |

### 11.3 Unsubscribe

All emails must include an unsubscribe link. The `NotificationsService` must check `donorNotificationPreferences` before enqueueing update notification emails. Donation receipts are never suppressible.

---

## 12. Caching Strategy (Redis)

| Cache Key                      | TTL                 | Invalidation Trigger                    |
| ------------------------------ | ------------------- | --------------------------------------- |
| `campaign:stats:{campaignId}`  | 30s                 | Successful donation verification        |
| `campaign:list:{filters_hash}` | 30s                 | Any campaign status change to/from LIVE |
| `platform:stats`               | 300s                | Any successful donation                 |
| `causes:stats`                 | 600s                | Any campaign status change to/from LIVE |
| `blacklist:{jti}`              | Remaining token TTL | On logout or forced invalidation        |
| `admin:dashboard:stats`        | 60s                 | Any donation, campaign status change    |
| `rate-limit:{ip}:{endpoint}`   | Per endpoint        | Auto-expiry                             |

**Redis is a soft dependency for reads.** If Redis is unavailable, campaign stat reads fall back to a direct PostgreSQL query. Payment flows must never fail due to Redis unavailability.

---

## 13. File Storage (Cloudinary)

### 13.1 Upload Flow

All uploads go through **server-generated signed upload URLs**. The client never holds Cloudinary API credentials.

```
1. Client requests signed upload URL → POST /api/v1/uploads/signed-url
2. API generates signed URL with Cloudinary SDK (expiry: 60s)
3. Client uploads directly to Cloudinary using the signed URL
4. Client sends resulting Cloudinary URL back in the campaign PATCH request
```

### 13.2 Storage Buckets

| Asset Type                    | Cloudinary Folder              | Access                                    |
| ----------------------------- | ------------------------------ | ----------------------------------------- |
| Campaign cover images         | `campaigns/covers/`            | Public CDN                                |
| Campaign update images        | `campaigns/updates/`           | Public CDN                                |
| Campaigner identity documents | `campaigns/documents/private/` | Private; admin access via signed URL only |

### 13.3 Constraints

- Cover images: max 3 per campaign, min 1 before submission
- Documents: max 10 per campaign, min 1 before submission, accepted types: `pdf`, `jpg`, `png`
- The API must store Cloudinary public IDs (not just URLs) to enable future deletion or access control changes
- Private documents must never appear in any public API response

---

## 14. Security Requirements

### 14.1 Rate Limiting

Implemented via `@nestjs/throttler` + Redis store.

| Endpoint Group    | Limit                             |
| ----------------- | --------------------------------- |
| Auth endpoints    | 5 req/min per IP                  |
| Campaign submit   | 3 per user per 24h                |
| Donation initiate | 10 req/min per IP                 |
| Public API        | 100 req/min per IP                |
| Webhook endpoints | Unlimited (verified by signature) |

### 14.2 Input Validation

- All request bodies validated via `class-validator` DTOs with `ValidationPipe(whitelist: true, forbidNonWhitelisted: true)`
- Shared Zod schemas in `packages/validators/` are the source of truth; NestJS DTOs must align with them
- Minimum/maximum lengths enforced at DTO level (not just database level)

### 14.3 Data Protection

| Data                             | Protection                                       |
| -------------------------------- | ------------------------------------------------ |
| Admin TOTP secrets               | AES-256 encrypted at rest using `ENCRYPTION_KEY` |
| Beneficiary bank account numbers | AES-256 encrypted at rest                        |
| Donor IP addresses               | Stored; accessible to `SUPER_ADMIN` only         |
| Campaign documents               | Private Cloudinary bucket; signed URLs only      |
| Passwords                        | `bcrypt` with cost factor ≥ 12                   |

### 14.4 Other Security Controls

- **CORS:** Allowed origins: `https://infaq.ng`, `https://www.infaq.ng`, `https://staging.infaq.ng`. Credentials: `true`.
- **SQL Injection:** Prisma parameterised queries exclusively. No raw SQL in application code.
- **XSS:** Campaign story HTML sanitised with `DOMPurify` server-side before storage. `ContentSecurityPolicy` headers set.
- **HTTPS Only:** `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`. TLS 1.2 minimum.
- **Webhook Integrity:** Paystack HMAC-SHA512 and Stripe signature verified before any DB write.
- **Helmet:** `@nestjs/platform-express` + `helmet` middleware active on all routes.

---

## 15. Non-Functional Requirements

### 15.1 Performance

| Metric                                     | Target                               |
| ------------------------------------------ | ------------------------------------ |
| API response time (cached campaign detail) | < 200ms                              |
| API response time (uncached)               | < 500ms                              |
| Donation initiation                        | < 1s to receive Paystack access code |
| Receipt email delivery                     | < 30s from payment confirmation      |
| Admin review queue load                    | < 300ms                              |

### 15.2 Availability

- Target SLA: **99.9% uptime**
- Payment flows must not be interrupted by background job failures
- BullMQ job failures must be retried and logged to Sentry — they must **never block payment confirmation responses**
- Redis unavailability degrades gracefully (fall back to DB reads)

### 15.3 Scalability

- MVP target: 1,000 concurrent users, 500 donations/day
- NestJS API must be stateless (sessions in Redis, not memory) to support horizontal scaling
- PostgreSQL connection pooling: PgBouncer (configured on Railway)
- Load test with k6 before production launch (baseline: 100 concurrent users)

### 15.4 NDPR Compliance

- Donor email used only for receipts and opted-in notifications
- Cookie consent managed on the frontend
- Anonymous donation data must never be linked back to a donor identity
- Campaigner documents stored in private storage only and purged per retention policy (Phase 2)

---

## 16. Environment Variables Reference

```bash
# apps/api/.env

# Database
DATABASE_URL=postgresql://user:pass@host:5432/infaq
DATABASE_URL_TEST=postgresql://user:pass@host:5432/infaq_test  # For integration tests

# Redis
REDIS_URL=redis://host:6379

# JWT
JWT_SECRET=<256-bit random secret>
JWT_REFRESH_SECRET=<different 256-bit random secret>
JWT_ACCESS_EXPIRY=15m
JWT_REFRESH_EXPIRY_DONOR=7d
JWT_REFRESH_EXPIRY_ADMIN=8h

# Encryption
ENCRYPTION_KEY=<32-byte hex — AES-256 for MFA secrets and bank details>

# Paystack
PAYSTACK_SECRET_KEY=sk_live_xxx           # sk_test_xxx for dev/staging
PAYSTACK_PUBLIC_KEY=pk_live_xxx
PAYSTACK_WEBHOOK_SECRET=xxxxx

# Stripe (Phase 2 — scaffold only)
STRIPE_SECRET_KEY=sk_live_xxx
STRIPE_WEBHOOK_SECRET=whsec_xxx
STRIPE_ENABLED=false                      # Feature flag

# Cloudinary
CLOUDINARY_URL=cloudinary://api_key:api_secret@cloud_name
CLOUDINARY_PRIVATE_FOLDER=campaigns/documents/private

# Email
RESEND_API_KEY=re_xxxxx
EMAIL_FROM=noreply@infaq.ng

# App
APP_URL=https://infaq.ng
API_URL=https://api.infaq.ng
NODE_ENV=production

# Business Rules
ADMIN_WITHDRAWAL_THRESHOLD_KOBO=50000000   # ₦500,000 — requires SUPER_ADMIN
MAX_CAMPAIGN_RESUBMISSIONS=3
CAMPAIGN_REVIEW_SLA_HOURS=48
MIN_DONATION_KOBO=50000                    # ₦500
MAX_DONATION_KOBO=100000000                # ₦1,000,000

# Monitoring
SENTRY_DSN=https://xxx@sentry.io/xxx
```

---

## 17. Testing Strategy

### 17.1 Unit Tests (Vitest)

**Coverage target: 80%+ for payment calculation and business logic services**

Priority test suites:

| Service                                       | Key Test Cases                                                                                                                         |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `PaystackService` — fee calculation           | One-time donation with/without fee coverage; recurring; edge cases (min/max)                                                           |
| `CampaignVerificationService` — state machine | All permitted transitions; all forbidden transitions throw exceptions; resubmission count increment; auto-archive on max resubmissions |
| `WithdrawalsService` — eligibility            | Available balance calculation; SUPER_ADMIN threshold enforcement                                                                       |
| `DonationsService` — receipt                  | Signed token generation and validation                                                                                                 |
| `AuthService` — token management              | JWT blacklist on logout; refresh token rotation; reuse detection                                                                       |

**Mocking:** Prisma mocked with `vitest-mock-extended`. Redis mocked with `ioredis-mock`.

### 17.2 Integration Tests (Supertest + Vitest)

**Coverage: All critical API endpoints**

- Separate `infaq_test` PostgreSQL database
- Seeded before each test suite with `prisma db seed --env test`
- Rolled back (or truncated) after each suite
- Paystack and Stripe API calls mocked via `msw` (Mock Service Worker) or `nock`

Critical flows to cover:

- Full donation flow (initiate → verify → receipt)
- Campaign submit → admin approve → campaign goes LIVE
- Campaign submit → admin reject → campaigner resubmits
- Withdrawal request → SUPER_ADMIN approve → transfer initiated
- Admin login with MFA challenge

### 17.3 End-to-End Tests (Playwright)

4 critical flows that must pass before every production deployment:

1. Homepage → Campaign Detail → Donate (Paystack test mode) → Thank You
2. Campaigner: Register → Submit Campaign → Status Page polling
3. Admin: Login (mock MFA) → Review Queue → Approve Campaign
4. Donor account: Login → Donation history → Pause recurring plan

### 17.4 Payment Testing

| Scenario           | Paystack Test Card |
| ------------------ | ------------------ |
| Successful payment | `4084084084084081` |
| Failed payment     | `4084080000000409` |

Test recurring charges via Paystack dashboard in test mode. Test webhooks via Paystack CLI or `ngrok` tunnel to local API.

### 17.5 Security Testing (Pre-Launch)

- OWASP ZAP scan on staging API
- Manual auth bypass attempts on all role-protected endpoints
- Webhook replay attack test (verify idempotency)
- Rate limiter validation (automated)

---

## 18. DevOps & CI/CD

### 18.1 Local Development

```bash
# Prerequisites: Node 20+, Docker, pnpm

# 1. Clone and install
git clone git@github.com:infaq-ng/platform.git
cd platform && pnpm install

# 2. Start infrastructure
docker-compose up -d  # Postgres + Redis

# 3. Environment variables
cp apps/api/.env.example apps/api/.env.local
# Fill in: DATABASE_URL, REDIS_URL, PAYSTACK_SECRET_KEY (test keys)

# 4. Run migrations and seed
pnpm --filter api prisma migrate dev
pnpm --filter api prisma db seed  # Seeds admin user + sample campaigns

# 5. Start all apps
pnpm dev  # Turborepo parallel execution

# API available at: http://localhost:3001
# Swagger docs at:  http://localhost:3001/api/docs
```

### 18.2 CI/CD Pipeline (GitHub Actions)

| Stage                 | Trigger                                    | Steps                                                                                              |
| --------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| **PR Validation**     | Every PR                                   | `pnpm install` → TypeScript type check → ESLint → Prettier → Unit tests (Vitest) → Build check     |
| **Staging Deploy**    | Merge to `develop`                         | PR steps + Prisma migrate (staging DB) + Deploy NestJS to Railway staging + Playwright smoke tests |
| **Production Deploy** | Merge to `main` (manual approval required) | Staging steps + Prisma migrate (prod DB) + Deploy to production                                    |

**Rollback:** `git revert` + redeploy. Prisma migration rollback procedure must be documented before Sprint 1.

### 18.3 Deployment Target

- **NestJS API:** Railway (Docker-based). Managed PostgreSQL and Redis available as add-ons.
- **Database migrations** run as a Railway release command before the new API instance starts
- **Zero-downtime deploys** via Railway's rolling restart

---

## 19. Open Engineering Decisions

The following must be resolved before or during Sprint 1 kickoff. Engineering leads are expected to make final decisions on items marked **BLOCKING**.

| #   | Decision                                                                 | Options                                                                                | Recommendation                                                                | Status      |
| --- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------- |
| 1   | **[BLOCKING] Platform fee model**                                        | (a) 0% + voluntary tip; (b) Fixed 1.5–3%; (c) Donor covers processing fee opt-in       | Hybrid: 0% platform fee + donor covers Paystack fee (1.5% + ₦100, cap ₦2,000) | Unresolved  |
| 2   | **[BLOCKING] Shariah reviewer for Zakat-eligible campaigns**             | (a) Internal admin team; (b) Named scholar sign-off; (c) Reference to NSCIA            | Internal for MVP with clear disclaimer                                        | Unresolved  |
| 3   | **[BLOCKING] Campaigner update posting**                                 | (a) Admin-only; (b) Campaigner submits → admin approves; (c) Campaigner posts directly | Option (b) for MVP                                                            | Unresolved  |
| 4   | `CampaignReviewLog` immutability enforcement                             | (a) NestJS service layer only; (b) PostgreSQL row-level trigger                        | DB trigger preferred for hard guarantee; service layer as defence-in-depth    | Unresolved  |
| 5   | Admin MFA lockout recovery flow                                          | Must be defined and implemented before Sprint 3b                                       | SUPER_ADMIN service-layer reset endpoint                                      | Unresolved  |
| 6   | Admin review SLA communicated to campaigners                             | 24h / 48h / 5 business days                                                            | 48h at launch                                                                 | Unresolved  |
| 7   | Min number of supporting documents required                              | 0 (admin decides) / 1 / 2                                                              | Min 1, with guidance labels                                                   | Unresolved  |
| 8   | Hosting: Railway vs Render for NestJS API                                | Railway: better DX, simpler config; Render: free tier                                  | Railway — Starter plan                                                        | Recommended |
| 9   | Rich text editor for campaign story (frontend but API contract affected) | Tiptap / Quill / Lexical                                                               | Tiptap — best Next.js + TS integration                                        | Recommended |
| 10  | Admin MFA: TOTP only vs TOTP + SMS OTP                                   | TOTP only / TOTP + Termii                                                              | TOTP only for MVP                                                             | Recommended |

---

## Appendix A: Pre-Sprint 1 Engineering Checklist

- [ ] Resolve open decisions #1, #2, #3 with product/stakeholders
- [ ] Create and verify Paystack business account (allow 2–5 business days)
- [ ] Register `infaq.ng` domain and configure Cloudflare DNS + HTTPS
- [ ] Set up GitHub organisation, repository, and branch protection rules
- [ ] Provision Railway staging account with Postgres + Redis
- [ ] Agree on Git branch strategy (`main` / `develop` / feature branches)
- [ ] Agree on file naming conventions (NestJS: `kebab-case.type.ts`)
- [ ] Define final admin verification checklist items (Section 8.4) with admin team
- [ ] Prototype Paystack API call independently before Sprint 1 ends
- [ ] Draft `campaignApproved` and `campaignRejected` email templates with product team before Sprint 3b
- [ ] Define and document admin MFA lockout recovery procedure before Sprint 3b

---

_This document is a living technical reference. It should be updated as engineering decisions are resolved and implementation details are confirmed. All breaking changes to API contracts must be discussed with the frontend team before implementation._
