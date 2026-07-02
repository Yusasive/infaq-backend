/**
 * Paystack → DB donation reconciliation script.
 *
 * Fetches every successful Paystack transaction and syncs it against the
 * Donation table. Three cases are handled:
 *
 *   1. PENDING/FAILED record exists → mark SUCCESSFUL (missed webhook / verify)
 *   2. No record, campaign exists   → create SUCCESSFUL Donation from metadata
 *   3. No record, campaign missing  → skip by default
 *      With --restore-campaigns: recreate the campaign as ARCHIVED then create the Donation
 *      (campaigns were wiped from DB but still exist on Paystack with their IDs + titles)
 *
 * Safe to run multiple times — fully idempotent.
 *
 * Usage:
 *   pnpm --filter @infaq/api prisma:reconcile -- --dry-run
 *   pnpm --filter @infaq/api prisma:reconcile -- --restore-campaigns --dry-run
 *   pnpm --filter @infaq/api prisma:reconcile -- --restore-campaigns
 *   pnpm --filter @infaq/api prisma:reconcile
 */

import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import { PrismaClient, DonationStatus, CampaignStatus } from '@prisma/client';

const prisma = new PrismaClient();
const BASE = 'https://api.paystack.co';
const SECRET = process.env.PAYSTACK_SECRET_KEY;

if (!SECRET) {
  console.error('❌  PAYSTACK_SECRET_KEY env var is not set.');
  process.exit(1);
}

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const restoreCampaigns = args.includes('--restore-campaigns');

// ── Types ─────────────────────────────────────────────────────────────────────

interface TxnMeta {
  campaignId?: string;
  campaignTitle?: string;
  donationId?: string;
  coverFee?: boolean;
}

interface PaystackTxn {
  reference: string;
  amount: number;
  currency: string;
  status: string;
  created_at: string;
  customer: { email: string };
  metadata: TxnMeta | null;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function paystackFee(chargedKobo: bigint): bigint {
  const pct = (chargedKobo * 15n) / 1000n;
  const flat = 10_000n;
  const cap = 200_000n;
  const fee = pct + flat;
  return fee > cap ? cap : fee;
}

function slugify(text: string, id: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 50);
  // Append first 8 chars of campaign ID to guarantee uniqueness
  return `${base}-${id.slice(0, 8)}`;
}

async function fetchPage(page: number): Promise<{ data: PaystackTxn[]; pageCount: number }> {
  const qs = new URLSearchParams({ status: 'success', perPage: '100', page: String(page) });
  const res = await fetch(`${BASE}/transaction?${qs}`, {
    headers: { Authorization: `Bearer ${SECRET}` },
  });
  const json = (await res.json()) as {
    status: boolean;
    message: string;
    data: PaystackTxn[];
    meta: { total: number; page: number; pageCount: number };
  };
  if (!res.ok || !json.status) throw new Error(`Paystack error: ${json.message}`);
  return { data: json.data ?? [], pageCount: json.meta?.pageCount ?? 1 };
}

// ── Campaign restore ──────────────────────────────────────────────────────────
// Cache restored IDs so we only create each campaign once per run
const restoredCampaignIds = new Set<string>();

