import { describe, it, expect } from 'vitest';
import { encrypt, decrypt, hashSHA256, generateSecureToken } from '../crypto.util';

const TEST_KEY = '0'.repeat(64); // 32-byte hex key for testing

describe('encrypt / decrypt', () => {
  it('encrypts and decrypts a string correctly', () => {
    const plaintext = 'sensitive-bank-account-0123456789';
    const ciphertext = encrypt(plaintext, TEST_KEY);
    expect(ciphertext).not.toBe(plaintext);
    expect(decrypt(ciphertext, TEST_KEY)).toBe(plaintext);
  });

  it('produces different ciphertexts for the same input (random IV)', () => {
    const plaintext = 'same-input';
    const ct1 = encrypt(plaintext, TEST_KEY);
    const ct2 = encrypt(plaintext, TEST_KEY);
    expect(ct1).not.toBe(ct2);
    expect(decrypt(ct1, TEST_KEY)).toBe(plaintext);
    expect(decrypt(ct2, TEST_KEY)).toBe(plaintext);
  });
});

describe('hashSHA256', () => {
  it('produces a consistent 64-char hex hash', () => {
    const hash = hashSHA256('refresh-token-value');
    expect(hash).toHaveLength(64);
    expect(hashSHA256('refresh-token-value')).toBe(hash);
  });

  it('produces different hashes for different inputs', () => {
    expect(hashSHA256('token-a')).not.toBe(hashSHA256('token-b'));
  });
});

describe('generateSecureToken', () => {
  it('generates a 64-char hex token by default', () => {
    const token = generateSecureToken();
    expect(token).toHaveLength(64);
  });

  it('generates unique tokens', () => {
    expect(generateSecureToken()).not.toBe(generateSecureToken());
  });
});
