import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { clearCart } from '@/modules/cart/cart-service';
import { EMPTY_CART, getCartView } from '@/modules/cart/repository';
import { ownerForRead } from '@/modules/cart/session-context';
import { serializeCart } from '@/modules/cart/serializers';

export const runtime = 'nodejs';

/** Empties the cart. Clearing an absent cart is not an error. */
export const POST = route(
  { auth: 'optional', rateLimit: POLICIES.writeApi },
  async ({ req, principal }) => {
    const owner = ownerForRead(req, principal);
    if (!owner) return serializeCart(EMPTY_CART);

    await clearCart(owner).catch(() => undefined);
    return serializeCart(await getCartView(owner));
  }
);
