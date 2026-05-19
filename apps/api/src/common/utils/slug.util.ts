import slugify from 'slugify';
import { createId } from '@paralleldrive/cuid2';

export function generateSlug(title: string): string {
  const base = slugify(title, {
    lower: true,
    strict: true,
    trim: true,
  });
  const suffix = createId().slice(0, 8);
  return `${base}-${suffix}`;
}
