import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import {
  addToCart,
  removeCartItem,
  updateCartItemQuantity,
} from '@/modules/cart/cart-service';
import { getCartView } from '@/modules/cart/repository';
import { ownerForWrite } from '@/modules/cart/session-context';
import { serializeCart } from '@/modules/cart/serializers';
import {
  addToCartSchema,
  removeCartItemSchema,
  updateCartItemSchema,
  type AddToCartInput,
  type RemoveCartItemInput,
  type UpdateCartItemInput,
} from '@/modules/cart/validation';

export const runtime = 'nodejs';

/**
 * Adds a variant, or increases an existing line.
 *
 * Idempotent when the client supplies an `operationKey` in the body.
 *
 * It is in the body rather than an `Idempotency-Key` header because this does
 * not use the route wrapper's lease-based mechanism: a cart add is one short
 * transaction, and the key must commit WITH the quantity change rather than
 * around it. See `withTransactionalIdempotency`.
 *
 * The key is optional. Omitting it preserves the original behaviour for any
 * caller that has no key to offer, and the server binds whatever is supplied
 * to the resolved owner, so one shopper's key can never replay another's.
 */
export const POST = route<AddToCartInput>(
  {
    auth: 'optional',
    rateLimit: POLICIES.writeApi,
    schemas: { body: addToCartSchema },
    status: 201,
  },
  async ({ body, req, principal, setHeader }) => {
    const owner = ownerForWrite(req, principal, setHeader);
    const result = await addToCart(
      owner,
      { variantId: body.variantId, quantity: body.quantity },
      body.operationKey
    );

    // `replayed` lets a client distinguish "your retry was absorbed" from
    // "that added again", without exposing anything about the key or owner.
    // `result.cartId` is the cart the add just wrote to — no need to look
    // it up by owner a second time.
    return {
      ...serializeCart(await getCartView(owner, undefined, result.cartId)),
      replayed: result.replayed,
    };
  }
);

/** Sets a line to an absolute quantity. */
export const PATCH = route<UpdateCartItemInput>(
  {
    auth: 'optional',
    rateLimit: POLICIES.writeApi,
    schemas: { body: updateCartItemSchema },
  },
  async ({ body, req, principal, setHeader }) => {
    const owner = ownerForWrite(req, principal, setHeader);
    await updateCartItemQuantity(owner, body);
    return serializeCart(await getCartView(owner));
  }
);

export const DELETE = route<RemoveCartItemInput>(
  {
    auth: 'optional',
    rateLimit: POLICIES.writeApi,
    schemas: { body: removeCartItemSchema },
  },
  async ({ body, req, principal, setHeader }) => {
    const owner = ownerForWrite(req, principal, setHeader);
    await removeCartItem(owner, body.variantId);
    return serializeCart(await getCartView(owner));
  }
);
