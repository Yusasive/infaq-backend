# infaq.ng — Backend API

Shariah-compliant donation crowdfunding platform. Built with NestJS, Prisma, PostgreSQL, Redis, and BullMQ in a Turborepo monorepo.

---

## Table of Contents

- [Project Structure](#project-structure)
- [Tech Stack](#tech-stack)
- [Prerequisites](#prerequisites)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Database](#database)
- [API Modules](#api-modules)
- [Queue System](#queue-system)
- [Authentication](#authentication)
- [Scripts](#scripts)
- [Testing](#testing)
- [API Documentation](#api-documentation)

---

## Project Structure

```
infaq-backend/
├── apps/
│   └── api/                  # Main NestJS application
│       ├── prisma/           # Schema & migrations
│       └── src/
│           ├── common/       # Shared guards, filters, interceptors, services
│           └── modules/      # Feature modules
├── packages/
│   ├── config/               # Zod-validated environment config (@infaq/config)
│   ├── types/                # Shared TypeScript types & enums (@infaq/types)
│   └── validators/           # Zod validation schemas (@infaq/validators)
├── docker-compose.yml
├── turbo.json
└── package.json
```

---

## Tech Stack

| Layer                 | Technology                           |
| --------------------- | ------------------------------------ |
| Framework             | NestJS 10                            |
| Language              | TypeScript 5 (strict)                |
| ORM                   | Prisma 5                             |
| Database              | PostgreSQL 16                        |
| Cache / Queue backend | Redis 7                              |
| Job queue             | BullMQ + @nestjs/bullmq              |
| Auth                  | Passport.js + JWT (access & refresh) |
| MFA                   | TOTP via otpauth                     |
| Payments              | Paystack                             |
| File storage          | Cloudinary                           |
| Email                 | Nodemailer (SMTP)                    |
| Validation            | class-validator + Zod                |
| API docs              | Swagger / OpenAPI                    |
| Monorepo              | Turborepo + pnpm workspaces          |
| Testing               | Vitest                               |

---

## Prerequisites

- Node.js >= 20
- pnpm >= 9
- Docker & Docker Compose

---

## Getting Started

### 1. Install dependencies

```bash
pnpm install
```

### 2. Start infrastructure

```bash
docker compose up -d
```

This starts:

- PostgreSQL on port **5435** (main database)
- PostgreSQL on port **5436** (test database)
- Redis on port **6381**

### 3. Configure environment

```bash
cp apps/api/.env.example apps/api/.env
```

Fill in the required values — see [Environment Variables](#environment-variables).

### 4. Run database migrations

```bash
cd apps/api
pnpm prisma:migrate
pnpm prisma:generate
```

### 5. Start the dev server

```bash
pnpm dev
```

API runs at `http://localhost:3001`. Swagger docs at `http://localhost:3001/api/docs`.

---

## Environment Variables

All variables are validated at startup via Zod in `@infaq/config`. Copy `.env.example` to get started.

| Variable                    | Description                            |
| --------------------------- | -------------------------------------- |
| `DATABASE_URL`              | Main PostgreSQL connection string      |
| `DATABASE_URL_TEST`         | Test PostgreSQL connection string      |
| `REDIS_URL`                 | Redis connection string                |
| `JWT_SECRET`                | Access token signing secret (256-bit)  |
| `JWT_REFRESH_SECRET`        | Refresh token signing secret (256-bit) |
| `JWT_ACCESS_EXPIRY`         | Access token expiry (default: `15m`)   |
| `JWT_REFRESH_EXPIRY_DONOR`  | Donor refresh expiry (default: `7d`)   |
| `JWT_REFRESH_EXPIRY_ADMIN`  | Admin refresh expiry (default: `8h`)   |
| `ENCRYPTION_KEY`            | AES-256 key — 64-char hex string       |
| `PAYSTACK_SECRET_KEY`       | Paystack secret key                    |
| `PAYSTACK_PUBLIC_KEY`       | Paystack public key                    |
| `PAYSTACK_WEBHOOK_SECRET`   | Paystack webhook signing secret        |
| `CLOUDINARY_URL`            | Cloudinary connection URL              |
| `CLOUDINARY_PRIVATE_FOLDER` | Folder path for private documents      |
| `SMTP_HOST`                 | SMTP host                              |
| `SMTP_PORT`                 | SMTP port                              |
| `SMTP_USER`                 | SMTP username                          |
| `SMTP_PASS`                 | SMTP password                          |
| `EMAIL_FROM`                | Sender address                         |
| `APP_URL`                   | Frontend URL (CORS)                    |
| `API_URL`                   | API base URL                           |
| `NODE_ENV`                  | `development` / `production`           |
| `PORT`                      | API port (default: `3001`)             |
| `SENTRY_DSN`                | Sentry error tracking DSN              |

**Business rule overrides** (optional):

| Variable                          | Default     | Description                       |
| --------------------------------- | ----------- | --------------------------------- |
| `ADMIN_WITHDRAWAL_THRESHOLD_KOBO` | `50000000`  | Min withdrawal amount (₦500k)     |
| `MAX_CAMPAIGN_RESUBMISSIONS`      | `3`         | Max resubmissions after rejection |
| `CAMPAIGN_REVIEW_SLA_HOURS`       | `48`        | Review SLA in hours               |
| `MIN_DONATION_KOBO`               | `50000`     | Min donation (₦500)               |
| `MAX_DONATION_KOBO`               | `100000000` | Max donation (₦1M)                |

---

## Database

### Models

| Model                | Description                                        |
| -------------------- | -------------------------------------------------- |
| `User`               | Donors and admins with MFA and soft-delete support |
| `Campaign`           | Crowdfunding campaigns with full review workflow   |
| `CampaignReviewLog`  | Audit trail for every campaign status change       |
| `CampaignBankDetail` | Encrypted bank account per campaign                |
| `CampaignDocument`   | Cloudinary-hosted supporting documents             |
| `CampaignUpdate`     | Campaigner posts/updates                           |
| `CampaignMilestone`  | Fundraising milestones                             |
| `Donation`           | Donation records in Kobo (BigInt)                  |
| `RecurringPlan`      | Weekly / monthly recurring donations               |
| `Withdrawal`         | Withdrawal requests and disbursement               |
| `WithdrawalAuditLog` | Audit trail for withdrawal status changes          |
| `RefreshToken`       | Hashed refresh token store                         |

All monetary amounts are stored as `BigInt` in **Kobo** (smallest currency unit) to avoid floating-point issues.

### Useful Prisma commands

```bash
pnpm prisma:migrate       # Create and apply a new migration
pnpm prisma:deploy        # Apply pending migrations (production)
pnpm prisma:generate      # Regenerate Prisma client
pnpm prisma:seed          # Seed the database
```

---

## API Modules

| Module                | Base route            | Description                                          |
| --------------------- | --------------------- | ---------------------------------------------------- |
| Auth                  | `/api/v1/auth`        | Registration, login, logout, MFA, password reset     |
| Campaigns             | `/api/v1/campaigns`   | Campaign CRUD, documents, milestones, updates        |
| Campaign Verification | `/api/v1/admin`       | Admin review workflow (approve, reject, pause)       |
| Donations             | `/api/v1/donations`   | Initiate donations, verify payments, recurring plans |
| Payments              | `/api/v1/payments`    | Paystack webhook receiver                            |
| Withdrawals           | `/api/v1/withdrawals` | Request and manage withdrawals                       |
| Admin                 | `/api/v1/admin`       | Dashboard stats, user management                     |
| Uploads               | `/api/v1/uploads`     | Cloudinary signed upload URLs                        |

### Rate limits

| Scope               | Limit         |
| ------------------- | ------------- |
| Default             | 100 req / min |
| Auth endpoints      | 5 req / min   |
| Donation endpoints  | 10 req / min  |
| Campaign submission | 3 per day     |

---

## Queue System

Four BullMQ queues backed by Redis:

| Queue                       | Processor                   | Description                            |
| --------------------------- | --------------------------- | -------------------------------------- |
| `email-queue`               | EmailProcessor              | Sends 13 types of transactional emails |
| `webhook-queue`             | WebhookProcessor            | Processes Paystack payment events      |
| `recurring-charge-queue`    | RecurringChargeProcessor    | Charges weekly/monthly subscriptions   |
| `campaign-completion-queue` | CampaignCompletionProcessor | Marks expired campaigns as completed   |

All queues: 3 retry attempts with exponential backoff (5s initial delay). Completed jobs retained: 100. Failed jobs retained: 500.

---

## Authentication

- **Access token**: JWT, 15 min expiry, sent as `Authorization: Bearer <token>`
- **Refresh token**: JWT, stored as HTTP-only cookie, 7d (donors) / 8h (admins)
- **Token blacklist**: Invalidated JTIs stored in Redis
- **MFA**: TOTP (time-based OTP) required for admin endpoints via `AdminMfaGuard`
- **Roles**: `DONOR`, `ADMIN`, `SUPER_ADMIN`

---

## Scripts

Run from the monorepo root (`infaq-backend/`):

```bash
pnpm dev              # Start all apps in watch mode
pnpm build            # Build all workspaces
pnpm lint             # Lint and auto-fix all workspaces
pnpm typecheck        # TypeScript type-check all workspaces
pnpm test             # Run all tests
pnpm test:unit        # Run unit tests with verbose output
pnpm test:e2e         # Run end-to-end tests
pnpm format           # Prettier format all files
pnpm clean            # Remove all build artifacts and node_modules
```

---

## Testing

- **Framework**: Vitest
- **Coverage thresholds**: 80% lines/functions, 70% branches
- **Reports**: text, JSON, HTML (output to `coverage/`)

```bash
pnpm test             # All tests
pnpm test:unit        # Unit tests
pnpm test:e2e         # E2E tests
cd apps/api && pnpm test:cov   # Coverage report
```

---

## API Documentation

Swagger UI is available in non-production environments at:

```
http://localhost:3001/api/docs
```

Supports Bearer token auth and cookie-based refresh token flows.
