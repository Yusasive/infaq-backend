import { describe, it, expect } from 'vitest';
import { calculatePaystackFee, calculateNetAmount } from '../money.util';

describe('calculatePaystackFee', () => {
  it('calculates fee for a standard donation (1.5% + ₦100)', () => {
    // ₦5,000 = 500,000 kobo
    // fee = 1.5% of 500,000 + 10,000 = 7,500 + 10,000 = 17,500 kobo
    expect(calculatePaystackFee(500000n)).toBe(17500n);
  });

  it('caps fee at ₦2,000 (200,000 kobo) for large donations', () => {
    // ₦200,000 = 20,000,000 kobo
    // uncapped fee = 1.5% * 20,000,000 + 10,000 = 300,000 + 10,000 = 310,000 — capped at 200,000
    expect(calculatePaystackFee(20000000n)).toBe(200000n);
  });

  it('applies fee correctly for minimum donation (₦500 = 50,000 kobo)', () => {
    // 1.5% of 50,000 = 750, + 10,000 = 10,750
    expect(calculatePaystackFee(50000n)).toBe(10750n);
  });
});

describe('calculateNetAmount', () => {
  it('when donor covers fee: netAmount = donation, totalCharged = donation + fee', () => {
    const result = calculateNetAmount(500000n, true);
    expect(result.netAmountKobo).toBe(500000n);
    expect(result.feeCoveredKobo).toBe(17500n);
    expect(result.totalChargedKobo).toBe(517500n);
  });

  it('when donor does not cover fee: totalCharged = donation, net = donation - fee', () => {
    const result = calculateNetAmount(500000n, false);
    expect(result.netAmountKobo).toBe(482500n);
    expect(result.feeCoveredKobo).toBe(0n);
    expect(result.totalChargedKobo).toBe(500000n);
  });

  it('fee is capped for large amounts when covering fee', () => {
    const result = calculateNetAmount(20000000n, true);
    expect(result.feeCoveredKobo).toBe(200000n);
    expect(result.totalChargedKobo).toBe(20200000n);
  });
});
