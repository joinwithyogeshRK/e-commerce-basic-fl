import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { moveWishlistItemToCart } from '@/modules/cart/wishlist-service';
import { getCartView, getWishlistView } from '@/modules/cart/repository';
import { ownerForWrite } from '@/modules/cart/session-context';
import { serializeCart, serializeWishlist } from '@/modules/cart/serializers';
import { moveToCartSchema, type MoveToCartInput } from '@/modules/cart/validation';

export const runtime = 'nodejs';

/**
 * Moves a saved product into the bag.
 *
 * Runs the full cart validation first. The saved item is removed only after
 * the cart operation succeeds, so an out-of-stock move leaves the product
 * saved rather than losing it from both places.
 */
export const POST = route<MoveToCartInput>(
  {
    auth: 'optional',
    rateLimit: POLICIES.writeApi,
    schemas: { body: moveToCartSchema },
  },
  async ({ body, req, principal, setHeader }) => {
    const owner = ownerForWrite(req, principal, setHeader);
    const result = await moveWishlistItemToCart(
      owner,
      { productId: body.productId, variantId: body.variantId, quantity: body.quantity },
      body.operationKey
    );

    return {
      variantId: result.variantId,
      replayed: result.replayed,
      cart: serializeCart(await getCartView(owner)),
      items: serializeWishlist(await getWishlistView(owner)),
    };
  }
);
