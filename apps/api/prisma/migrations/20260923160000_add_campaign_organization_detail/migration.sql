-- CreateEnum
CREATE TYPE "OrganizationType" AS ENUM ('NGO', 'MOSQUE_ISLAMIC_CENTER', 'COMPANY', 'OTHER');

-- CreateTable
CREATE TABLE "CampaignOrganizationDetail" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "organizationName" TEXT NOT NULL,
    "organizationType" "OrganizationType" NOT NULL,
    "registrationNumber" TEXT NOT NULL,
    "registrationDocumentUrl" TEXT NOT NULL,
    "contactPersonName" TEXT NOT NULL,
    "contactPersonPhone" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignOrganizationDetail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CampaignOrganizationDetail_campaignId_key" ON "CampaignOrganizationDetail"("campaignId");

-- AddForeignKey
ALTER TABLE "CampaignOrganizationDetail" ADD CONSTRAINT "CampaignOrganizationDetail_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

