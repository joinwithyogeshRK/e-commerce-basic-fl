import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { getFilterFacets, getPriceBounds } from '@/modules/catalog/repository';
import { toNumericString } from '@/core/money';
import type { Minor } from '@/core/money';

export const runtime = 'nodejs';

/** Filter options with live counts, so a filter never promises nothing. */
export const GET = route({ auth: 'none', rateLimit: POLICIES.readApi }, async () => {
  const [attributes, bounds] = await Promise.all([getFilterFacets(), getPriceBounds()]);
  return {
    attributes,
    price: {
      min: toNumericString(bounds.min as Minor),
      max: toNumericString(bounds.max as Minor),
    },
  };
});
