import { createHmac, timingSafeEqual } from 'crypto';

const PURPOSE = 'infaq-email-unsubscribe-v1';

/**
 * Generates a stateless, HMAC-SHA256 signed token for one-click email unsubscribe.
 * Works for both registered users and guest donors without requiring login.
 */
export function createUnsubscribeToken(email: string, secret: string): string {
  const normalized = email.trim().toLowerCase();
  const payload = Buffer.from(normalized, 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(`${PURPOSE}:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

/**
 * Verifies an unsubscribe token and returns the normalized email address,
 * or null if malformed or tampered with.
 */
export function verifyUnsubscribeToken(token: string, secret: string): string | null {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expected = createHmac('sha256', secret).update(`${PURPOSE}:${payload}`).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const email = Buffer.from(payload, 'base64url').toString('utf8').trim().toLowerCase();
    return email.includes('@') ? email : null;
  } catch {
    return null;
  }
}

export function buildUnsubscribeUrl(apiUrl: string, email: string, secret: string): string {
  const base = apiUrl.replace(/\/$/, '');
  const token = createUnsubscribeToken(email, secret);
  return `${base}/api/v1/notifications/unsubscribe?token=${encodeURIComponent(token)}`;
}
