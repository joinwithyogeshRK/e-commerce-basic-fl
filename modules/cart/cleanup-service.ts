import { sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { log } from '@/core/observability/context';
import { carts, wishlists } from './schema';

/**
 * Expired guest cart and wishlist cleanup.
 *
 * ── What is safe to delete ─────────────────────────────────────────────────
 * ONLY a row with `user_id IS NULL` AND `expires_at < now()`.
 *
 *   - `user_id IS NULL` keeps every account's cart and wishlist out of scope
 *     entirely. A signed-in customer's cart has `expires_at = NULL` and can
 *     never match this predicate even by accident.
 *   - `expires_at` is set at creation to 60 days, exactly the lifetime of the
 *     `ao_guest_cart` cookie that is the only way to reach the row. By the
 *     time it passes, the cookie has certainly expired in the browser, so a
 *     shopper cannot lose a cart they could still have opened.
 *
 * Deleting on inactivity instead would risk precisely that: a cart last
 * touched 31 days ago is still perfectly reachable by a cookie minted 59 days
 * ago. The expiry date is the honest signal; "not updated recently" is not.
 *
 * A merged guest cart is also removed once expired — it is reassigned to the
 * account at status `merged` with `user_id` set, so it falls outside the
 * predicate and is retained as history.
 *
 * ── Why batches ────────────────────────────────────────────────────────────
 * An unbounded DELETE holds locks and bloats WAL for as long as it runs. Each
 * call deletes at most `limit` rows and the job simply runs again on the next
 * tick, making steady progress without a long-held lock.
 *
 * ── Why repetition and concurrency are safe ────────────────────────────────
 * Deletes are idempotent by nature: a second run finds nothing. Two workers
 * racing on the same row means one deletes it and the other's predicate no
 * longer matches — `cart_items` and `wishlist_items` cascade from their
 * parents, so no orphan survives either path.
 *
 * Nothing here touches inventory.
 */

export type CleanupSummary = {
  cartsDeleted: number;
  wishlistsDeleted: number;
  /** True when the batch filled, i.e. there is more to do next tick. */
  moreRemaining: boolean;
};

export const DEFAULT_CLEANUP_BATCH = 200;

export async function purgeExpiredGuestCarts(
  limit = DEFAULT_CLEANUP_BATCH
): Promise<CleanupSummary> {
  const db = getDb();

  // `cart_items` has ON DELETE cascade from `carts`, so removing the parent
  // removes its lines; the sub-select bounds the statement.
  const deletedCarts = await db
    .delete(carts)
    .where(
      sql`${carts.id} IN (
        SELECT id FROM ${carts}
         WHERE user_id IS NULL
           AND expires_at IS NOT NULL
           AND expires_at < now()
         LIMIT ${limit}
      )`
    )
    .returning({ id: carts.id });

  const deletedWishlists = await db
    .delete(wishlists)
    .where(
      sql`${wishlists.id} IN (
        SELECT id FROM ${wishlists}
         WHERE user_id IS NULL
           AND expires_at IS NOT NULL
           AND expires_at < now()
         LIMIT ${limit}
      )`
    )
    .returning({ id: wishlists.id });

  const summary: CleanupSummary = {
    cartsDeleted: deletedCarts.length,
    wishlistsDeleted: deletedWishlists.length,
    moreRemaining: deletedCarts.length === limit || deletedWishlists.length === limit,
  };

  if (summary.cartsDeleted > 0 || summary.wishlistsDeleted > 0) {
    log().info('cart.guest_cleanup', summary);
  }

  return summary;
}
