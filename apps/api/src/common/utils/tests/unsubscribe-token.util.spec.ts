import { describe, it, expect } from 'vitest';
import {
  buildUnsubscribeUrl,
  createUnsubscribeToken,
  verifyUnsubscribeToken,
} from '../unsubscribe-token.util';

describe('unsubscribe-token.util', () => {
  const secret = 'test-signing-secret-123';

  it('creates and verifies a normalized email token', () => {
    const token = createUnsubscribeToken('  Donor@Example.COM ', secret);
    expect(verifyUnsubscribeToken(token, secret)).toBe('donor@example.com');
  });

  it('rejects tokens signed with a different secret or tampered payloads', () => {
    const token = createUnsubscribeToken('donor@example.com', secret);
    expect(verifyUnsubscribeToken(token, 'wrong-secret')).toBeNull();
    expect(verifyUnsubscribeToken(`${token}x`, secret)).toBeNull();
    expect(verifyUnsubscribeToken('not-a-valid-token', secret)).toBeNull();
  });

  it('builds an absolute unsubscribe URL containing a verifiable token', () => {
    const url = buildUnsubscribeUrl('https://api.infaq.ng/', 'guest@infaq.ng', secret);
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://api.infaq.ng');
    expect(parsed.pathname).toBe('/api/v1/notifications/unsubscribe');
    const token = parsed.searchParams.get('token') ?? '';
    expect(verifyUnsubscribeToken(token, secret)).toBe('guest@infaq.ng');
  });
});
