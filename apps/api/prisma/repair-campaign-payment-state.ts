/**
 * One-off repair for Paystack state left behind by older campaign code.
 *
 *   1. Subaccounts whose settlement schedule was flipped to 'auto' by a withdrawal approval
 *      and never flipped back. Every donation since has been auto-settled to the campaigner,
 *      bypassing withdrawal approval. → set back to 'manual'.
 *   2. Dedicated donation accounts (NUBANs) still active on campaigns that no longer accept
 *      donations — the old daily completion job set COMPLETED without deactivating them.
 *      → deactivate.
 *   3. Recurring subscriptions still ACTIVE on campaigns that no longer accept donations.
 *      → disable on Paystack, mark PAUSED + pausedByCampaign so they resume if the campaign
 *        is reopened (ARCHIVED campaigns: CANCELLED).
 *
 * DRY RUN BY DEFAULT — prints what it would change. Pass --apply to make the changes.
 * Idempotent: anything already in the right state is skipped.
 *
 * Usage:
 *   pnpm --filter @infaq/api repair:campaign-payment-state
 *   pnpm --filter @infaq/api repair:campaign-payment-state -- --apply
 */

import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import { PrismaClient, CampaignStatus } from '@prisma/client';

const prisma = new PrismaClient();
const BASE = 'https://api.paystack.co';
const SECRET = process.env.PAYSTACK_SECRET_KEY;

if (!SECRET) {
  console.error('❌  PAYSTACK_SECRET_KEY env var is not set.');
  process.exit(1);
}

const apply = process.argv.slice(2).includes('--apply');

const NON_ACCEPTING: CampaignStatus[] = [
  CampaignStatus.PAUSED,
  CampaignStatus.COMPLETED,
  CampaignStatus.ARCHIVED,
];

async function paystack<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as { status: boolean; message: string; data: T };
  if (!res.ok || !json.status) throw new Error(`${method} ${path}: ${json.message}`);
  return json.data;
}

const summary = { fixed: 0, ok: 0, failed: 0 };

async function step(label: string, fn: () => Promise<'fixed' | 'ok'>): Promise<void> {
  try {
    const result = await fn();
    summary[result]++;
    if (result === 'fixed') console.log(`  ${apply ? '✅' : '🔎'} ${label}`);
  } catch (err) {
    summary.failed++;
    console.error(`  ❌ ${label}: ${(err as Error).message}`);
  }
}

async function repairSettlementSchedules(): Promise<void> {
  console.log('\n1. Subaccount settlement schedules');
  const campaigns = await prisma.campaign.findMany({
    where: { subaccountCode: { not: null }, deletedAt: null },
    select: { id: true, title: true, subaccountCode: true },
  });
  for (const c of campaigns) {
    await step(`"${c.title}" (${c.subaccountCode}) → manual settlement`, async () => {
      const sub = await paystack<{ settlement_schedule: string }>(
        'GET',
        `/subaccount/${c.subaccountCode}`,
      );
      if (sub.settlement_schedule.toLowerCase() === 'manual') return 'ok';
      if (apply) {
        await paystack('PUT', `/subaccount/${c.subaccountCode}`, {
          settlement_schedule: 'manual',
        });
      }
      return 'fixed';
    });
  }
}

async function repairDonationAccounts(): Promise<void> {
  console.log('\n2. Donation accounts on campaigns not accepting donations');
  const campaigns = await prisma.campaign.findMany({
    where: { status: { in: NON_ACCEPTING }, donationAccountId: { not: null } },
    select: { id: true, title: true, status: true, donationAccountId: true },
  });
  for (const c of campaigns) {
    await step(
      `"${c.title}" (${c.status}) → deactivate account ${c.donationAccountId}`,
      async () => {
        const account = await paystack<{ active: boolean }>(
          'GET',
          `/dedicated_account/${c.donationAccountId}`,
        );
        if (!account.active) return 'ok';
        if (apply) await paystack('DELETE', `/dedicated_account/${c.donationAccountId}`);
        return 'fixed';
      },
    );
  }
}

async function repairRecurringPlans(): Promise<void> {
  console.log('\n3. Active recurring plans on campaigns not accepting donations');
  const campaigns = await prisma.campaign.findMany({
    where: { status: { in: NON_ACCEPTING } },
    select: { id: true, status: true },
  });
  const statusById = new Map(campaigns.map((c) => [c.id, c.status]));
  const plans = await prisma.recurringPlan.findMany({
    where: { status: 'ACTIVE', campaignId: { in: [...statusById.keys()] } },
  });
  for (const plan of plans) {
    const archived = statusById.get(plan.campaignId) === CampaignStatus.ARCHIVED;
    await step(`plan ${plan.id} → ${archived ? 'cancel' : 'pause'}`, async () => {
      if (apply) {
        const sub = await paystack<{ email_token: string; status: string }>(
          'GET',
          `/subscription/${plan.gatewayPlanId}`,
        );
        if (sub.status === 'active' || sub.status === 'non-renewing') {
          await paystack('POST', '/subscription/disable', {
            code: plan.gatewayPlanId,
            token: sub.email_token,
          });
        }
        await prisma.recurringPlan.update({
          where: { id: plan.id },
          data: archived
            ? { status: 'CANCELLED', pausedByCampaign: false }
            : { status: 'PAUSED', pausedByCampaign: true },
        });
      }
      return 'fixed';
    });
  }
}

async function main(): Promise<void> {
  console.log(apply ? '⚠️  APPLYING changes' : '🔎 DRY RUN — pass --apply to make changes');
  await repairSettlementSchedules();
  await repairDonationAccounts();
  await repairRecurringPlans();
  console.log(
    `\nDone — ${apply ? 'fixed' : 'would fix'}: ${summary.fixed}, already correct: ${summary.ok}, errors: ${summary.failed}`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
