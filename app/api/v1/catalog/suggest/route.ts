import { z } from 'zod';
import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { suggestProducts } from '@/modules/catalog/search-service';

export const runtime = 'nodejs';

const querySchema = z.object({
  q: z.string().trim().min(1).max(80),
  limit: z.coerce.number().int().min(1).max(10).default(8),
});

type Query = z.infer<typeof querySchema>;

/** Type-ahead suggestions. Fires on every keystroke, so it stays minimal. */
export const GET = route<undefined, Query>(
  { auth: 'none', rateLimit: POLICIES.search, schemas: { query: querySchema } },
  async ({ query }) => ({ items: await suggestProducts(query.q, query.limit) })
);
