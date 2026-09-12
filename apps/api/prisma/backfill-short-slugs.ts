/**
 * One-time backfill: moves existing campaigns from the old title-based slug format
 * (e.g. "help-rebuild-masjid-al-noor-a1b2c3d4") to the new 5-character random short-slug
 * format (e.g. "ab3it"), preserving the old slug on `previousSlug` so GET /campaigns/:slug
 * keeps resolving previously shared/bookmarked/indexed links (see findBySlug's OR-on-previousSlug
 * fallback in campaigns.service.ts).
 *
 * Safe to run multiple times — only touches campaigns that still have `previousSlug: null` and
 * a slug longer than the new fixed 5-character format, so already-migrated and newly-created
 * (already-short) campaigns are skipped on re-run.
 *
 * Usage:
 *   pnpm --filter @infaq/api prisma:backfill-short-slugs -- --dry-run
 *   pnpm --filter @infaq/api prisma:backfill-short-slugs
 */

import * as dotenv from 'dotenv';
dotenv.config({ path: '.env.local' });
dotenv.config({ path: '.env' });

import { PrismaClient } from '@prisma/client';
import { init } from '@paralleldrive/cuid2';

// Self-contained copy of src/common/utils/slug.util.ts's generateSlug() — this script is
// compiled standalone (see tsconfig.seed.json + Dockerfile) so it can run as a one-off ECS
// task without the rest of the app, and can't import across the prisma/ compile root into src/.
// Keep in sync with slug.util.ts's RESERVED_SLUGS if that list changes.
const createShortId = init({ length: 5 });
const RESERVED_SLUGS = new Set([
  'about',
  'admin',
  'api',
  'campaigner',
  'campaigns',
  'contact',
  'cookies',
  'dashboard',
  'donate',
  'donations',
  'donor',
  'faqs',
  'forgot-password',
  'how-it-works',
  'login',
  'privacy',
  'register',
  'reset-password',
  'start-fundraiser',
  'terms',
  'verify-email',
]);
function generateSlug(): string {
  let candidate = createShortId();
  while (RESERVED_SLUGS.has(candidate)) {
    candidate = createShortId();
  }
  return candidate;
}

const prisma = new PrismaClient();

const dryRun = process.argv.includes('--dry-run');
const SHORT_SLUG_LENGTH = 5;

async function generateUniqueShortSlug(): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = generateSlug();
    const clash = await prisma.campaign.findFirst({
      where: { OR: [{ slug: candidate }, { previousSlug: candidate }] },
      select: { id: true },
    });
    if (!clash) return candidate;
  }
  throw new Error('Could not generate a unique short slug after 10 attempts');
}

async function main() {
  const candidates = await prisma.campaign.findMany({
    where: { previousSlug: null },
    select: { id: true, slug: true, title: true },
  });
  const targets = candidates.filter((c) => c.slug.length > SHORT_SLUG_LENGTH);

  console.log(`Found ${targets.length} campaign(s) still on the long slug format.`);
  if (targets.length === 0) {
    await prisma.$disconnect();
    return;
  }

  let migrated = 0;
  for (const campaign of targets) {
    const newSlug = await generateUniqueShortSlug();

    if (dryRun) {
      console.log(`[dry-run] ${campaign.slug} -> ${newSlug}  ("${campaign.title}")`);
      continue;
    }

    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { previousSlug: campaign.slug, slug: newSlug },
    });
    console.log(`✅ ${campaign.slug} -> ${newSlug}  ("${campaign.title}")`);
    migrated++;
  }

  console.log(
    dryRun
      ? `[dry-run] Would migrate ${targets.length} campaign(s). Re-run without --dry-run to apply.`
      : `Migrated ${migrated}/${targets.length} campaign(s).`,
  );

  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
