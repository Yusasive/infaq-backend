-- AlterTable
ALTER TABLE "RecurringPlan" ADD COLUMN     "pausedByCampaign" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "RecurringPlan_campaignId_idx" ON "RecurringPlan"("campaignId");
