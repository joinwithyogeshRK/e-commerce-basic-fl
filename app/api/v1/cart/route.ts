import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { EMPTY_CART, getCartView } from '@/modules/cart/repository';
import { ownerForRead } from '@/modules/cart/session-context';
import { serializeCart } from '@/modules/cart/serializers';

export const runtime = 'nodejs';

/**
 * The current cart.
 *
 * `auth: 'optional'` — a guest has a cart too. Ownership comes from the
 * verified session or the guest cookie; the request body and query string
 * have no say in whose cart is returned.
 *
 * No cookie is minted here. Reading an empty bag should not create an
 * identity for a crawler.
 */
export const GET = route(
  { auth: 'optional', rateLimit: POLICIES.readApi },
  async ({ req, principal }) => {
    const owner = ownerForRead(req, principal);
    if (!owner) return serializeCart(EMPTY_CART);
    return serializeCart(await getCartView(owner));
  }
);
