-- CreateEnum
CREATE TYPE "RamadanSeasonStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- AlterTable: immutable per-donation Ramadan season attribution
ALTER TABLE "Donation" ADD COLUMN "ramadanSeasonId" TEXT;

-- CreateTable: RamadanSeason
CREATE TABLE "RamadanSeason" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "goalAmountKobo" BIGINT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "status" "RamadanSeasonStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RamadanSeason_pkey" PRIMARY KEY ("id")
);

-- CreateTable: RamadanCampaignType (admin-managed card badges, e.g. Ramadan Waqf, Iftar)
CREATE TABLE "RamadanCampaignType" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RamadanCampaignType_pkey" PRIMARY KEY ("id")
);

-- CreateTable: RamadanSeasonCampaign (campaign assignment + display order + badge)
CREATE TABLE "RamadanSeasonCampaign" (
    "id" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "campaignTypeId" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RamadanSeasonCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable: RamadanWebinar (optional webinar events, separate from campaigns/donations)
CREATE TABLE "RamadanWebinar" (
    "id" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3),
    "speakers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "attendanceUrl" TEXT NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT true,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RamadanWebinar_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RamadanSeason_year_key" ON "RamadanSeason"("year");
CREATE UNIQUE INDEX "RamadanSeason_slug_key" ON "RamadanSeason"("slug");
CREATE INDEX "RamadanSeason_status_idx" ON "RamadanSeason"("status");
CREATE INDEX "RamadanSeason_year_idx" ON "RamadanSeason"("year");

CREATE UNIQUE INDEX "RamadanCampaignType_name_key" ON "RamadanCampaignType"("name");
CREATE UNIQUE INDEX "RamadanCampaignType_slug_key" ON "RamadanCampaignType"("slug");

CREATE UNIQUE INDEX "RamadanSeasonCampaign_seasonId_campaignId_key" ON "RamadanSeasonCampaign"("seasonId", "campaignId");
CREATE INDEX "RamadanSeasonCampaign_seasonId_displayOrder_idx" ON "RamadanSeasonCampaign"("seasonId", "displayOrder");
CREATE INDEX "RamadanSeasonCampaign_campaignId_idx" ON "RamadanSeasonCampaign"("campaignId");

CREATE INDEX "RamadanWebinar_seasonId_scheduledAt_idx" ON "RamadanWebinar"("seasonId", "scheduledAt");

CREATE INDEX "Donation_ramadanSeasonId_idx" ON "Donation"("ramadanSeasonId");

-- AddForeignKey
ALTER TABLE "Donation" ADD CONSTRAINT "Donation_ramadanSeasonId_fkey" FOREIGN KEY ("ramadanSeasonId") REFERENCES "RamadanSeason"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "RamadanSeasonCampaign" ADD CONSTRAINT "RamadanSeasonCampaign_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "RamadanSeason"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RamadanSeasonCampaign" ADD CONSTRAINT "RamadanSeasonCampaign_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RamadanSeasonCampaign" ADD CONSTRAINT "RamadanSeasonCampaign_campaignTypeId_fkey" FOREIGN KEY ("campaignTypeId") REFERENCES "RamadanCampaignType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "RamadanWebinar" ADD CONSTRAINT "RamadanWebinar_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "RamadanSeason"("id") ON DELETE CASCADE ON UPDATE CASCADE;