async function ensureCampaign(
  campaignId: string,
  title: string,
  superAdminId: string,
): Promise<boolean> {
  if (restoredCampaignIds.has(campaignId)) return true;

  const existing = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (existing) {
    restoredCampaignIds.add(campaignId);
    return true;
  }

  const label = title || `Recovered Campaign ${campaignId.slice(0, 8)}`;
  const slug = slugify(label, campaignId);

  console.log(`  🏗️   Restoring ARCHIVED campaign: "${label}" (${campaignId})`);

  if (!dryRun) {
    await prisma.campaign.create({
      data: {
        id: campaignId,
        slug,
        title: label,
        tagline: '[Recovered from Paystack — update details]',
        story:
          '[This campaign was recovered from historical Paystack transactions. Please update the campaign details.]',
        status: CampaignStatus.ARCHIVED,
        causeType: 'OTHER',
        givingType: 'INFAQ',
        isZakatEligible: false,
        goalAmountKobo: 0n,
        currency: 'NGN',
        recipientType: 'CHARITY',
        urgencyLevel: 'NORMAL',
        source: 'USER',
        createdById: superAdminId,
      },
    });
  }

  restoredCampaignIds.add(campaignId);
  return true;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  if (dryRun) console.log('\n⚠️  DRY RUN — no writes will be made\n');
  if (restoreCampaigns)
    console.log(
      '🏗️  --restore-campaigns enabled — missing campaigns will be recreated as ARCHIVED\n',
    );

  // Find the SUPER_ADMIN to use as campaign owner when restoring
  let superAdminId = '';
  if (restoreCampaigns) {
    const sa = await prisma.user.findFirst({
      where: { role: 'SUPER_ADMIN' },
      select: { id: true, email: true },
    });
    if (!sa) {
      console.error('❌  No SUPER_ADMIN user found. Cannot restore campaigns.');
      process.exit(1);
    }
    superAdminId = sa.id;
    console.log(`  Using SUPER_ADMIN: ${sa.email}\n`);
  }

  console.log('🔍  Fetching successful Paystack transactions…\n');

  const stats = {
    total: 0,
    alreadySynced: 0,
    pendingFixed: 0,
    newCreated: 0,
    skipped: 0,
    campaignsRestored: 0,
  };
  const skippedRefs: string[] = [];

  let page = 1;
  let pageCount = 1;

  while (page <= pageCount) {
    const result = await fetchPage(page);
    pageCount = result.pageCount;
    stats.total += result.data.length;

    for (const txn of result.data) {
      const meta: TxnMeta = (txn.metadata as TxnMeta) ?? {};
      const campaignId = meta.campaignId;
      const campaignTitle = meta.campaignTitle ?? '';

      // ── Case 1: record exists in DB ───────────────────────────────────────
      const existing = await prisma.donation.findUnique({
        where: { gatewayReference: txn.reference },
      });

      if (existing) {
        if (existing.status === DonationStatus.SUCCESSFUL) {
          stats.alreadySynced++;
          continue;
        }
        console.log(`  ✅  ${existing.status} → SUCCESSFUL  ${txn.reference}`);
        if (!dryRun) {
          await prisma.donation.update({
            where: { gatewayReference: txn.reference },
            data: { status: DonationStatus.SUCCESSFUL },
          });
        }
        stats.pendingFixed++;
        continue;
      }

      // ── No record — need campaignId to create ─────────────────────────────
      if (!campaignId) {
        console.log(`  ⚠️  No campaignId in metadata — skipping  ${txn.reference}`);
        skippedRefs.push(txn.reference);
        stats.skipped++;
        continue;
      }

      // ── Check / restore campaign ──────────────────────────────────────────
      const campaignExists = await prisma.campaign.findUnique({
        where: { id: campaignId },
        select: { id: true },
      });

      if (!campaignExists) {
        if (!restoreCampaigns) {
          console.log(`  ⚠️  Campaign ${campaignId} not found — skipping  ${txn.reference}`);
          console.log(`       (run with --restore-campaigns to recreate it)`);
          skippedRefs.push(txn.reference);
          stats.skipped++;
          continue;
        }

        const isNew = !restoredCampaignIds.has(campaignId);
        await ensureCampaign(campaignId, campaignTitle, superAdminId);
        if (isNew) stats.campaignsRestored++;
      }

      // ── Create donation ───────────────────────────────────────────────────
      const donor = await prisma.user.findUnique({
        where: { email: txn.customer.email },
        select: { id: true },
      });

      const chargedKobo = BigInt(txn.amount);
      const coverFee = meta.coverFee ?? false;
      const fee = paystackFee(chargedKobo);
      const netAmountKobo = chargedKobo - fee;
      const feeCoveredKobo = coverFee ? fee : 0n;

      console.log(
        `  🆕  Creating Donation  ${txn.reference}` +
          `  campaign: ${campaignId.slice(0, 12)}…` +
          `  ₦${(Number(chargedKobo) / 100).toLocaleString()}` +
          `  ${txn.customer.email}`,
      );

      if (!dryRun) {
        await prisma.donation.create({
          data: {
            campaignId,
            donorId: donor?.id ?? null,
            amountKobo: chargedKobo,
            currency: txn.currency || 'NGN',
            feeCoveredKobo,
            netAmountKobo,
            paymentGateway: 'PAYSTACK',
            gatewayReference: txn.reference,
            status: DonationStatus.SUCCESSFUL,
            donorEmail: txn.customer.email,
            createdAt: new Date(txn.created_at),
          },
        });
      }
      stats.newCreated++;
    }

    page++;
  }

  const restored = restoreCampaigns
    ? `\n  Campaigns restored       : ${stats.campaignsRestored}`
    : '';
  console.log(`
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  Reconciliation ${dryRun ? '(DRY RUN) ' : ''}complete
  Total Paystack transactions : ${stats.total}
  Already synced              : ${stats.alreadySynced}
  PENDING/FAILED fixed        : ${stats.pendingFixed}
  New donations created       : ${stats.newCreated}
  Skipped                     : ${stats.skipped}${restored}
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);

  if (skippedRefs.length > 0) {
    console.log('\nSkipped references:');
    skippedRefs.forEach((r) => console.log(`  ${r}`));
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
