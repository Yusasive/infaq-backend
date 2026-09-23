-- AlterEnum
BEGIN;
CREATE TYPE "NotificationType_new" AS ENUM ('DONATION_RECEIVED', 'CAMPAIGN_APPROVED', 'CAMPAIGN_REJECTED', 'WITHDRAWAL_APPROVED', 'WITHDRAWAL_REJECTED', 'KYC_APPROVED', 'KYC_DECLINED', 'CAMPAIGN_UPDATE', 'SYSTEM');
ALTER TABLE "Notification" ALTER COLUMN "type" TYPE "NotificationType_new" USING ("type"::text::"NotificationType_new");
ALTER TYPE "NotificationType" RENAME TO "NotificationType_old";
ALTER TYPE "NotificationType_new" RENAME TO "NotificationType";
DROP TYPE "NotificationType_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "OrganizationKycSubmission" DROP CONSTRAINT "OrganizationKycSubmission_campaignId_fkey";

-- DropForeignKey
ALTER TABLE "OrganizationKycSubmission" DROP CONSTRAINT "OrganizationKycSubmission_reviewedById_fkey";

-- DropTable
DROP TABLE "OrganizationKycSubmission";

