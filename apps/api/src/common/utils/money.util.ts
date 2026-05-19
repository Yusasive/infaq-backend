/**
 * All monetary amounts are stored as BigInt in kobo (smallest unit).
 * Formatting and division happen exclusively in the display/API layer.
 */

export function calculatePaystackFee(amountKobo: bigint): bigint {
  // Paystack fee: 1.5% + ₦100, capped at ₦2,000
  const percentageFee = (amountKobo * 15n) / 1000n; // 1.5%
  const flatFee = 10000n; // ₦100 in kobo
  const cap = 200000n; // ₦2,000 in kobo

  const total = percentageFee + flatFee;
  return total > cap ? cap : total;
}

export function calculateNetAmount(
  amountKobo: bigint,
  coverFee: boolean,
): {
  netAmountKobo: bigint;
  feeCoveredKobo: bigint;
  totalChargedKobo: bigint;
} {
  const fee = calculatePaystackFee(amountKobo);

  if (coverFee) {
    return {
      netAmountKobo: amountKobo,
      feeCoveredKobo: fee,
      totalChargedKobo: amountKobo + fee,
    };
  }

  return {
    netAmountKobo: amountKobo - fee,
    feeCoveredKobo: 0n,
    totalChargedKobo: amountKobo,
  };
}

export function koboParsed(value: number | string): bigint {
  return BigInt(Math.round(Number(value)));
}

export function formatKoboToNaira(kobo: bigint | number): string {
  const amount = typeof kobo === 'bigint' ? Number(kobo) : kobo;
  return (amount / 100).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
