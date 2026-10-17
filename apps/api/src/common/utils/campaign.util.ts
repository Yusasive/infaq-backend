import { CampaignStatus } from '@prisma/client';

// A campaign takes donations only while LIVE and before its end date. The daily completion
// job flips expired campaigns to COMPLETED, but only once a day — this closes the gap.
export function isCampaignAcceptingDonations(campaign: {
  status: CampaignStatus;
  endDate: Date | null;
}): boolean {
  return (
    campaign.status === CampaignStatus.LIVE &&
    (!campaign.endDate || campaign.endDate.getTime() > Date.now())
  );
}
