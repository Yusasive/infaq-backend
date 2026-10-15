import { BlogPostStatus, Prisma } from '@prisma/client';

export const AUTHOR_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  avatarUrl: true,
} satisfies Prisma.UserSelect;

export const CATEGORY_SELECT = {
  id: true,
  slug: true,
  name: true,
} satisfies Prisma.BlogCategorySelect;

export const TAG_SELECT = { id: true, slug: true, name: true } satisfies Prisma.BlogTagSelect;

export const SERIES_SELECT = {
  id: true,
  slug: true,
  title: true,
} satisfies Prisma.BlogSeriesSelect;

// Listing cards never need the full body — keeps list responses small.
export const POST_SUMMARY_SELECT = {
  id: true,
  slug: true,
  title: true,
  excerpt: true,
  coverImageUrl: true,
  coverImageAlt: true,
  isFeatured: true,
  readingTimeMinutes: true,
  viewCount: true,
  publishedAt: true,
  seriesOrder: true,
  author: { select: AUTHOR_SELECT },
  category: { select: CATEGORY_SELECT },
  series: { select: SERIES_SELECT },
  tags: { select: TAG_SELECT },
} satisfies Prisma.BlogPostSelect;

// A post is publicly visible once it is PUBLISHED and its publishedAt has passed — a future
// publishedAt is how scheduling works, with no job needed to flip it live.
export function publicPostWhere(now = new Date()): Prisma.BlogPostWhereInput {
  return { status: BlogPostStatus.PUBLISHED, publishedAt: { lte: now }, deletedAt: null };
}

// Donations started from a post's campaign CTA carry this as Donation.referralSource. Keyed on
// the post id (not the slug) so attribution survives slug renames.
export function blogReferralSource(postId: string): string {
  return `blog-${postId}`;
}
