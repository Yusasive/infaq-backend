/**
 * Read-only diagnostic: finds CampaignBankDetail rows whose accountNumber is not in a
 * decryptable format (neither the current "gcm:iv:tag:ciphertext" format nor the legacy
 * "iv:ciphertext" CBC format). These are almost always plaintext account numbers written by
 * a path that skipped encrypt() — e.g. prisma/seed.ts before it was fixed to encrypt on write.
 *
 * Makes no writes. Safe to run against production at any time.
 *
 * Usage:
 *   pnpm --filter @infaq/api check:bank-detail-encryption
 */

import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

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
  const rows = await prisma.campaignBankDetail.findMany({
    include: { campaign: { select: { id: true, title: true, status: true, deletedAt: true } } },
  });

  const counts: Record<Format, number> = { gcm: 0, 'legacy-cbc': 0, INVALID: 0 };
  const invalid: typeof rows = [];

  for (const row of rows) {
    const format = classify(row.accountNumber);
    counts[format]++;
    if (format === 'INVALID') invalid.push(row);
  }

  console.log(`\nScanned ${rows.length} CampaignBankDetail row(s):`);
  console.log(`  gcm (current format):        ${counts.gcm}`);
  console.log(`  legacy-cbc (old, decryptable): ${counts['legacy-cbc']}`);
  console.log(`  INVALID (undecryptable):      ${counts.INVALID}`);

  if (invalid.length) {
    console.log(
      `\nAffected rows (accountNumber is not encrypted — reprovision/withdrawal will 400/500 on these):`,
    );
    for (const row of invalid) {
      console.log(
        `  campaign=${row.campaign.id} "${row.campaign.title}" ` +
          `status=${row.campaign.status}${row.campaign.deletedAt ? ' (deleted)' : ''} ` +
          `bankDetail=${row.id} accountNumber(masked)=${mask(row.accountNumber)}`,
      );
    }
  } else {
    console.log('\nNo affected rows found.');
  }

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
