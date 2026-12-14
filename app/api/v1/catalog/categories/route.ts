import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { getCategoryTree } from '@/modules/catalog/repository';

export const runtime = 'nodejs';

/** The active category tree with live product counts, ready for navigation. */
export const GET = route(
  { auth: 'none', rateLimit: POLICIES.readApi },
  async () => ({ categories: await getCategoryTree() })
);
