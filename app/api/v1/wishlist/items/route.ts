import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { addToWishlist, removeFromWishlist } from '@/modules/cart/wishlist-service';
import { getWishlistView } from '@/modules/cart/repository';
import { ownerForRead, ownerForWrite } from '@/modules/cart/session-context';
import { serializeWishlist } from '@/modules/cart/serializers';
import {
  addToWishlistSchema,
  removeFromWishlistSchema,
  type AddToWishlistInput,
  type RemoveFromWishlistInput,
} from '@/modules/cart/validation';

export const runtime = 'nodejs';

/** Saves a product. Saving one already saved is a no-op, not a conflict. */
export const POST = route<AddToWishlistInput>(
  {
    auth: 'optional',
    rateLimit: POLICIES.writeApi,
    schemas: { body: addToWishlistSchema },
    status: 201,
  },
  async ({ body, req, principal, setHeader }) => {
    const owner = ownerForWrite(req, principal, setHeader);
    const result = await addToWishlist(owner, body.productId);
    return {
      added: result.added,
      items: serializeWishlist(await getWishlistView(owner)),
    };
  }
);

export const DELETE = route<RemoveFromWishlistInput>(
  {
    auth: 'optional',
    rateLimit: POLICIES.writeApi,
    schemas: { body: removeFromWishlistSchema },
  },
  async ({ body, req, principal }) => {
    const owner = ownerForRead(req, principal);
    if (!owner) return { removed: false, items: [] };

    const result = await removeFromWishlist(owner, body.productId);
    return {
      removed: result.removed,
      items: serializeWishlist(await getWishlistView(owner)),
    };
  }
);
