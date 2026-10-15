import { createHmac, timingSafeEqual } from 'crypto';
import slugify from 'slugify';
import { sanitizePlainText } from '../../common/utils/sanitize.util';

const WORDS_PER_MINUTE = 200;

// Blog slugs are human-readable (title-based) rather than the short random codes used for
// campaigns — they live under /blog/:slug on the frontend, so they can't collide with the
// top-level campaign route and benefit from carrying keywords for SEO.
export function toBlogSlug(input: string): string {
  return slugify(input, { lower: true, strict: true, trim: true }).slice(0, 80).replace(/-+$/, '');
}

export function stripHtml(html: string): string {
  return sanitizePlainText(html).replace(/\s+/g, ' ').trim();
}

export function estimateReadingTime(html: string): number {
  const words = stripHtml(html).split(' ').filter(Boolean).length;
  return Math.max(1, Math.ceil(words / WORDS_PER_MINUTE));
}

export function buildExcerpt(html: string, maxLength = 200): string {
  const text = stripHtml(html);
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

// ── Image source policy ───────────────────────────────────────────────────────

// Images must come from our own Cloudinary account — a third-party <img> in a post would let
// that host track every reader (IP, user agent, read time) and could be swapped after review.
export function cloudinaryImagePrefix(cloudinaryUrl: string | undefined): string | null {
  if (!cloudinaryUrl) return null;
  try {
    const cloudName = new URL(cloudinaryUrl.replace('cloudinary://', 'https://')).hostname;
    return cloudName ? `https://res.cloudinary.com/${cloudName}/` : null;
  } catch {
    return null;
  }
}

export function isAllowedImageUrl(url: string, allowedPrefix: string | null): boolean {
  return !!allowedPrefix && url.startsWith(allowedPrefix);
}

// Runs on DOMPurify output, which always re-serialises attributes with double quotes.
export function findDisallowedImageSources(html: string, allowedPrefix: string | null): string[] {
  const sources = [...html.matchAll(/<img\b[^>]*?\bsrc="([^"]*)"/gi)].map((m) => m[1]);
  return sources.filter((src) => !isAllowedImageUrl(src, allowedPrefix));
}

// ── Comment spam heuristics ───────────────────────────────────────────────────

const LINK_PATTERN =
  /(https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(com|net|org|ng|io|co|xyz|info|biz|ru|top|click|link|site|online|shop)\b/i;

export const DEFAULT_COMMENT_BLOCKLIST = [
  'casino',
  'viagra',
  'cialis',
  'porn',
  'xxx',
  'betting tips',
  'forex signal',
  'crypto giveaway',
  'bitcoin doubling',
  'loan offer',
  'whatsapp me',
];

export function containsLink(text: string): boolean {
  return LINK_PATTERN.test(text);
}

export function findBlockedTerm(text: string, terms: string[]): string | null {
  const lower = text.toLowerCase();
  for (const term of terms) {
    const escaped = term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`, 'i').test(lower)) return term;
  }
  return null;
}

// ── Draft preview tokens ──────────────────────────────────────────────────────

// <postId>.<tokenVersion>.<expiresAtSeconds>.<hmac> — stateless; bumping the post's
// previewTokenVersion revokes every outstanding link at once.
export function signPreviewToken(
  postId: string,
  version: number,
  expiresAtSeconds: number,
  secret: string,
): string {
  const body = `${postId}.${version}.${expiresAtSeconds}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

export function verifyPreviewToken(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): { postId: string; version: number } | null {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [postId, version, exp, signature] = parts;
  const expected = createHmac('sha256', secret).update(`${postId}.${version}.${exp}`).digest();
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (!/^\d+$/.test(exp) || Number(exp) < nowSeconds) return null;
  if (!/^\d+$/.test(version)) return null;
  return { postId, version: Number(version) };
}

// ── XML ───────────────────────────────────────────────────────────────────────

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
