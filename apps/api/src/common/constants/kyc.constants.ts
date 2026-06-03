// ── KYC tier limits ───────────────────────────────────────────────────────────
// All amounts in kobo (1 NGN = 100 kobo).

/** Maximum campaign goalAmountKobo per tier. null = no cap. */
export const KYC_GOAL_CAP_KOBO: Record<string, bigint | null> = {
  UNVERIFIED: 50_000_000n, // ₦500,000
  BASIC: 500_000_000n, // ₦5,000,000
  VERIFIED: null, // unlimited
};

/** Maximum total withdrawal amount per calendar month per tier. */
export const KYC_MONTHLY_WITHDRAWAL_KOBO: Record<string, bigint> = {
  UNVERIFIED: 0n,
  BASIC: 200_000_000n, // ₦2,000,000
  VERIFIED: 1_000_000_000n, // ₦10,000,000
};

export const MAX_KYC_RESUBMISSIONS = 3;
