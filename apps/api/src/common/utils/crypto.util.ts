import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
  CipherGCM,
  DecipherGCM,
} from 'crypto';

// GCM: authenticated encryption — detects ciphertext tampering at decryption time.
// CBC: kept only as a fallback for migrating existing secrets written before this change.
const ALGORITHM_GCM = 'aes-256-gcm';
const ALGORITHM_CBC = 'aes-256-cbc';
const GCM_IV_LENGTH = 12; // 96-bit IV is the GCM spec recommendation

function getKey(encryptionKey: string): Buffer {
  return Buffer.from(encryptionKey, 'hex');
}

// Ciphertext format: "gcm:<iv_hex>:<authtag_hex>:<encrypted_hex>"
export function encrypt(plaintext: string, encryptionKey: string): string {
  const key = getKey(encryptionKey);
  const iv = randomBytes(GCM_IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM_GCM, key, iv) as CipherGCM;
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `gcm:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decrypt(ciphertext: string, encryptionKey: string): string {
  const key = getKey(encryptionKey);

  if (ciphertext.startsWith('gcm:')) {
    const [, ivHex, tagHex, encryptedHex] = ciphertext.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const encrypted = Buffer.from(encryptedHex, 'hex');
    const decipher = createDecipheriv(ALGORITHM_GCM, key, iv) as DecipherGCM;
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }

  // Legacy CBC path — handles secrets encrypted before the GCM migration
  const [ivHex, encryptedHex] = ciphertext.split(':');
  const iv = Buffer.from(ivHex, 'hex');
  const encrypted = Buffer.from(encryptedHex, 'hex');
  const decipher = createDecipheriv(ALGORITHM_CBC, key, iv);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

// Call this wherever an encrypted value is read from the database.
// Returns the plaintext and, if the ciphertext was CBC-encoded, a re-encrypted
// GCM ciphertext to persist back — completing the migration lazily on first use.
export function migrateEncryption(
  ciphertext: string,
  encryptionKey: string,
): { plaintext: string; newCiphertext: string | null } {
  if (ciphertext.startsWith('gcm:')) {
    return { plaintext: decrypt(ciphertext, encryptionKey), newCiphertext: null };
  }
  const plaintext = decrypt(ciphertext, encryptionKey);
  const newCiphertext = encrypt(plaintext, encryptionKey);
  return { plaintext, newCiphertext };
}

export function hashSHA256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function generateSecureToken(bytes = 32): string {
  return randomBytes(bytes).toString('hex');
}
