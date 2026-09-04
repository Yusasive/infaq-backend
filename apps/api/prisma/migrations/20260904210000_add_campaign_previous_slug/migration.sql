-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "previousSlug" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_previousSlug_key" ON "Campaign"("previousSlug");
