**infaq.ng**

Product Requirements Document

MVP --- Phase 1

_Shariah-Compliant Donation Crowdfunding Platform_

---

**Tech Stack** TypeScript · Next.js 15 · TailwindCSS · NestJS · PostgreSQL · Redis

**Payment Gateways** Paystack (NGN, Primary) · Stripe (USD / GBP, International)

**Document Version** 1.0 --- March 2026

**Status** DRAFT --- FOR ENGINEERING REVIEW

**Target Market** Nigeria & Global Muslim Diaspora

---

**1. Product Vision & Goals**

**1.1 Vision Statement**

infaq.ng is Nigeria\'s first Shariah-compliant donation crowdfunding platform. It allows individuals, charities, and organisations to submit campaigns for causes covering health, education, humanitarian relief, and community development. Every campaign submitted by a user goes through a rigorous admin verification process before going live --- ensuring that Muslim donors in Nigeria and the global diaspora give with complete religious and financial confidence, knowing every campaign is authentic, every naira is tracked, and every act of giving aligns with Islamic principles.

**1.2 What Makes infaq.ng Different**

Mainstream crowdfunding platforms such as GoFundMe and JustGiving are designed for a general audience. They do not distinguish between Islamic giving types, have no Shariah verification layer, and offer no assurance that a campaign meets the conditions for Zakat, Sadaqah, or Infaq. infaq.ng is built specifically for Muslim donors who want those assurances. Three principles define the platform:

---

**Principle** **What it means in practice**

---

Admin-Verified Campaigns No campaign goes live without a human admin reviewing and approving its authenticity. Campaigners submit; admins verify; donors give with confidence.

Islamic Giving Type Labels Every campaign is labelled Infaq, Sadaqah, or Zakat-Eligible. Zakat-eligible campaigns include a written Shariah justification reviewed by the admin team.

Full Financial Transparency Every donation, withdrawal, and fund transfer is logged in an immutable audit trail. Donors can see how funds are used through campaign updates.

---

**1.3 Product Goals --- Phase 1**

---

**\#** **Goal** **Success Metric** **Target (6 months)**

---

G1 Launch a secure, trusted donor platform Successful transactions with zero fraud incidents 99.9% uptime in first 30 days

G2 Enable user-submitted campaigns with admin gating Average time from submission to admin decision \< 48 hours per campaign

G3 Make Islamic identity the core differentiator \% of live campaigns with a giving type label 100% of live campaigns labelled

G4 Drive organic growth through social sharing Share button click rate per campaign \> 30% of donors share after donating

G5 Enable recurring giving (Sadaqah Jariyah) \% of total donations that are recurring \> 15% recurring by month 3

G6 Full financial transparency and audit trail Withdrawal audit trail completeness 100% of withdrawals documented

---

**1.4 Out of Scope --- Phase 1**

- Mobile native app (iOS/Android) --- responsive web only

- Match grants, Ramadan challenges, live streaming events

- Multi-language support --- English only at launch

- Waqf / endowment campaign types --- Phase 2

- Formal Shariah Advisory Board establishment --- Phase 2

- USD / Stripe support --- NGN / Paystack only at launch; diaspora USD in Phase 2

**1.5 Target Users**

---

**User Type** **Description** **Primary Need**

---

Anonymous Donor Visiting donor with no account. Browses campaigns and donates as a guest. Trust, simplicity, fast checkout

Registered Donor Repeat donor with an account. Manages recurring giving and donation history. History, recurring control, notifications

Campaigner Individual, charity, or organisation that submits a campaign for review. Can be a donor and campaigner simultaneously. Simple submission form, real-time status updates, transparent review feedback

Platform Admin Internal team member. Reviews and verifies submitted campaigns, manages funds, posts campaign updates. Efficient verification workflow, audit control, fund management

Super Admin Platform owner. Full system access, financial oversight, admin account management. Platform control, financial reporting, compliance

---

**2. System Architecture**

**2.1 Architecture Pattern**

infaq.ng uses a decoupled frontend/backend architecture. The public donor site, the campaigner portal, and the admin portal are all served by a single Next.js application (App Router), which communicates with a dedicated NestJS REST API. This separation ensures the API can be consumed independently in Phase 2 (mobile app, partner integrations) without refactoring.

---

**🏗️ Architecture Pattern: Decoupled Monorepo**

Pattern: Next.js frontend + NestJS API in a single Turborepo workspace.

Next.js handles all UI, SSR/ISR for public pages, and client-side interactions.

NestJS handles all business logic, data access, payment processing, campaign verification, and background jobs.

They communicate via HTTP internally in the same infrastructure, or via HTTPS across environments.

This pattern is used by Vercel, Stripe, and most modern SaaS platforms at scale.

---

**2.2 High-Level Architecture Diagram**

---

┌──────────────────────────────────────────────────────────────────┐

│ CLIENTS (Browser / Mobile Web) │

│ Donor Site (Public) │ Campaigner Portal │ Admin Portal │

│ Next.js App Router │ /my-campaigns/\* │ /admin/\* │

└───────────────────────────────┬──────────────────────────────────┘

│ HTTP / Server Actions

┌───────────────────────────────▼──────────────────────────────────┐

│ NestJS REST API (api.infaq.ng) │

│ Auth │ Campaign │ CampaignVerification │ Donation │

│ Payment │ Notification │ Withdrawal │ Admin │

└──┬────────────┬──────────────────────────┬────────────┬──────────┘

│ │ │ │

PostgreSQL Redis BullMQ Cloudinary

(Primary DB) (Cache + Sessions) (Job Queue) (File Storage)

│

Paystack ─── Stripe Resend (Email)

(NGN) (USD/GBP, Phase 2)

---

**2.3 Environments**

---

**Environment** **Purpose** **Config**

---

Development (local) Individual developer machines. Docker Compose for Postgres + Redis. .env.local --- Paystack test keys, local DB

Staging Pre-production. Mirrors production. Used for QA and client review. staging.infaq.ng --- sandbox payment keys

Production Live platform. Real payments. Monitored 24/7. infaq.ng --- live payment keys, Sentry active

---

**3. Tech Stack Decisions & Rationale**

**3.1 Frontend**

---

**Technology** **Rationale** **Alternative Considered**

---

Next.js 15 (App Router) SSR for SEO-critical campaign pages. ISR for campaign listings (revalidate every 60s). Server Actions for forms. Built-in image optimisation. Vite + React SPA --- rejected: poor SEO for public campaign pages

TypeScript 5 Full type safety across frontend and backend. Shared types via packages/types workspace. Critical for financial data integrity. JavaScript --- rejected: no type safety on payment data

Tailwind CSS v4 Utility-first styling. Near-zero CSS bundle overhead. Design token system for brand colours. Responsive-first out of the box. CSS Modules --- accepted as fallback for complex animations only

shadcn/ui + Radix UI Accessible component primitives. Copy-paste pattern means no external dependency. Pre-built Dialog, Form, Toast, Select components. Chakra UI / MUI --- rejected: opinionated styling conflicts with Tailwind

React Hook Form + Zod Client and server form validation with shared Zod schemas. Works natively with Next.js Server Actions. Formik --- considered but React Hook Form is lighter and TS-native

Tanstack Query v5 Server state management for donation feeds and campaign stats. Auto-caching and background refetch. SWR --- both acceptable; Tanstack Query preferred for team familiarity

Zustand Lightweight client state for donation modal flow, user session, and UI state. Replaces Context API for complex states. Redux Toolkit --- over-engineered for MVP scale

---

**3.2 Backend**

---

**Technology** **Rationale** **Alternative Considered**

---

