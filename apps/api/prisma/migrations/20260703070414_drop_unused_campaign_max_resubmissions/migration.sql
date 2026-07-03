-- Drop Campaign.maxResubmissions: this column was never read anywhere in the
-- application (campaigns.service.ts and campaign-verification.service.ts both
-- derive the resubmission cap from the MAX_CAMPAIGN_RESUBMISSIONS config value
-- instead), so every row silently carried its unused default (3). Removing it
-- to stop it from misleading future readers into thinking it's a live,
-- per-campaign override.
ALTER TABLE "Campaign" DROP COLUMN "maxResubmissions";
