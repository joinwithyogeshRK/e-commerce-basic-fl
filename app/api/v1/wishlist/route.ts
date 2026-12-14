import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { getWishlistView } from '@/modules/cart/repository';
import { ownerForRead } from '@/modules/cart/session-context';
import { serializeWishlist } from '@/modules/cart/serializers';

export const runtime = 'nodejs';

export const GET = route(
  { auth: 'optional', rateLimit: POLICIES.readApi },
  async ({ req, principal }) => {
    const owner = ownerForRead(req, principal);
    if (!owner) return { items: [] };
    return { items: serializeWishlist(await getWishlistView(owner)) };
  }
);