NestJS Module system enforces separation of concerns. Built-in dependency injection, Guards, Interceptors, and Pipes. First-class TypeScript. Scales from MVP to microservices. OpenAPI/Swagger out-of-the-box. Express.js --- valid for prototyping but lacks the structure needed for a financial platform

PostgreSQL 16 (via Prisma) Donation records are relational by nature. ACID compliance is non-negotiable for financial transactions. Row-level security for multi-role access. Prisma provides type-safe queries and migrations. MongoDB --- rejected: poor fit for financial transaction integrity

Redis 7 (via ioredis) Session/token caching for JWT blacklisting. Rate limiting. Campaign stats caching (updated every 30s). BullMQ job queue backend. In-memory caching --- not suitable for multi-instance deployment

BullMQ Persistent job queue for email sending, webhook processing, and scheduled recurring donation charges. Inngest --- cloud-based alternative; consider if team wants to avoid self-managing Redis

Prisma ORM Type-safe database client. Automatic migrations. Relations are typed end-to-end. Prisma Studio useful for admin data inspection during development. Drizzle ORM --- lighter alternative; Prisma preferred for migration tooling

---

**3.3 Infrastructure & Tooling**

---

**Tool** **Purpose**

---

Turborepo Monorepo build system. Manages parallel builds for Next.js + NestJS + shared packages. Caches build outputs for fast CI.

Paystack Primary payment processor for NGN transactions. Handles card, bank transfer, USSD. PCI-compliant. Webhook-driven donation confirmation. Recurring charges via Paystack Plans API.

Stripe International payment processor for USD/GBP (Phase 2). Apple Pay + Google Pay via Stripe Payment Request Button. Recurring via Stripe Subscriptions.

Cloudinary Campaign image and document hosting. CDN delivery and automatic optimisation (WebP, responsive srcsets). Admin and campaigner uploads via signed upload URL.

Resend Transactional email. React Email for JSX-based, type-safe templates. Handles donation receipts, campaign notifications, admin alerts.

Vercel Next.js deployment. Automatic preview deployments for PRs. Edge network for fast global delivery. Note: NestJS API should NOT run on Vercel serverless.

Railway NestJS API deployment. Supports Docker, PostgreSQL, and Redis as managed services. Recommended for simplicity and good Nigerian latency from EU-West regions.

Sentry Error monitoring for both Next.js and NestJS. Critical for production payment failures. Separate projects per environment.

GitHub Actions CI/CD pipeline: lint → type check → unit tests → build → deploy to staging (on merge to develop) → deploy to production (on merge to main).

---

**4. Monorepo Structure**

The project uses a Turborepo monorepo to co-locate the Next.js frontend, NestJS API, and all shared packages. This enables shared TypeScript types, Zod schemas, and utility functions with a single install.

---

infaq.ng/ ← Root (Turborepo)

├── apps/

│ ├── web/ ← Next.js 15 (App Router)

│ │ └── app/

│ │ ├── (public)/ ← Donor-facing routes

│ │ │ ├── page.tsx ← Homepage

│ │ │ ├── campaigns/ ← Campaign listing + detail

│ │ │ ├── causes/\[slug\]/ ← Category pages

│ │ │ ├── start-campaign/← How to submit a campaign

│ │ │ ├── shariah-policy/

│ │ │ └── account/ ← Donor account (protected)

│ │ ├── (campaigner)/ ← Campaigner portal (protected)

│ │ │ └── my-campaigns/

│ │ │ ├── page.tsx ← Campaign dashboard

│ │ │ ├── new/ ← 5-step submission wizard

│ │ │ └── \[id\]/ ← Campaign detail + edit

│ │ ├── (admin)/ ← Admin portal (/admin/\*)

│ │ │ ├── dashboard/

│ │ │ ├── campaigns/

│ │ │ │ ├── review-queue/ ← Verification queue

│ │ │ │ ├── \[id\]/review/ ← Review detail page

│ │ │ │ └── new/ ← Admin direct creator

│ │ │ ├── withdrawals/

│ │ │ └── donors/

│ │ └── api/ ← Next.js API routes (auth only)

│ └── api/ ← NestJS application

│ └── src/modules/

│ ├── auth/

│ ├── campaigns/

│ ├── campaign-verification/ ← New module

│ ├── donations/

│ ├── withdrawals/

│ ├── payments/

│ ├── notifications/

│ └── admin/

├── packages/

│ ├── types/ ← Shared TypeScript interfaces

│ ├── validators/ ← Shared Zod schemas

│ └── config/ ← Shared env schema (t3-env)

├── turbo.json

├── package.json

└── docker-compose.yml ← Local dev (Postgres + Redis)

---

---

**⚡ Key Architectural Decision: Shared Types Package**

The packages/types workspace is critical. All API response shapes, request DTOs, and domain models are defined here as TypeScript interfaces.

Both the Next.js app and NestJS API import from \@infaq/types. A backend API change that breaks the contract is caught at build time --- not in production.

The packages/validators package contains shared Zod schemas. The same schema validates forms on the client AND request bodies on the server --- eliminating duplicate validation logic.

---

**5. Data Models (Prisma Schema)**

The following describes the full PostgreSQL schema. All models include created_at, updated_at, and soft-delete (deleted_at) where appropriate. All monetary amounts are stored as integers in the smallest currency unit (kobo for NGN, cents for USD) to avoid floating-point precision errors.

---

**💰 Critical Financial Data Rule**

NEVER store money as a float or decimal in the application layer.

Store all amounts as INTEGER in kobo (NGN) or cents (USD). 1,000 NGN = 100,000 kobo.

Display layer handles division by 100 and formatting. This rule must be enforced in code reviews.

Prisma \@db.BigInt or Int type is used for all amount fields.

---

**5.1 Users**

---

