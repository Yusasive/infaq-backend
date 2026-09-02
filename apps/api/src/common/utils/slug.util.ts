import { init } from '@paralleldrive/cuid2';

const createShortId = init({ length: 5 });

export function generateSlug(): string {
  return createShortId();
}
