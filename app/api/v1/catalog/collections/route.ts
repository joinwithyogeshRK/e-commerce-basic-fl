import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { listActiveCollections } from '@/modules/catalog/repository';

export const runtime = 'nodejs';

export const GET = route(
  { auth: 'none', rateLimit: POLICIES.readApi },
  async () => ({ collections: await listActiveCollections() })
);
