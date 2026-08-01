-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN     "donationAccountNumber" TEXT,
ADD COLUMN     "donationAccountBank" TEXT,
ADD COLUMN     "donationAccountName" TEXT,
ADD COLUMN     "donationAccountCustomerCode" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_donationAccountCustomerCode_key" ON "Campaign"("donationAccountCustomerCode");
