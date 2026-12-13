-- AlterEnum
ALTER TYPE "AdminMessageAudience" ADD VALUE IF NOT EXISTS 'CAMPAIGN_DONORS';

-- AlterTable: Campaign discovery & persistent share counter (INF-201)
ALTER TABLE "Campaign"
ADD COLUMN "isFeatured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "shareCount" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: AdminMessage campaign targeting + HTML/CTA support (INF-206)
ALTER TABLE "AdminMessage"
ADD COLUMN "isHtml" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "ctaLabel" TEXT,
ADD COLUMN "ctaUrl" TEXT,
ADD COLUMN "campaignId" TEXT;

-- CreateIndex
CREATE INDEX "Campaign_isFeatured_idx" ON "Campaign"("isFeatured");
CREATE INDEX "Campaign_search_idx" ON "Campaign" USING GIN (
  to_tsvector('english', coalesce("title", '') || ' ' || coalesce("tagline", '') || ' ' || coalesce("location", ''))
);
CREATE INDEX "AdminMessage_campaignId_idx" ON "AdminMessage"("campaignId");

-- AlterTable: guard against duplicate completion emails on reopened campaigns (INF-207)
ALTER TABLE "Campaign"
ADD COLUMN "completionNotifiedAt" TIMESTAMP(3);

-- CreateTable: EmailSuppression for one-click guest & donor unsubscribes (INF-206)
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT 'UNSUBSCRIBED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailSuppression_email_key" ON "EmailSuppression"("email");
CREATE INDEX "EmailSuppression_email_idx" ON "EmailSuppression"("email");