model User {

id String \@id \@default(cuid())

email String \@unique

passwordHash String? // null for OAuth users (Phase 2)

role UserRole \@default(DONOR)

isCampaigner Boolean \@default(false)

firstName String?

lastName String?

emailVerified DateTime?

lastLoginAt DateTime?

mfaEnabled Boolean \@default(false) // required for ADMIN/SUPER_ADMIN

mfaSecret String? // TOTP secret (encrypted at rest)

createdAt DateTime \@default(now())

updatedAt DateTime \@updatedAt

deletedAt DateTime? // soft delete

donations Donation\[\]

subscriptions RecurringPlan\[\]

campaignsOwned Campaign\[\] \@relation(\"CampaignOwner\")

reviewLogs CampaignReviewLog\[\]

}

enum UserRole { DONOR \| ADMIN \| SUPER_ADMIN }

---

**5.2 Campaigns**

---

model Campaign {

id String \@id \@default(cuid())

slug String \@unique

title String

tagline String

story String // rich text as HTML/markdown

shaykNote String? // Shariah note for Zakat-eligible campaigns

status CampaignStatus \@default(DRAFT)

causeType CauseType

givingType GivingType

isZakatEligible Boolean \@default(false)

zakatJustification String? // required if isZakatEligible = true

goalAmountKobo BigInt

currency String \@default(\'NGN\')

recipientType RecipientType

location String?

urgencyLevel UrgencyLevel \@default(NORMAL)

endDate DateTime?

coverImages String\[\] // Cloudinary URLs (max 3)

// Submission tracking

submittedById String? // null if admin-created directly

submittedAt DateTime?

// Review tracking

reviewStartedAt DateTime?

reviewedById String?

reviewedAt DateTime?

rejectionReason String?

resubmissionCount Int \@default(0)

// Verification (set on approval)

verifiedAt DateTime?

verifiedById String?

createdById String

createdAt DateTime \@default(now())

updatedAt DateTime \@updatedAt

deletedAt DateTime?

// Relations

donations Donation\[\]

milestones CampaignMilestone\[\]

updates CampaignUpdate\[\]

bankDetails CampaignBankDetail?

documents CampaignDocument\[\]

withdrawals Withdrawal\[\]

reviewLogs CampaignReviewLog\[\]

}

enum CampaignStatus { DRAFT \| PENDING_REVIEW \| UNDER_REVIEW \| LIVE \| PAUSED \| COMPLETED \| REJECTED \| ARCHIVED }

enum CauseType { HEALTH \| EDUCATION \| HUMANITARIAN \| ORPHAN \| MASJID \| EMERGENCY \| OTHER }

enum GivingType { INFAQ \| SADAQAH \| ZAKAT_ELIGIBLE }

enum RecipientType { CHARITY \| ORGANISATION \| INDIVIDUAL }

enum UrgencyLevel { NORMAL \| HIGH \| EMERGENCY }

---

**5.3 Campaign Review Log**

---

model CampaignReviewLog {

id String \@id \@default(cuid())

campaignId String

actorId String // admin who took the action

action ReviewAction

fromStatus CampaignStatus

toStatus CampaignStatus

note String? // internal admin note (not shown to campaigner)

rejectionReason String? // shown to campaigner when action = REJECTED

createdAt DateTime \@default(now())

campaign Campaign \@relation(\...)

actor User \@relation(\...)

}

// Immutable: no updates or deletes permitted.

enum ReviewAction { STARTED \| APPROVED \| REJECTED \| PAUSED \| RESUMED \| ARCHIVED }

---

**5.4 Donations**

---

model Donation {

id String \@id \@default(cuid())

campaignId String

donorId String? // null for anonymous/guest donations

amountKobo BigInt

currency String \@default(\'NGN\')

feeCoveredKobo BigInt \@default(0)

netAmountKobo BigInt

paymentGateway PaymentGateway

gatewayReference String \@unique

gatewayChargeId String?

status DonationStatus \@default(PENDING)

donorName String?

donorEmail String?

message String? // max 200 chars

visibility DonorVisibility \@default(PUBLIC_ALL)

isRecurring Boolean \@default(false)

recurringPlanId String?

receiptSentAt DateTime?

ipAddress String? // for fraud audit

createdAt DateTime \@default(now())

updatedAt DateTime \@updatedAt

}

enum DonationStatus { PENDING \| SUCCESSFUL \| FAILED \| REFUNDED }

enum DonorVisibility { PUBLIC_ALL \| PUBLIC_NAME_ONLY \| ANONYMOUS }

enum PaymentGateway { PAYSTACK \| STRIPE }

---

**5.5 Recurring Plans, Withdrawals & Supporting Models**

---

model RecurringPlan {

id String \@id \@default(cuid())

donorId String

campaignId String

amountKobo BigInt

currency String \@default(\'NGN\')

frequency RecurringFreq // WEEKLY \| MONTHLY

gatewayPlanId String

status RecurringStatus \@default(ACTIVE)

nextChargeDate DateTime

createdAt DateTime \@default(now())

}

model Withdrawal {

id String \@id \@default(cuid())

campaignId String

requestedById String

approvedById String?

amountKobo BigInt

currency String \@default(\'NGN\')

status WithdrawalStatus \@default(PENDING)

milestoneId String?

rejectionReason String?

disbursedAt DateTime?

transferRef String?

notes String?

createdAt DateTime \@default(now())

updatedAt DateTime \@updatedAt

}

model CampaignUpdate {

id String \@id \@default(cuid())

campaignId String

title String

body String

imageUrl String?

postedById String

createdAt DateTime \@default(now())

}

model CampaignMilestone {

id String \@id \@default(cuid())

campaignId String

label String

targetKobo BigInt

reachedAt DateTime?

}

---

**6. Campaign Lifecycle --- State Machine**

The campaign lifecycle is central to how infaq.ng maintains donor trust. Every campaign must pass through an admin verification gate before going live. The state machine below governs all permitted transitions.

**6.1 State Definitions**

---

**Status** **Description** **Visible to Public?**

---

DRAFT Campaigner is building the submission. Not submitted yet. No

PENDING_REVIEW Campaigner has submitted. Admin has been notified. Awaiting assignment. No

UNDER_REVIEW An admin has opened the review. Prevents two admins working on the same campaign simultaneously. No

LIVE Admin has approved. Visible to donors. Donations accepted. Yes

PAUSED Temporarily paused by admin or campaigner. No new donations accepted. Yes (paused badge)

COMPLETED Campaign goal reached or end date passed. Yes (completed badge)

REJECTED Admin rejected the submission. Campaigner notified with reason. Can edit and resubmit. No

ARCHIVED Manually archived by admin. No longer shown publicly. No

---

**6.2 State Transitions**

---

**From** **To** **Actor** **Trigger**

---

DRAFT PENDING_REVIEW Campaigner \"Submit for Review\" --- all required fields validated

PENDING_REVIEW UNDER_REVIEW Admin Admin opens the campaign review page

UNDER_REVIEW LIVE Admin \"Approve & Publish\" --- all checklist items confirmed

UNDER_REVIEW REJECTED Admin \"Reject\" --- rejection reason required (min 30 chars)

REJECTED DRAFT Campaigner Campaigner clicks \"Edit & Resubmit\"

DRAFT PENDING_REVIEW Campaigner Resubmission after rejection (increments resubmissionCount)

LIVE PAUSED Admin / Campaigner Manual pause action

PAUSED LIVE Admin / Campaigner Resume action

LIVE COMPLETED System End date passed OR goal reached (configurable)

ANY ARCHIVED Admin Manual archive action

---

**6.3 Resubmission Rules**

- A REJECTED campaign can be edited and resubmitted. The prior rejection reason is shown to the admin on next review.

- Maximum 3 resubmissions before the campaign is permanently ARCHIVED (configurable: MAX_CAMPAIGN_RESUBMISSIONS=3).

- Each state transition creates an immutable CampaignReviewLog entry.

- Admin-created campaigns bypass the submission queue entirely and go directly from DRAFT to LIVE via the admin publish action.

**7. API Design**

The NestJS API follows RESTful conventions with resource-based routing. All endpoints are prefixed /api/v1. Authentication uses JWT Bearer tokens (access + refresh token pattern). Admin endpoints are protected by a RolesGuard. All responses follow a consistent envelope format.

**7.1 Response Envelope**

---

// Success

{ \"success\": true, \"data\": \<T\>, \"meta\"?: { page, limit, total } }

// Error

{ \"success\": false, \"error\": { \"code\": \"CAMPAIGN_NOT_FOUND\", \"message\": \"\...\", \"statusCode\": 404 } }

---

**7.2 Auth Endpoints**

---

**Endpoint** **Method** **Description**

---

POST /api/v1/auth/register POST Register a new donor/campaigner account. Body: { email, password, firstName, lastName }. Sends email verification.

POST /api/v1/auth/login POST Login. Returns { accessToken, refreshToken }. Admin login triggers MFA challenge.

POST /api/v1/auth/refresh POST Refresh access token using refresh token stored in httpOnly cookie.

POST /api/v1/auth/logout POST Blacklist current JWT in Redis. Clear refresh token cookie.

POST /api/v1/auth/mfa/verify POST Verify TOTP code for admin MFA. Body: { tempToken, totpCode }.

POST /api/v1/auth/forgot-password POST Send password reset email with time-limited signed token.

---

**7.3 Public Campaign Endpoints**

---

**Endpoint** **Method** **Description**

---

GET /api/v1/campaigns GET List LIVE campaigns. Query params: ?causeType=HEALTH&givingType=ZAKAT_ELIGIBLE&sort=mostFunded&page=1&limit=12. Returns paginated list.

GET /api/v1/campaigns/:slug GET Get single campaign by slug. Includes campaign data, stats (totalRaised, donorCount), recent donations, updates, milestones.

GET /api/v1/campaigns/:id/donations GET Paginated public donation feed for a campaign. Respects DonorVisibility settings.

GET /api/v1/campaigns/:id/updates GET List all campaign updates, ordered by most recent.

---

**7.4 Campaigner Endpoints (Auth: isCampaigner = true)**

---

**Endpoint** **Method** **Description**

---

POST /api/v1/campaigns POST Create a new campaign as DRAFT. Returns campaign with id for subsequent PATCH calls.

PATCH /api/v1/campaigns/:id PATCH Update campaign fields while in DRAFT or REJECTED state. Partial update per wizard step. Only the owning campaigner or admin may update.

POST /api/v1/campaigns/:id/submit POST Submit campaign for admin review. Validates all required fields. Transitions DRAFT → PENDING_REVIEW. Sends admin notification. Idempotent.

GET /api/v1/me/campaigns GET List all campaigns owned by the authenticated user. All statuses. Paginated.

GET /api/v1/me/campaigns/:id GET Get a single campaign owned by the user. Includes review log (rejection reason visible to campaigner).

DELETE /api/v1/campaigns/:id DELETE Soft-delete a campaign in DRAFT or REJECTED state. LIVE campaigns cannot be deleted --- must be archived by admin.

---

**7.5 Donation Endpoints**

---

**Endpoint** **Method** **Description**

---

POST /api/v1/donations/initiate POST Initiate a donation. Creates PENDING donation record. Returns Paystack access code or Stripe clientSecret. Body: { campaignId, amountKobo, currency, gateway, donorName, donorEmail, visibility, message, isRecurring, frequency }.

POST /api/v1/donations/verify/:reference POST Verify a payment after redirect or callback. Calls gateway verify API. Updates donation status. Triggers receipt email via BullMQ.

POST /api/v1/webhooks/paystack POST Paystack webhook handler. Validates HMAC signature. Handles: charge.success, subscription.charge, transfer.success. Returns 200 immediately and processes asynchronously.

POST /api/v1/webhooks/stripe POST Stripe webhook handler. Validates Stripe-Signature. Handles: payment_intent.succeeded, invoice.paid, customer.subscription.deleted.

GET /api/v1/donations/receipt/:id GET Download PDF receipt. Requires donor auth OR a signed receipt token (sent via email).

GET /api/v1/me/donations GET Authenticated donor\'s donation history. Auth: Bearer token required.

PATCH /api/v1/me/recurring/:planId PATCH Pause, resume, or cancel a recurring plan. Body: { action: \'pause\' \| \'resume\' \| \'cancel\' }. Syncs with Paystack/Stripe.

---

**7.6 Admin Verification Endpoints (Role: ADMIN \| SUPER_ADMIN)**

---

**Endpoint** **Method** **Description**

---

GET /api/v1/admin/campaigns/review-queue GET List campaigns in PENDING_REVIEW and UNDER_REVIEW states, sorted oldest first. Includes campaigner info.

POST /api/v1/admin/campaigns/:id/review/start POST Mark campaign as UNDER_REVIEW. Assigns reviewing admin. Creates CampaignReviewLog entry. Idempotent.

POST /api/v1/admin/campaigns/:id/review/approve POST Approve campaign. Sets status=LIVE, verifiedAt, verifiedById. Creates log. Enqueues campaignApproved email. Body: { note? }.

POST /api/v1/admin/campaigns/:id/review/reject POST Reject campaign. Sets status=REJECTED and rejectionReason. Creates log. Enqueues campaignRejected email. Body: { rejectionReason: string (min 30 chars) }.

GET /api/v1/admin/campaigns/:id/review-log GET Full immutable review history for a campaign. ADMIN and SUPER_ADMIN only.

POST /api/v1/admin/campaigns POST Admin-created campaign (bypasses review queue). Saves as DRAFT.

POST /api/v1/admin/campaigns/:id/publish POST Publish admin-created campaign directly to LIVE. For user-submitted campaigns, use /review/approve instead.

POST /api/v1/admin/campaigns/:id/updates POST Post a campaign update. Triggers email notification to all opted-in donors.

POST /api/v1/admin/withdrawals POST Request a withdrawal for a campaign. Creates PENDING withdrawal record.

PATCH /api/v1/admin/withdrawals/:id/approve PATCH Approve withdrawal. Initiates Paystack Transfer. SUPER_ADMIN only for amounts above threshold.

GET /api/v1/admin/campaigns/:id/donors/export GET Export donor report as CSV.

---

**8. Feature Specifications --- Donor Surface**

**8.1 Homepage**

---

**Component** **Specification** **Technical Notes**

---

Hero Section Headline, sub-headline, dual CTAs (\"Explore Campaigns\" / \"What is Infaq?\"). Animated counter showing total platform funds raised. Counter fetched via ISR, revalidates every 300s. Counter from GET /api/v1/stats (cached in Redis). Framer Motion for counter animation.

Giving Type Filter Pill tabs: ALL \| INFAQ \| SADAQAH \| ZAKAT-ELIGIBLE. Filters campaign grid without page reload. URL query param for shareable filtered URLs. Client component. Updates URL with router.push. Tanstack Query key includes givingType filter.

Campaign Grid 6 campaign cards. Sort: Most Funded \| Recently Launched \| Urgency. Each card: cover image, giving type badge, title, progress bar, days left, urgency tag, Share button. Cloudinary srcset for responsive images. Progress bar uses width % from API.

Shariah & Trust Band 3 pillars: Admin-Verified Campaigns \| No Riba, No Hidden Fees \| 100% Fund Transparency. Each links to /shariah-policy. Static section. Tailwind CSS grid-cols-3. Mobile: stacked.

Cause Category Cards 6 cause cards. Each shows cause icon, name, and active campaign count. GET /api/v1/causes/stats endpoint. ISR revalidate: 600s.

Success Stories 2--3 completed campaign highlight cards: cover image, total raised, outcome summary, donor testimonial. Admin-managed. Static or seeded data for MVP. Phase 2: CMS (Sanity/Contentful).

---

**8.2 Campaign Detail Page**

Campaign detail pages use Next.js ISR with short revalidation (30s) because donation counts and raised amounts change frequently.

---

**Component** **Specification** **Technical Notes**

---

Campaign Header Cover image (full width). Title. Giving type badge (green=INFAQ, teal=SADAQAH, gold=ZAKAT-ELIGIBLE). Verification badge. Cause type chip. Location. Urgency badge if applicable. Cloudinary image with priority load. Badges from campaign.givingType and campaign.urgencyLevel enums.

Stats Row ₦X,XXX,XXX raised · XX donors · XX days left. Progress bar with milestone markers. Real-time polling every 30s on active campaigns. useQuery with refetchInterval: 30000. Stats from GET /campaigns/:slug.

Donate Now CTA Large \"Donate Now\" button (sticky on mobile scroll-down). Opens DonationModal. Link below: \"Set up monthly giving (Sadaqah Jariyah)\". Sticky via Intersection Observer. Modal state: Zustand useDonationModalStore.

Social Share Panel Share via WhatsApp, Facebook, X/Twitter, Copy Link, Email. Share counter. WhatsApp message pre-filled with campaign title and URL. POST /campaigns/:id/share (increments Redis counter). Native Share API fallback on mobile.

Story / Updates Tabs Tab 1 --- Story: full rich-text campaign story. Shariah note box if isZakatEligible. Tab 2 --- Updates: chronological admin-posted updates. Update notification opt-in. DOMPurify sanitisation on server. Updates: GET /campaigns/:id/updates.

Recent Donations Feed Last 10 donations. Donor display name, city/country, amount (or \"Private\"), time ago, optional message. Respects DonorVisibility. Invalidates Tanstack Query on donation success.

---

**8.3 Donation Modal (Multi-Step Flow)**

The donation modal is a 4-step flow managed by a Zustand store. Each step is a separate component rendered within a Radix UI Dialog. Progress indicator at the top shows current step.

---

**Step** **Screen Name** **Key Elements** **Validation (Zod)**

---

1 Amount & Frequency Preset amounts (₦500, ₦1,000, ₦2,500, ₦5,000, ₦10,000, custom). One-Time vs Monthly (Sadaqah Jariyah) toggle. Currency toggle: NGN / USD. amount: z.number().min(100). frequency: z.enum(\[\"ONE_TIME\",\"MONTHLY\"\]). currency: z.enum(\[\"NGN\",\"USD\"\])

2 Donor Details Name (optional). Email (required for receipt, required for recurring). Visibility radio: Public \| Public Name Only \| Fully Anonymous. Message textarea (max 200 chars). Campaign update opt-in checkbox. email: z.string().email() if provided. name: z.string().max(80).optional(). message: z.string().max(200).optional()

3 Payment Fee transparency line showing donation amount, processing fee, and cover-fee checkbox. For NGN: Paystack Inline widget. For USD: Stripe Elements. Security badges: SSL, PCI DSS. Fee calculation is server-side only. Client displays computed value from /donations/initiate response.

4 Confirmation \"Barakallahu feekum\" message. Donation summary: amount, campaign, date, confirmation ID. Receipt download button. Social share prompt. \"Create a free account\" CTA if not logged in. Read-only --- no validation.

---

**8.4 Donor Account**

---

**Screen** **Specification**

---

Registration / Login Email + password. Min 8 chars, 1 number, 1 uppercase. Email verification required before first login. Account creation is always post-donation and optional --- never blocks the donation flow.

Dashboard Overview Greeting with first name. Summary stats: Total Given (lifetime), Active Recurring Plans (count), Campaigns Supported (count).

Donation History Table: Campaign name, Amount, Date, Type (One-time/Recurring), Status, Receipt download. Paginated 20 per page. Filter by date range and campaign. Export as PDF.

Recurring Giving List of active recurring plans. Each shows: campaign, amount, frequency, next charge date, status. Actions: Pause \| Resume \| Cancel. Cancel requires confirmation dialog.

Notification Preferences Per-campaign toggle for update emails. Global toggle for donation confirmation emails. All communications respect this preference. Unsubscribe link in all emails.

---

**9. Feature Specifications --- Campaigner Portal**

The Campaigner Portal is served at /my-campaigns/\* within the Next.js application. It is accessible to any registered user with isCampaigner = true, which is set automatically when a user first creates a campaign. The portal is distinct from the Admin Portal and is accessible from the main navigation when logged in.

**9.1 Campaign Submission Wizard (5 Steps)**

The submission wizard is a persistent multi-step form. Progress is auto-saved to the API as DRAFT on each step completion (PATCH /campaigns/:id). The campaigner can close the browser and return to an in-progress campaign.

---

**Step** **Section** **Fields & Notes**

---

1 Core Details Campaign Title (max 80 chars), Tagline (max 160 chars), Cause Type (dropdown), Recipient Type (radio), Goal Amount, Campaign Images (drag-drop, max 3, min 1, Cloudinary upload), Location (optional), End Date (optional, must be future). Urgency level is set by admin on approval --- not exposed to campaigners.

2 Islamic Giving Type Giving Type (radio: Infaq / Sadaqah / Zakat-Eligible). If Zakat-Eligible: Zakat Justification textarea (required, min 50 chars) and Shariah Note for donors. Preview of how badge will appear. Informational notice: \"Your Zakat-eligible claim will be reviewed by our admin team before the campaign goes live.\"

3 Story & Documents Rich text editor (Tiptap) for campaign story (required, min 100 chars). Fund Use Statement: how funds will be disbursed (required). Document uploads (drag-drop, max 10 files, PDF/JPG/PNG, min 1 required): hospital letters, charity registration docs, ID, bank statements. Documents are for admin review only --- never shown publicly.

4 Bank & Milestones Beneficiary Bank Account: Account Number, Bank Name (searchable from Paystack banks list), Account Name (auto-verified via Paystack account lookup). Milestones (optional, up to 3): Label + Target Amount. Milestones appear on the donor-facing progress bar.

5 Review & Submit Read-only preview of the complete campaign as it will appear to donors. Checklist summary of all completed sections. Action: \"Submit for Admin Review\" (all steps must be complete). Confirmation dialog: \"Once submitted, our team will review your campaign within 48 hours. You will receive an email update.\"

---

**9.2 Campaigner Dashboard**

---

**Screen** **Specification**

---

Campaign List (/my-campaigns) Table of all campaigns owned by the user. Columns: Campaign Title, Status badge, Date Submitted, Funds Raised (if LIVE), Actions. Status badges colour-coded: grey=DRAFT, amber=PENDING_REVIEW, blue=UNDER_REVIEW, green=LIVE, red=REJECTED. Paginated.

Campaign Detail Current status, review timeline (submitted date, review started date, decision date), rejection reason (if REJECTED, shown prominently). For LIVE campaigns: stats (total raised, donor count, days left). \"Edit & Resubmit\" CTA for REJECTED campaigns.

Status Notifications Email on every status change. Polling every 60s on PENDING_REVIEW and UNDER_REVIEW campaigns to update status badges in real time.

Post Updates (LIVE only) Campaigner can submit a campaign update for admin approval. Once approved by admin, the update is published and donors are notified by email.

---

**10. Feature Specifications --- Admin Portal**

The Admin Portal is served at /admin/\* within the Next.js application. All routes are protected by an AdminAuthGuard (middleware that checks for a valid admin session with MFA verified). The portal is never linked from the public site.

**10.1 Admin Dashboard**

---

**Widget** **Specification**

---

Pending Review (priority) Count of campaigns in PENDING_REVIEW state. Red badge if count \> 0. Links directly to the verification queue. This card is placed first --- it is the most urgent daily action item for the admin team.

Active Campaigns Count of LIVE campaigns. Links to campaigns list filtered to LIVE.

Total Funds Raised All-time NGN raised across all LIVE and COMPLETED campaigns.

Pending Withdrawals Count and total amount of withdrawal requests awaiting approval. Links to withdrawal queue.

Recent Donations Feed Last 20 donations across all campaigns. Columns: Donor, Campaign, Amount, Gateway, Status, Time. Auto-refreshes every 60s.

Quick Actions \"Create Campaign\" (admin direct), \"Review Queue\", \"Post Campaign Update\". Above the fold on desktop.

---

**10.2 Campaign Verification Queue**

---

**Component** **Specification**

---

Queue Table Columns: Submitted (date/time), Campaign Title, Campaigner (name + email), Cause Type, Giving Type, Goal Amount, Status (PENDING_REVIEW / UNDER_REVIEW), Documents (count), Assigned Reviewer. Sorted oldest first by default. Paginated.

Start Review \"Start Review\" button transitions campaign to UNDER_REVIEW and assigns the current admin. Redirects to Campaign Review Detail. If another admin is already reviewing, a warning is shown.

Campaign Review Detail Full read-only campaign preview (identical to public campaign page layout). Includes: Campaigner info panel (name, email, account age, prior campaigns and outcomes). Document viewer (inline PDF/image viewer). Full review log showing prior submission history and decisions. Zakat justification box (if applicable). Verification checklist --- all items required before approving: (1) Identity and documents verified, (2) Islamic giving type confirmed, (3) Bank account details confirmed, (4) Story and fund use statement reviewed, (5) No duplicate or fraudulent campaign detected. Approve and Reject buttons disabled until all checklist items are checked.

Approval Flow Confirm dialog: \"Publish this campaign? It will be immediately visible to donors.\" Optional internal note for audit log. On confirm: status → LIVE, verifiedAt and verifiedById set, CampaignReviewLog entry created, campaignApproved email sent to campaigner.

Rejection Flow Rejection modal: \"Rejection Reason\" textarea (required, min 30 chars --- shown to campaigner), Internal Note (optional, admin-only). On confirm: status → REJECTED, rejectionReason set, resubmissionCount incremented, CampaignReviewLog entry created, campaignRejected email sent to campaigner.

---

**10.3 Admin Campaign Creator (Direct --- Bypasses Review Queue)**

Admins can also create campaigns directly without going through the user submission flow. This is a 5-step wizard identical to the campaigner submission wizard, with the following differences:

- Admins can set the urgency level directly.

- The final step shows \"Post Live\" (not \"Submit for Review\") --- publishing immediately.

- Admin-created campaigns are tagged source=ADMIN in the database.

**10.4 Withdrawal Management**

---

**Screen** **Specification**

---

Withdrawal Queue Table: Campaign name, Requested By, Amount, Date Requested, Available Balance, Milestone Status (if applicable), Status badge. Actions: Approve \| Reject. SUPER_ADMIN required for amounts above ₦500,000 (configurable).

Approve Flow Confirmation dialog showing campaign, beneficiary account (last 4 digits), amount. Initiates Paystack Transfer API. Stores transferRef. Status → DISBURSED on transfer.success webhook. Audit log entry created.

Reject Flow Rejection reason required (min 20 chars). Status → REJECTED. Requesting admin notified by email.

Audit Trail Every withdrawal state change logged in WithdrawalAuditLog: { withdrawalId, actorId, action, previousStatus, newStatus, notes, timestamp }. Immutable. Viewable by SUPER_ADMIN.

---

**11. Authentication & Security**

**11.1 Authentication Architecture**

The platform uses a JWT-based authentication system implemented in NestJS with a dual-token pattern (short-lived access tokens + long-lived refresh tokens). Next.js uses NextAuth.js (Auth.js) configured with a custom credentials provider that delegates to the NestJS API.

---

**Mechanism** **Specification**

---

Access Token JWT signed with HS256. Payload: { sub, email, role, isCampaigner, iat, exp }. Expiry: 15 minutes. Stored in memory (Zustand) --- never localStorage.

Refresh Token Opaque UUID in httpOnly, Secure, SameSite=Strict cookie. Expiry: 7 days for DONOR/CAMPAIGNER, 8 hours for ADMIN. Stored hashed in PostgreSQL (RefreshToken table).

JWT Blacklist On logout, the access token JTI is stored in Redis with TTL = remaining token lifetime. All protected endpoints check Redis blacklist before authorising.

Admin MFA (TOTP) Required for all ADMIN and SUPER_ADMIN accounts. TOTP using otpauth library. QR code generated during admin account setup (shown once). Login flow: password → MFA challenge → access granted. TOTP secret encrypted at rest with AES-256.

Session Invalidation SUPER_ADMIN can remotely invalidate all sessions for any admin. Implemented by deleting all RefreshToken records and adding a force-logout flag in Redis.

---

**11.2 Security Requirements**

---

**Requirement** **Implementation**

---

Rate Limiting NestJS ThrottlerGuard + Redis. Limits: Auth endpoints: 5 req/min per IP. Campaign submit: 3 per user per 24h. Donation initiate: 10 req/min per IP. Public API: 100 req/min per IP. Webhook endpoints: unlimited (verify signature instead).

Input Validation All API inputs validated via class-validator DTOs in NestJS. Shared Zod schemas in the validators package. ValidationPipe: whitelist: true, forbidNonWhitelisted: true.

SQL Injection Prisma ORM uses parameterised queries exclusively. No raw SQL strings in application code.

XSS Prevention Campaign story HTML sanitised with DOMPurify on server before storage and rendering. CSP headers set. Next.js React escapes JSX by default.

CORS Allowed origins: https://infaq.ng, https://www.infaq.ng, https://staging.infaq.ng. Credentials: true.

Webhook Security Paystack: HMAC-SHA512 on X-Paystack-Signature header. Stripe: stripe.webhooks.constructEvent. Both verified BEFORE any DB write.

Sensitive Data Encryption Admin MFA secrets: AES-256. Beneficiary bank account numbers: encrypted at rest. Donation IP addresses: restricted to SUPER_ADMIN only.

Campaign Documents Campaigner identity documents stored in a private Cloudinary bucket. Never exposed on public campaign pages. Admin access via signed URLs only.

HTTPS Only Strict-Transport-Security: max-age=31536000; includeSubDomains; preload. No HTTP fallback in production. TLS 1.2 minimum.

---

**12. Payment Integration**

**12.1 Paystack (Primary --- NGN)**

Paystack is the primary payment processor for all NGN transactions. It is the standard for Nigerian payment processing and supports card, bank transfer, USSD, and mobile money.

---

**🇳🇬 Paystack Integration Notes**

Use Paystack Inline JS (v2) for in-modal payment --- avoids redirect for a smoother UX.

For recurring giving: use Paystack Plans + Subscriptions API. Create a plan per campaign + frequency combination.

Paystack Transfer API is used for withdrawal disbursements. Validate account number using Paystack account number resolution API before saving bank details.

Test mode keys must be used in development and staging. Production keys only in production.

Webhook events to handle: charge.success, subscription.create, subscription.charge, transfer.success, transfer.failed.

---

**NGN Donation Flow**

---

1\. Frontend calls POST /api/v1/donations/initiate

Body: { campaignId, amountKobo, currency: \"NGN\", donorEmail, \... }

2\. NestJS creates PENDING donation record in DB

Generates unique reference: \"INF-{cuid()}\"

3\. NestJS calls Paystack Initialize Transaction API

POST https://api.paystack.co/transaction/initialize

{ email, amount (kobo), reference, metadata: { donationId, campaignId } }

4\. Paystack returns { authorization_url, access_code, reference }

NestJS returns { reference, accessCode } to frontend

5\. Frontend loads Paystack Popup with accessCode

User completes payment in modal

6\. On Paystack success callback: frontend calls

POST /api/v1/donations/verify/:reference

7\. NestJS calls Paystack Verify Transaction API (always verify server-side)

If status = \"success\": update donation to SUCCESSFUL

Enqueue receipt email job in BullMQ

Invalidate campaign stats cache in Redis

8\. Paystack also sends charge.success webhook (handled as idempotent backup)

---

**12.2 Stripe (International --- USD/GBP --- Phase 2)**

Stripe will handle all non-NGN transactions from diaspora donors in Phase 2. Stripe Payment Intents API for one-time donations. Stripe Subscriptions for recurring. Apple Pay and Google Pay are enabled via Payment Request Button.

**USD Donation Flow (Stripe --- Phase 2)**

---

1\. Frontend calls POST /api/v1/donations/initiate

Body: { campaignId, amountKobo (cents), currency: \"USD\", \... }

2\. NestJS creates PENDING donation record

3\. NestJS calls Stripe: stripe.paymentIntents.create({

amount, currency: \"usd\",

metadata: { donationId, campaignId, reference }

}) → Returns { clientSecret }

4\. Frontend mounts Stripe Elements with clientSecret

Displays: Card form + Apple Pay / Google Pay buttons

5\. stripe.confirmPayment() → on success:

Frontend calls POST /api/v1/donations/verify/:reference

6\. NestJS retrieves PaymentIntent from Stripe, verifies status = \"succeeded\"

Updates donation to SUCCESSFUL

7\. stripe.webhooks: payment_intent.succeeded also handled (idempotent backup)

---

**13. Email & Notification System**

All transactional emails are sent via Resend using React Email templates. Email sending is always asynchronous --- queued via BullMQ to prevent payment or submission flow latency. All emails include an unsubscribe footer link.

---

**Email Trigger** **Recipient** **Template Content** **Queue Priority**

---

Donation Receipt Donor \"Barakallahu feekum\" header. Donation summary (campaign, amount, date, reference). PDF receipt download link. Share prompt. Account creation CTA. HIGH --- within 30 seconds of payment

Campaign Submitted All Admins New campaign submitted for review. Campaigner name, title, cause type, goal amount. Link to review queue. HIGH --- within 60 seconds of submission

Campaign Under Review Campaigner \"Your campaign is being reviewed.\" Expected decision time: within 48 hours. NORMAL

Campaign Approved Campaigner \"Your campaign is now LIVE!\" Campaign URL, share links, tips for promotion. Barakallahu feekum. HIGH --- immediately on approval

Campaign Rejected Campaigner Rejection reason displayed prominently. Steps to resubmit. Link to edit campaign. HIGH --- immediately on rejection

Resubmission Received All Admins Campaigner has resubmitted after rejection. Prior rejection reason shown for context. Link to review queue. HIGH

Campaign Update Notification Opted-in Donors Campaign name and cover image. Update title and excerpt. \"Read the full update\" CTA. Unsubscribe link. NORMAL --- batched, within 5 minutes

Recurring Donation Confirmed Donor Confirms monthly Sadaqah Jariyah setup. Amount, campaign, frequency. Link to manage recurring giving. HIGH

Recurring Charge Notification Donor Triggered on each successful recurring charge. Mini receipt. Link to donation history. NORMAL

Email Verification New User Account activation link (expires 24h). HIGH --- blocks account activation

Password Reset User Time-limited reset link (expires 1h). Security note if not requested. HIGH

Withdrawal Requested Super Admin New withdrawal request. Campaign, amount, requester. Link to withdrawal queue. HIGH

Withdrawal Rejected Requesting Admin Rejection reason included. NORMAL

---

---

**📧 React Email Setup**

Use React Email (email.resend.com) for all email templates --- JSX-based templates are type-safe and preview in a browser during development.

Email templates live in packages/emails/ shared workspace. All templates receive typed props from \@infaq/types.

Test emails locally using \"npx react-email dev\" --- renders templates in browser without sending.

---

**14. Non-Functional Requirements**

---

**Requirement** **Specification** **Measurement**

---

Performance Campaign detail page FCP \< 1.5s. Time to Donate (homepage to thank you) \< 60 seconds on 4G. API response time for campaign detail \< 200ms (cached). Lighthouse CI in GitHub Actions. API response time in Sentry Performance.

Availability 99.9% uptime SLA. Payment flows must not be interrupted by background job failures. Graceful degradation: if Redis is down, fall back to DB reads. If email queue fails, log and retry --- do not block payment confirmation. Railway/Render uptime monitoring. Sentry alerts on P1 errors.

Scalability MVP target: 1,000 concurrent users, 500 donations/day. NestJS API must support horizontal scaling (stateless --- sessions in Redis). PostgreSQL connection pooling via PgBouncer. Load test with k6 before launch. Baseline: 100 concurrent users.

Accessibility WCAG 2.1 AA compliance for all donor-facing and campaigner-facing screens. Donation modal fully keyboard navigable. All images have alt text. Colour contrast ratio ≥ 4.5:1. axe DevTools in CI. Manual keyboard testing before launch.

SEO All campaign pages server-rendered with dynamic OG meta tags. Canonical URLs. XML sitemap auto-generated. Structured data (schema.org/DonateAction) on campaign pages. Google Search Console. Lighthouse SEO score ≥ 90.

Mobile Responsiveness All donor-facing and campaigner-facing screens fully responsive. Donation modal optimised for mobile (full-screen bottom sheet on mobile, centred dialog on desktop). WhatsApp sharing is primary mobile CTA. Test on: iPhone 12, Samsung Galaxy S21, low-end Android (360px wide).

Data Retention & Privacy NDPR (Nigeria Data Protection Regulation) compliant. Cookie consent banner. Donor email used only for receipt/updates --- never sold or shared. Anonymous donation data never linked back to donor. Campaigner documents stored in private storage only. Legal review before launch. NDPR compliance checklist.

---

**15. DevOps, Infrastructure & Deployment**

**15.1 Local Development Setup**

---

\# Prerequisites: Node 20+, Docker, pnpm

\# 1. Clone and install

git clone git@github.com:infaq-ng/platform.git

cd platform

pnpm install

\# 2. Start infrastructure (Postgres + Redis via Docker Compose)

docker-compose up -d

\# 3. Set up environment variables

cp apps/api/.env.example apps/api/.env.local

cp apps/web/.env.example apps/web/.env.local

\# Fill in: DATABASE_URL, REDIS_URL, PAYSTACK_SECRET_KEY (test)

\# 4. Run database migrations

pnpm \--filter api prisma migrate dev

pnpm \--filter api prisma db seed \# seeds admin user + sample campaigns

\# 5. Start all apps in parallel

pnpm dev \# Turborepo runs all apps concurrently

\# Access:

\# Web: http://localhost:3000

\# API: http://localhost:3001

\# Swagger: http://localhost:3001/api/docs

---

**15.2 CI/CD Pipeline (GitHub Actions)**

---

**Stage** **Steps & Rules**

---

PR Validation Triggered on every PR. Steps: (1) pnpm install, (2) TypeScript type check for all apps + packages, (3) ESLint, (4) Prettier format check, (5) Unit tests (Vitest), (6) Build check. PR cannot be merged if any step fails.

Staging Deploy Triggered on merge to develop. All PR validation steps + (7) Prisma migrate deploy (staging DB), (8) Deploy Next.js to Vercel preview URL, (9) Deploy NestJS to Railway staging, (10) Smoke tests (Playwright: homepage load, donation flow, campaign submission).

Production Deploy Triggered on merge to main. Manual approval required. All staging steps + (11) Prisma migrate deploy (prod DB), (12) Deploy to production. Rollback: git revert + redeploy.

---

**15.3 Environment Variables Reference**

---

\# apps/api/.env

DATABASE_URL=postgresql://user:pass@host:5432/infaq

REDIS_URL=redis://host:6379

JWT_SECRET=\<256-bit random secret\>

JWT_REFRESH_SECRET=\<different 256-bit random secret\>

PAYSTACK_SECRET_KEY=sk_live_xxx \# sk_test_xxx for dev/staging

PAYSTACK_WEBHOOK_SECRET=xxxxx

STRIPE_SECRET_KEY=sk_live_xxx \# Phase 2

STRIPE_WEBHOOK_SECRET=whsec_xxx \# Phase 2

CLOUDINARY_URL=cloudinary://api_key:api_secret@cloud_name

RESEND_API_KEY=re_xxxxx

ENCRYPTION_KEY=\<32-byte hex for AES-256\> \# for MFA secrets, bank details

ADMIN_WITHDRAWAL_THRESHOLD_KOBO=50000000 \# ₦500,000 --- requires SUPER_ADMIN

MAX_CAMPAIGN_RESUBMISSIONS=3 \# max rejections before archive

CAMPAIGN_REVIEW_SLA_HOURS=48 \# target review turnaround

APP_URL=https://infaq.ng

API_URL=https://api.infaq.ng

\# apps/web/.env

NEXTAUTH_SECRET=\<random secret\>

NEXTAUTH_URL=https://infaq.ng

NEXT_PUBLIC_API_URL=https://api.infaq.ng

NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY=pk_live_xxx

NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=infaq

---

**16. Testing Strategy**

---

**Test Type** **Scope & Tools** **Coverage Target**

---

Unit Tests NestJS services: donation fee calculation, campaign status transition logic, withdrawal eligibility checks, verification checklist validation. Tool: Vitest. Mock Prisma with vitest-mock-extended. 80%+ for payment calculation and business logic services.

Integration Tests NestJS API endpoints against a test PostgreSQL database. Tool: Supertest + Vitest. Test DB: separate infaq_test database, seeded before each suite, rolled back after. All critical API endpoints: donate, verify, campaign submit, admin approve/reject, withdrawal.

End-to-End Tests Critical user flows only. Tool: Playwright. Flows: (1) Homepage → Campaign → Donate → Thank You (Paystack test mode). (2) Campaigner: Register → Submit Campaign → Status Page. (3) Admin Login (mock MFA) → Review Queue → Approve Campaign. (4) Donor account: login → history → pause recurring. 4 critical flows must pass before each production deploy.

Payment Testing Paystack test cards: 4084084084084081 (success), 4084080000000409 (failure). Test recurring via Paystack dashboard in test mode. Test webhooks via Paystack CLI or ngrok. All payment paths: success, failure, refund, webhook.

Accessibility Tests axe-playwright for automated WCAG checks on donor-facing and campaigner-facing pages. Manual keyboard navigation test of donation modal and campaign wizard before each release. Zero critical axe violations on homepage, campaign detail, donation modal, campaign submission wizard.

---

**17. Sprint Plan --- Phase 1 (14 Weeks)**

Sprint duration: 2 weeks. Team assumed: 2 full-stack developers + 1 UI/designer. Sprints are ordered by dependency --- infrastructure first, payments last. The user-submitted campaign model is built in Sprints 3a and 3b, with the donor-facing UI and payments following.

---

**Sprint** **Focus** **Deliverables** **Weeks**

---

S1 Foundation Turborepo setup. Docker Compose (Postgres + Redis). Prisma schema (full, including CampaignReviewLog). NestJS scaffold with all modules. Next.js scaffold with Tailwind + shadcn/ui. GitHub Actions CI pipeline. Paystack API prototype (no UI). W1--2

S2 Auth System NestJS Auth module (register, login, refresh, logout, JWT blacklist). isCampaigner flag on User. MFA setup + TOTP for admins. NextAuth.js custom provider. Admin login with MFA flow. Donor and campaigner registration/login pages. W3--4

S3a Campaign Submission Campaigner 5-step wizard UI (/my-campaigns/new). Campaign CRUD endpoints. Cloudinary upload integration. Submit-for-review endpoint (DRAFT → PENDING_REVIEW). Campaigner dashboard (/my-campaigns). Campaign status polling. W5--6

S3b Admin Verification Admin review queue (/admin/campaigns/review-queue). Campaign review detail page with verification checklist. Approve and reject endpoints with CampaignReviewLog. All campaign-related notification emails (submitted, under review, approved, rejected). W7--8

S4 Public Donor UI Homepage (hero, giving type filter, campaign grid, trust band, causes, success stories). Campaign detail page (header, stats, story/updates tabs, donation feed). Cause category pages. Shariah Policy page. Only LIVE campaigns visible publicly. W9--10

S5 Donation Flow Paystack integration (initiate, verify, webhook). Donation modal (4 steps, all states). Recurring plan creation (Paystack Plans). BullMQ job queues. Receipt email (React Email template). Stripe scaffolded but not activated (Phase 2 ready). W11--12

S6 Finishes & Launch Prep Admin direct campaign creator (bypasses queue). Withdrawal management UI + API (queue, approve, reject, audit trail). Donor account dashboard. Campaign updates system. Social sharing panel. Rate limiting. Sentry integration. Playwright E2E tests. Staging deploy + QA sign-off. W13--14

---

---

**⚠️ Sprint Risk Flags**

S3b (Admin Verification) has no prior reference implementation --- allocate buffer time for the checklist UI and state machine service logic.

S3a and S3b are tightly coupled. Stub the review endpoints early in S3a so the campaigner wizard can be fully tested.

The CampaignReviewLog immutability guarantee must be decided in S1: DB-level constraint vs NestJS service enforcement.

S5 (Payments) is the highest-risk sprint. Prototype the Paystack API call in S1 to surface any account or documentation issues early.

Admin MFA (S2) requires a lock-out recovery flow before S3b --- admins must not be able to lock themselves out when approving campaigns.

---

**18. Open Questions & Engineering Decisions**

The following decisions must be resolved before or during Sprint 1. They are flagged here to prompt discussion before engineering begins.

---

**\#** **Question** **Options** **Recommended**

---

1 Platform fee model: what % does infaq.ng charge per donation? \(a\) 0% + voluntary tip (LaunchGood model). (b) Fixed 1.5--3% from donation. (c) Donor covers fee opt-in. Hybrid: 0% platform fee + donor covers payment processing (Paystack 1.5% + ₦100, capped ₦2,000).

2 Who is the Shariah reviewer for Zakat-eligible campaign verification? \(a\) Internal admin team only. (b) Named Islamic scholar signs off. (c) Reference to established body (e.g. NSCIA). Internal for MVP with clear disclaimer. Formalise with a named scholar in Phase 2.

3 Should campaigners be able to post updates to their own LIVE campaigns? \(a\) Admin-only updates. (b) Campaigner submits update, admin approves before publishing. (c) Campaigner posts directly. Option (b) for MVP --- gives campaigners a voice while preventing abuse.

4 What is the admin review SLA communicated to campaigners? \(a\) 24 hours. (b) 48 hours. (c) 5 business days. 48 hours at launch. Move to 24 hours as admin team scales.

5 Should campaigners see the admin\'s internal note or only the public rejection reason? \(a\) Only the public rejection reason. (b) Both public reason and internal note. Only the public rejection reason. Internal notes are admin-only to prevent gaming.

6 How many supporting documents must a campaigner upload (minimum)? \(a\) Min 1 document. (b) Min 2 documents (ID + supporting evidence). (c) No minimum --- admin decides. Min 1 document with guidance labels. Admin can request more during review.

7 Is there a minimum and maximum donation amount? Paystack minimum: ₦100. Recommended max: ₦1,000,000 per transaction (configurable). Larger amounts require admin review. Min: ₦500. Max: ₦1,000,000. Configurable via env var.

8 Hosting: Railway vs Render for NestJS API? Railway: better DX, simpler config, \~\$5--20/month. Render: free tier available, good documentation. Railway --- better DX, start with Starter plan.

9 Rich text editor for campaign stories: Tiptap vs Quill vs Lexical? Tiptap (React-first, extensible). Quill (older, less TS support). Lexical (Meta, newer, powerful). Tiptap --- best Next.js + TypeScript integration.

10 Admin MFA: TOTP app only, or also SMS OTP? \(a\) TOTP only (Google Authenticator). (b) TOTP + Termii/Twilio SMS OTP (adds cost + complexity). TOTP only for MVP --- simpler, more secure, no per-SMS cost.

---

---

**📋 Next Steps to Unblock Engineering**

1\. Resolve Questions 1, 2, and 3 before Sprint 1 kickoff --- they affect architecture, legal review, and the campaign wizard flow.

2\. Create a Paystack business account and complete verification (can take 2--5 business days in Nigeria).

3\. Register the infaq.ng domain and set up DNS (Cloudflare recommended). Configure HTTPS.

4\. Set up GitHub organisation, repository, and team access controls before Sprint 1.

5\. Set up Railway account and provision staging Postgres + Redis before Sprint 1 ends.

6\. Agree on naming conventions (file naming, API naming, Git branch strategy) before first PR.

7\. Define the final verification checklist items (Section 10.2) with the admin team before Sprint 3b.

8\. Draft campaignApproved and campaignRejected email templates with the product team before Sprint 3b.

---
