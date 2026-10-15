import { init } from '@paralleldrive/cuid2';

const createShortId = init({ length: 5 });

// Frontend top-level routes (infaq.ng/:slug) resolve ahead of the dynamic campaign route, so a
// generated slug that collides with one of these would make that campaign permanently
// unreachable at its own URL. Keep in sync with the frontend's route list.
const RESERVED_SLUGS = new Set([
  'about',
  'admin',
  'api',
  'blog',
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

export function generateSlug(): string {
  let candidate = createShortId();
  while (RESERVED_SLUGS.has(candidate)) {
    candidate = createShortId();
  }
  return candidate;
}
