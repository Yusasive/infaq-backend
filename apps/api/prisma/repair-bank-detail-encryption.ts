/**
 * One-time repair: re-encrypts CampaignBankDetail rows whose accountNumber is stored in
 * plaintext (or otherwise undecryptable format) — e.g. rows written by prisma/seed.ts before
 * it was fixed to call encrypt() on write. Only touches rows already confirmed to hold
 * legitimate migrated account numbers, not corrupted data.
 *
 * Defaults to dry-run — prints exactly what would change without writing anything.
 * Pass --confirm to actually apply the fix.
 * Scoped to LIVE, non-deleted campaigns by default — pass --all to include every status.
 *
 * Usage:
 *   pnpm --filter @infaq/api repair:bank-detail-encryption
 *   pnpm --filter @infaq/api repair:bank-detail-encryption -- --confirm
 */

import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import { PrismaClient, CampaignStatus } from '@prisma/client';
import { encrypt } from '../src/common/utils/crypto.util';

const prisma = new PrismaClient();
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY;

const args = process.argv.slice(2);
const confirm = args.includes('--confirm');
const allStatuses = args.includes('--all');

type Format = 'gcm' | 'legacy-cbc' | 'INVALID';

function classify(ciphertext: string): Format {
  if (ciphertext.startsWith('gcm:')) {
    const parts = ciphertext.split(':');
    const [, ivHex, tagHex, encryptedHex] = parts;
    return parts.length === 4 && ivHex && tagHex && encryptedHex ? 'gcm' : 'INVALID';
  }
  const parts = ciphertext.split(':');
  const [ivHex, encryptedHex] = parts;
  const isHex = (s: string | undefined) => !!s && /^[0-9a-fA-F]+$/.test(s);
  return parts.length === 2 && isHex(ivHex) && isHex(encryptedHex) ? 'legacy-cbc' : 'INVALID';
}

function mask(value: string): string {
  if (value.length <= 4) return '*'.repeat(value.length);
  return `${value.slice(0, 2)}${'*'.repeat(value.length - 4)}${value.slice(-2)}`;
}

async function main() {
  if (!ENCRYPTION_KEY) {
    console.error('ENCRYPTION_KEY env var is required.');
    process.exit(1);
  }

  const rows = await prisma.campaignBankDetail.findMany({
    include: { campaign: { select: { id: true, title: true, status: true, deletedAt: true } } },
  });

  const targets = rows.filter((row) => {
    if (classify(row.accountNumber) !== 'INVALID') return false;
    if (allStatuses) return true;
    return row.campaign.status === CampaignStatus.LIVE && !row.campaign.deletedAt;
  });

  if (!targets.length) {
    console.log('No matching rows to repair.');
    await prisma.$disconnect();
    return;
  }

  console.log(`${confirm ? 'Repairing' : '[DRY RUN] Would repair'} ${targets.length} row(s):\n`);

  for (const row of targets) {
    console.log(
      `  campaign=${row.campaign.id} "${row.campaign.title}" status=${row.campaign.status} ` +
        `bankDetail=${row.id} accountNumber(masked)=${mask(row.accountNumber)}`,
    );
    if (confirm) {
      const reEncrypted = encrypt(row.accountNumber, ENCRYPTION_KEY as string);
      await prisma.campaignBankDetail.update({
        where: { id: row.id },
        data: { accountNumber: reEncrypted },
      });
    }
  }

  console.log(
    confirm
      ? '\nDone — all listed rows re-encrypted in place.'
      : '\nDry run only, nothing was changed. Re-run with --confirm to apply.',
  );

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
