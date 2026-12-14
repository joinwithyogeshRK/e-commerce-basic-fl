import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import {
  createInventoryFixture,
  db,
  ensureRoles,
  readBalance,
  readMovements,
  resetDatabase,
  teardown,
} from '../helpers/db';
import { receiveStock } from '@/modules/inventory/stock-service';
import { addToCart } from '@/modules/cart/cart-service';
import { addToWishlist, moveWishlistItemToCart } from '@/modules/cart/wishlist-service';
import { getCartView, getWishlistView } from '@/modules/cart/repository';
import { purgeExpiredGuestCarts } from '@/modules/cart/cleanup-service';
import { generateGuestToken, hashGuestToken } from '@/modules/cart/identity';
import { deriveOperationKey } from '@/modules/cart/idempotency';
import { cartItems, carts, wishlistItems, wishlists } from '@/modules/cart/schema';
import { idempotencyRecords } from '@/modules/platform/schema';
import { products } from '@/modules/catalog/schema';
import { users } from '@/modules/identity/schema';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const guest = () => ({ kind: 'guest' as const, tokenHash: hashGuestToken(generateGuestToken()) });

async function makeUser() {
  const [user] = await db()
    .insert(users)
    .values({ email: `rel-${randomBytes(4).toString('hex')}@test.local`, status: 'active' })
    .returning({ id: users.id });
  return { kind: 'user' as const, userId: user.id };
}

async function stocked(quantity = 20, variants = 1) {
  const f = await createInventoryFixture({ variants });
  const { publishProduct } = await import('@/modules/catalog/product-service');
  await publishProduct(f.product.id, f.product.version, null);
  for (const v of f.variants) await receiveStock({ variantId: v.id, quantity }, null);
  return f;
}

const key = () => `op-${randomBytes(8).toString('hex')}`;

/* ------------------------------------------------------------------ *
 *  Cart add idempotency
 * ------------------------------------------------------------------ */

describe('cart add idempotency', () => {
  it('absorbs a retry of the same action', async () => {
    const f = await stocked();
    const owner = guest();
    const k = key();

    const first = await addToCart(owner, { variantId: f.variantId, quantity: 2 }, k);
    const second = await addToCart(owner, { variantId: f.variantId, quantity: 2 }, k);

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.quantity).toBe(first.quantity);
    expect((await getCartView(owner)).lines[0].quantity).toBe(2);
  });

  it('absorbs a lost-response retry — the first attempt already applied', async () => {
    const f = await stocked();
    const owner = guest();
    const k = key();

    // First call succeeds server-side; imagine its response never arrived.
    await addToCart(owner, { variantId: f.variantId, quantity: 3 }, k);
    // The client retries with the SAME key, as the real client does.
    const retry = await addToCart(owner, { variantId: f.variantId, quantity: 3 }, k);

    expect(retry.replayed).toBe(true);
    expect((await getCartView(owner)).lines[0].quantity).toBe(3);
  });

  it('rejects the same key with a different payload', async () => {
    const f = await stocked();
    const owner = guest();
    const k = key();

    await addToCart(owner, { variantId: f.variantId, quantity: 2 }, k);

    await expect(
      addToCart(owner, { variantId: f.variantId, quantity: 5 }, k)
    ).rejects.toThrow(/different request/i);

    expect((await getCartView(owner)).lines[0].quantity).toBe(2);
  });

  it('treats different keys as different actions and increments', async () => {
    const f = await stocked();
    const owner = guest();

    await addToCart(owner, { variantId: f.variantId, quantity: 2 }, key());
    await addToCart(owner, { variantId: f.variantId, quantity: 3 }, key());

    expect((await getCartView(owner)).lines[0].quantity).toBe(5);
  });

  it('still applies unconditionally when no key is given', async () => {
    const f = await stocked();
    const owner = guest();

    await addToCart(owner, { variantId: f.variantId, quantity: 1 });
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });

    expect((await getCartView(owner)).lines[0].quantity).toBe(2);
  });

  it('applies exactly once under concurrent duplicates', async () => {
    const f = await stocked();
    const owner = guest();
    const k = key();

    const results = await Promise.allSettled([
      addToCart(owner, { variantId: f.variantId, quantity: 2 }, k),
      addToCart(owner, { variantId: f.variantId, quantity: 2 }, k),
      addToCart(owner, { variantId: f.variantId, quantity: 2 }, k),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    // Whatever interleaving occurred, the increment landed once.
    expect((await getCartView(owner)).lines[0].quantity).toBe(2);
  });

  it('records the key and the cart change in one transaction', async () => {
    const f = await stocked(1);
    const owner = guest();
    const k = key();

    // Asking for more than exists makes the whole thing fail.
    await expect(
      addToCart(owner, { variantId: f.variantId, quantity: 5 }, k)
    ).rejects.toThrow();

    // The key must NOT be left behind, or a legitimate retry at a valid
    // quantity would be refused as a fingerprint mismatch forever.
    const records = await db().select().from(idempotencyRecords);
    expect(records).toHaveLength(0);

    // And the same key now works for a valid request.
    const ok = await addToCart(owner, { variantId: f.variantId, quantity: 1 }, k);
    expect(ok.quantity).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 *  Owner binding
 * ------------------------------------------------------------------ */

describe('operation keys are bound to their owner', () => {
  it('derives different database keys for different owners', async () => {
    const a = guest();
    const b = guest();
    const u = await makeUser();

    expect(deriveOperationKey(a, 'shared-key')).not.toBe(deriveOperationKey(b, 'shared-key'));
    expect(deriveOperationKey(a, 'shared-key')).not.toBe(deriveOperationKey(u, 'shared-key'));
    // Stable for the same owner and key.
    expect(deriveOperationKey(a, 'shared-key')).toBe(deriveOperationKey(a, 'shared-key'));
  });

  it('never stores the raw client key or the owner token', async () => {
    const f = await stocked();
    const owner = guest();
    const clientKey = 'client-chosen-key-123';

    await addToCart(owner, { variantId: f.variantId, quantity: 1 }, clientKey);

    const [record] = await db().select().from(idempotencyRecords);
    expect(record.key).not.toContain(clientKey);
    expect(record.key).not.toContain(owner.tokenHash);
    expect(record.key).toHaveLength(64);
  });

  it('does not let one guest replay another guest key', async () => {
    const f = await stocked();
    const a = guest();
    const b = guest();
    const shared = 'the-same-client-key';

    await addToCart(a, { variantId: f.variantId, quantity: 2 }, shared);
    // B presents an identical key and payload. Without owner binding this
    // would replay A's result and expose A's cart quantity.
    const bResult = await addToCart(b, { variantId: f.variantId, quantity: 2 }, shared);

    expect(bResult.replayed).toBe(false);
    expect((await getCartView(a)).lines[0].quantity).toBe(2);
    expect((await getCartView(b)).lines[0].quantity).toBe(2);
    // Two distinct carts, two distinct records.
    expect(await db().select().from(idempotencyRecords)).toHaveLength(2);
  });

  it('keeps guest and authenticated owners separate for the same key', async () => {
    const f = await stocked();
    const g = guest();
    const u = await makeUser();
    const shared = 'shared-between-contexts';

    await addToCart(g, { variantId: f.variantId, quantity: 1 }, shared);
    const asUser = await addToCart(u, { variantId: f.variantId, quantity: 4 }, shared);

    expect(asUser.replayed).toBe(false);
    expect((await getCartView(u)).lines[0].quantity).toBe(4);
  });

  it('records the user id for an account and null for a guest', async () => {
    const f = await stocked();
    const u = await makeUser();
    await addToCart(u, { variantId: f.variantId, quantity: 1 }, key());
    await addToCart(guest(), { variantId: f.variantId, quantity: 1 }, key());

    const records = await db().select().from(idempotencyRecords);
    expect(records.map((r) => r.userId).sort()).toEqual([u.userId, null].sort());
  });
});

/* ------------------------------------------------------------------ *
 *  Wishlist move reliability
 * ------------------------------------------------------------------ */

describe('wishlist move-to-cart reliability', () => {
  async function savedProduct(quantity = 10) {
    const f = await createInventoryFixture({ variants: 0 });
    const { ensureDefaultVariant, publishProduct } = await import(
      '@/modules/catalog/product-service'
    );
    const { variant } = await ensureDefaultVariant(f.product.id, { price: '220.00' }, null);
    await publishProduct(f.product.id, f.product.version, null);
    await receiveStock({ variantId: variant.id, quantity }, null);
    return { ...f, variant };
  }

  it('absorbs a repeated move', async () => {
    const f = await savedProduct();
    const owner = guest();
    const k = key();
    await addToWishlist(owner, f.product.id);

    const first = await moveWishlistItemToCart(
      owner,
      { productId: f.product.id, quantity: 1 },
      k
    );
    const second = await moveWishlistItemToCart(
      owner,
      { productId: f.product.id, quantity: 1 },
      k
    );

    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect((await getCartView(owner)).lines[0].quantity).toBe(1);
  });

  it('applies once under concurrent duplicates', async () => {
    const f = await savedProduct();
    const owner = guest();
    const k = key();
    await addToWishlist(owner, f.product.id);

    await Promise.allSettled([
      moveWishlistItemToCart(owner, { productId: f.product.id, quantity: 1 }, k),
      moveWishlistItemToCart(owner, { productId: f.product.id, quantity: 1 }, k),
    ]);

    expect((await getCartView(owner)).lines[0].quantity).toBe(1);
  });

  it('keeps the item saved and the cart untouched when validation fails', async () => {
    const f = await savedProduct();
    const other = await stocked();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await expect(
      moveWishlistItemToCart(
        owner,
        { productId: f.product.id, variantId: other.variantId, quantity: 1 },
        key()
      )
    ).rejects.toThrow(/does not belong to this product/i);

    expect(await getWishlistView(owner)).toHaveLength(1);
    expect((await getCartView(owner)).lines).toHaveLength(0);
  });

  it('keeps the item saved when stock is insufficient', async () => {
    const f = await savedProduct(1);
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await expect(
      moveWishlistItemToCart(owner, { productId: f.product.id, quantity: 9 }, key())
    ).rejects.toThrow();

    expect(await getWishlistView(owner)).toHaveLength(1);
    expect((await getCartView(owner)).lines).toHaveLength(0);
  });

  it('keeps the item saved when the product was withdrawn', async () => {
    const f = await savedProduct();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await db().update(products).set({ status: 'draft' }).where(eq(products.id, f.product.id));

    await expect(
      moveWishlistItemToCart(owner, { productId: f.product.id, quantity: 1 }, key())
    ).rejects.toThrow();
    expect(await getWishlistView(owner)).toHaveLength(1);
  });

  it('removes from the wishlist and adds to the cart atomically', async () => {
    const f = await savedProduct();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await moveWishlistItemToCart(owner, { productId: f.product.id, quantity: 2 }, key());

    // Both halves landed; neither can exist without the other.
    expect(await getWishlistView(owner)).toHaveLength(0);
    expect((await getCartView(owner)).lines[0].quantity).toBe(2);
  });

  it('leaves no idempotency record behind when the move fails', async () => {
    const f = await savedProduct(1);
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await moveWishlistItemToCart(owner, { productId: f.product.id, quantity: 9 }, key()).catch(
      () => undefined
    );

    expect(await db().select().from(idempotencyRecords)).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 *  Guest cleanup
 * ------------------------------------------------------------------ */

describe('expired guest cleanup', () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
  const daysAhead = (n: number) => new Date(Date.now() + n * 86_400_000);

  async function guestCartWithExpiry(expiresAt: Date, variantId: string) {
    const owner = guest();
    await addToCart(owner, { variantId, quantity: 1 });
    await db()
      .update(carts)
      .set({ expiresAt })
      .where(eq(carts.anonymousTokenHash, owner.tokenHash));
    return owner;
  }

  it('records an expiry when a guest cart is created', async () => {
    const f = await stocked();
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });

    const [row] = await db()
      .select()
      .from(carts)
      .where(eq(carts.anonymousTokenHash, owner.tokenHash));

    expect(row.expiresAt).not.toBeNull();
    // 60 days, matching the cookie.
    const days = (row.expiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(59);
    expect(days).toBeLessThan(61);
  });

  it('leaves an account cart with no expiry at all', async () => {
    const f = await stocked();
    const u = await makeUser();
    await addToCart(u, { variantId: f.variantId, quantity: 1 });

    const [row] = await db().select().from(carts).where(eq(carts.userId, u.userId));
    expect(row.expiresAt).toBeNull();
  });

  it('deletes an expired guest cart and its lines', async () => {
    const f = await stocked();
    const owner = await guestCartWithExpiry(daysAgo(1), f.variantId);

    const summary = await purgeExpiredGuestCarts();

    expect(summary.cartsDeleted).toBe(1);
    expect(await getCartView(owner)).toMatchObject({ lines: [] });
    // Lines cascade with the parent.
    expect(await db().select().from(cartItems)).toHaveLength(0);
  });

  it('retains a guest cart that has not expired', async () => {
    const f = await stocked();
    const owner = await guestCartWithExpiry(daysAhead(30), f.variantId);

    expect((await purgeExpiredGuestCarts()).cartsDeleted).toBe(0);
    expect((await getCartView(owner)).lines).toHaveLength(1);
  });

  it('never deletes an account cart, even one long untouched', async () => {
    const f = await stocked();
    const u = await makeUser();
    await addToCart(u, { variantId: f.variantId, quantity: 1 });

    // Backdate it well past any retention window.
    await db()
      .update(carts)
      .set({ updatedAt: daysAgo(400), createdAt: daysAgo(400) })
      .where(eq(carts.userId, u.userId));

    expect((await purgeExpiredGuestCarts()).cartsDeleted).toBe(0);
    expect((await getCartView(u)).lines).toHaveLength(1);
  });

  it('never deletes a merged guest cart, which now belongs to an account', async () => {
    const f = await stocked();
    const g = guest();
    const u = await makeUser();
    await addToCart(g, { variantId: f.variantId, quantity: 1 });

    const { mergeGuestCart } = await import('@/modules/cart/cart-service');
    await mergeGuestCart(u.userId, g.tokenHash);

    // Backdate the retired row; it has a user_id so it is out of scope.
    await db().update(carts).set({ expiresAt: daysAgo(1) }).where(eq(carts.status, 'merged'));

    expect((await purgeExpiredGuestCarts()).cartsDeleted).toBe(0);
    expect(
      await db().select().from(carts).where(eq(carts.status, 'merged'))
    ).toHaveLength(1);
  });

  it('deletes an expired guest wishlist and its items', async () => {
    const f = await stocked();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await db()
      .update(wishlists)
      .set({ expiresAt: daysAgo(1) })
      .where(eq(wishlists.anonymousTokenHash, owner.tokenHash));

    const summary = await purgeExpiredGuestCarts();
    expect(summary.wishlistsDeleted).toBe(1);
    expect(await db().select().from(wishlistItems)).toHaveLength(0);
  });

  it('retains an account wishlist', async () => {
    const f = await stocked();
    const u = await makeUser();
    await addToWishlist(u, f.product.id);

    expect((await purgeExpiredGuestCarts()).wishlistsDeleted).toBe(0);
    expect(await getWishlistView(u)).toHaveLength(1);
  });

  it('respects the batch limit and reports that more remains', async () => {
    const f = await stocked(100);
    for (let i = 0; i < 5; i++) await guestCartWithExpiry(daysAgo(1), f.variantId);

    const first = await purgeExpiredGuestCarts(2);
    expect(first.cartsDeleted).toBe(2);
    expect(first.moreRemaining).toBe(true);

    const second = await purgeExpiredGuestCarts(2);
    expect(second.cartsDeleted).toBe(2);

    const third = await purgeExpiredGuestCarts(2);
    expect(third.cartsDeleted).toBe(1);
    expect(third.moreRemaining).toBe(false);

    expect(await db().select().from(carts)).toHaveLength(0);
  });

  it('is safe to run repeatedly', async () => {
    const f = await stocked();
    await guestCartWithExpiry(daysAgo(1), f.variantId);

    const first = await purgeExpiredGuestCarts();
    const second = await purgeExpiredGuestCarts();

    expect(first.cartsDeleted).toBe(1);
    expect(second.cartsDeleted).toBe(0);
  });

  it('is safe when two workers run at once', async () => {
    const f = await stocked(100);
    for (let i = 0; i < 4; i++) await guestCartWithExpiry(daysAgo(1), f.variantId);

    const results = await Promise.allSettled([
      purgeExpiredGuestCarts(10),
      purgeExpiredGuestCarts(10),
    ]);

    const deleted = results.reduce(
      (n, r) => n + (r.status === 'fulfilled' ? r.value.cartsDeleted : 0),
      0
    );

    expect(deleted).toBe(4);
    expect(await db().select().from(carts)).toHaveLength(0);
  });

  it('never touches inventory', async () => {
    const f = await stocked();
    await guestCartWithExpiry(daysAgo(1), f.variantId);

    const before = await readBalance(f.variantId, f.warehouseId);
    const movementsBefore = await readMovements(f.variantId);

    await purgeExpiredGuestCarts();

    const after = await readBalance(f.variantId, f.warehouseId);
    expect(after!.onHand).toBe(before!.onHand);
    expect(after!.reserved).toBe(before!.reserved);
    expect(await readMovements(f.variantId)).toHaveLength(movementsBefore.length);
  });

  it('runs through the real job queue', async () => {
    const f = await stocked();
    await guestCartWithExpiry(daysAgo(1), f.variantId);

    const { enqueue } = await import('@/core/jobs/queue');
    const { runJobBatch } = await import('@/core/jobs/runner');
    const { JOB_TYPES } = await import('@/core/jobs/types');
    const { backgroundJobs } = await import('@/modules/platform/schema');

    await enqueue(JOB_TYPES.PURGE_GUEST_CARTS, { batchSize: 50 }, { uniqueKey: 'test:purge' });
    const run = await runJobBatch({ limit: 5 });
    expect(run.succeeded).toBeGreaterThanOrEqual(1);

    const [job] = await db()
      .select()
      .from(backgroundJobs)
      .where(eq(backgroundJobs.type, JOB_TYPES.PURGE_GUEST_CARTS));
    expect(job.status).toBe('succeeded');
    expect(JSON.parse(job.lastError ?? '{}').cartsDeleted).toBe(1);
    expect(await db().select().from(carts)).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 *  Inventory remains untouched throughout
 * ------------------------------------------------------------------ */

describe('reliability work never moves stock', () => {
  it('leaves balances and the ledger unchanged across idempotent operations', async () => {
    const f = await stocked();
    const owner = guest();
    const before = await readBalance(f.variantId, f.warehouseId);
    const movementsBefore = await readMovements(f.variantId);

    const k = key();
    await addToCart(owner, { variantId: f.variantId, quantity: 2 }, k);
    await addToCart(owner, { variantId: f.variantId, quantity: 2 }, k);
    await addToCart(owner, { variantId: f.variantId, quantity: 1 }, key());

    const after = await readBalance(f.variantId, f.warehouseId);
    expect(after!.onHand).toBe(before!.onHand);
    expect(after!.reserved).toBe(before!.reserved);
    expect(await readMovements(f.variantId)).toHaveLength(movementsBefore.length);

    const [{ count }] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(cartItems)
      .where(and(eq(cartItems.variantId, f.variantId)));
    expect(Number(count)).toBe(1);
  });
});
