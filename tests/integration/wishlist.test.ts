import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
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
import {
  addToWishlist,
  mergeGuestWishlist,
  moveWishlistItemToCart,
  removeFromWishlist,
} from '@/modules/cart/wishlist-service';
import { getCartView, getWishlistView } from '@/modules/cart/repository';
import { generateGuestToken, hashGuestToken } from '@/modules/cart/identity';
import { wishlistItems, wishlists } from '@/modules/cart/schema';
import { products } from '@/modules/catalog/schema';
import { users } from '@/modules/identity/schema';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const guest = () => ({ kind: 'guest' as const, tokenHash: hashGuestToken(generateGuestToken()) });

async function makeUser() {
  const [user] = await db()
    .insert(users)
    .values({ email: `wl-${randomBytes(4).toString('hex')}@test.local`, status: 'active' })
    .returning({ id: users.id });
  return { kind: 'user' as const, userId: user.id };
}

async function published(quantity = 5, variants = 1) {
  const f = await createInventoryFixture({ variants });
  const { publishProduct } = await import('@/modules/catalog/product-service');
  await publishProduct(f.product.id, f.product.version, null);
  for (const v of f.variants) await receiveStock({ variantId: v.id, quantity }, null);
  return f;
}

/* ------------------------------------------------------------------ *
 *  Saving
 * ------------------------------------------------------------------ */

describe('saving products', () => {
  it('saves a product for a guest', async () => {
    const f = await published();
    const owner = guest();

    const result = await addToWishlist(owner, f.product.id);
    expect(result.added).toBe(true);

    const items = await getWishlistView(owner);
    expect(items).toHaveLength(1);
    expect(items[0].productTitle).toBe(f.product.title);
  });

  it('saves a product for a signed-in customer', async () => {
    const f = await published();
    const owner = await makeUser();

    await addToWishlist(owner, f.product.id);
    expect(await getWishlistView(owner)).toHaveLength(1);
  });

  it('is a no-op when the product is already saved', async () => {
    const f = await published();
    const owner = guest();

    const first = await addToWishlist(owner, f.product.id);
    const second = await addToWishlist(owner, f.product.id);

    expect(first.added).toBe(true);
    expect(second.added).toBe(false);
    expect(await getWishlistView(owner)).toHaveLength(1);
  });

  it('refuses an unpublished product', async () => {
    const f = await createInventoryFixture();
    await expect(addToWishlist(guest(), f.product.id)).rejects.toThrow(/not available to save/i);
  });

  it('refuses a deleted product', async () => {
    const f = await published();
    const { deleteProduct } = await import('@/modules/catalog/product-service');
    await deleteProduct(f.product.id, null);

    await expect(addToWishlist(guest(), f.product.id)).rejects.toThrow(/not available to save/i);
  });

  it('refuses an unknown product', async () => {
    await expect(
      addToWishlist(guest(), '00000000-0000-7000-8000-000000000000')
    ).rejects.toThrow();
  });

  it('removes a saved product', async () => {
    const f = await published();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    expect((await removeFromWishlist(owner, f.product.id)).removed).toBe(true);
    expect(await getWishlistView(owner)).toHaveLength(0);
  });

  it('treats removing something unsaved as a no-op', async () => {
    const f = await published();
    expect((await removeFromWishlist(guest(), f.product.id)).removed).toBe(false);
  });
});

/* ------------------------------------------------------------------ *
 *  Ownership
 * ------------------------------------------------------------------ */

describe('wishlist ownership', () => {
  it('keeps two customers separate', async () => {
    const f = await published();
    const a = await makeUser();
    const b = await makeUser();

    await addToWishlist(a, f.product.id);

    expect(await getWishlistView(a)).toHaveLength(1);
    expect(await getWishlistView(b)).toHaveLength(0);
  });

  it('does not let one customer remove another customer saved item', async () => {
    const f = await published();
    const a = await makeUser();
    const b = await makeUser();
    await addToWishlist(a, f.product.id);

    // B names A's product id, but the wishlist is resolved from B's identity.
    expect((await removeFromWishlist(b, f.product.id)).removed).toBe(false);
    expect(await getWishlistView(a)).toHaveLength(1);
  });

  it('keeps two guests separate', async () => {
    const f = await published();
    const a = guest();
    const b = guest();

    await addToWishlist(a, f.product.id);
    expect(await getWishlistView(b)).toHaveLength(0);
  });

  it('creates only one wishlist per owner', async () => {
    const f = await published(5, 2);
    const owner = guest();

    await Promise.allSettled([
      addToWishlist(owner, f.product.id),
      addToWishlist(owner, f.product.id),
    ]);

    const [{ count }] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(wishlists)
      .where(eq(wishlists.anonymousTokenHash, owner.tokenHash));
    expect(Number(count)).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 *  Availability of saved products
 * ------------------------------------------------------------------ */

describe('saved products that change', () => {
  it('keeps a product that becomes unpublished, marked unavailable', async () => {
    const f = await published();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await db().update(products).set({ status: 'draft' }).where(eq(products.id, f.product.id));

    const items = await getWishlistView(owner);
    expect(items).toHaveLength(1);
    expect(items[0].available).toBe(false);
    expect(items[0].issue).toMatch(/no longer available/i);
  });

  it('reports a saved product with no live variants as unavailable', async () => {
    const f = await published();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    const { productVariants } = await import('@/modules/catalog/schema');
    await db()
      .update(productVariants)
      .set({ isActive: false })
      .where(eq(productVariants.productId, f.product.id));

    const items = await getWishlistView(owner);
    expect(items[0].available).toBe(false);
  });

  it('reports whether the product is already in the cart', async () => {
    const f = await published();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    expect((await getWishlistView(owner))[0].inCart).toBe(false);

    const { addToCart } = await import('@/modules/cart/cart-service');
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });

    expect((await getWishlistView(owner))[0].inCart).toBe(true);
  });
});

/* ------------------------------------------------------------------ *
 *  Moving to the cart
 * ------------------------------------------------------------------ */

describe('moving a saved product into the bag', () => {
  it('auto-selects an option-less default variant', async () => {
    const f = await createInventoryFixture({ variants: 0 });
    const { ensureDefaultVariant, publishProduct } = await import(
      '@/modules/catalog/product-service'
    );
    const { variant } = await ensureDefaultVariant(f.product.id, { price: '220.00' }, null);
    await publishProduct(f.product.id, f.product.version, null);
    await receiveStock({ variantId: variant.id, quantity: 3 }, null);

    const owner = guest();
    await addToWishlist(owner, f.product.id);

    const result = await moveWishlistItemToCart(owner, {
      productId: f.product.id,
      quantity: 1,
    });

    expect(result.variantId).toBe(variant.id);
    expect(result.removedFromWishlist).toBe(true);
    expect((await getCartView(owner)).lines).toHaveLength(1);
    expect(await getWishlistView(owner)).toHaveLength(0);
  });

  it('refuses to guess when the product has real options', async () => {
    const f = await published(5, 2);
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await expect(
      moveWishlistItemToCart(owner, { productId: f.product.id, quantity: 1 })
    ).rejects.toThrow(/Choose the options/i);

    // Still saved: nothing was lost by the refusal.
    expect(await getWishlistView(owner)).toHaveLength(1);
  });

  it('accepts an explicitly chosen variant', async () => {
    const f = await published(5, 2);
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    const result = await moveWishlistItemToCart(owner, {
      productId: f.product.id,
      variantId: f.variants[1].id,
      quantity: 2,
    });

    expect(result.variantId).toBe(f.variants[1].id);
    expect((await getCartView(owner)).lines[0].quantity).toBe(2);
  });

  it('refuses a variant belonging to a different product', async () => {
    const a = await published();
    const b = await published();
    const owner = guest();
    await addToWishlist(owner, a.product.id);

    await expect(
      moveWishlistItemToCart(owner, {
        productId: a.product.id,
        variantId: b.variantId,
        quantity: 1,
      })
    ).rejects.toThrow(/does not belong to this product/i);
  });

  it('keeps the item saved when stock is insufficient', async () => {
    const f = await published(1);
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await expect(
      moveWishlistItemToCart(owner, {
        productId: f.product.id,
        variantId: f.variantId,
        quantity: 5,
      })
    ).rejects.toThrow();

    expect(await getWishlistView(owner)).toHaveLength(1);
    expect((await getCartView(owner)).lines).toHaveLength(0);
  });

  it('keeps the item saved when the product was withdrawn', async () => {
    const f = await published();
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    await db().update(products).set({ status: 'draft' }).where(eq(products.id, f.product.id));

    await expect(
      moveWishlistItemToCart(owner, {
        productId: f.product.id,
        variantId: f.variantId,
        quantity: 1,
      })
    ).rejects.toThrow();
    expect(await getWishlistView(owner)).toHaveLength(1);
  });

  it('does not change inventory', async () => {
    const f = await published(5);
    const owner = guest();
    await addToWishlist(owner, f.product.id);

    const before = await readBalance(f.variantId, f.warehouseId);
    const movementsBefore = await readMovements(f.variantId);

    await moveWishlistItemToCart(owner, {
      productId: f.product.id,
      variantId: f.variantId,
      quantity: 1,
    });

    const after = await readBalance(f.variantId, f.warehouseId);
    expect(after!.onHand).toBe(before!.onHand);
    expect(after!.reserved).toBe(before!.reserved);
    expect(await readMovements(f.variantId)).toHaveLength(movementsBefore.length);
  });
});

/* ------------------------------------------------------------------ *
 *  Guest merge
 * ------------------------------------------------------------------ */

describe('guest wishlist merge', () => {
  it('carries saved products into the account', async () => {
    const f = await published();
    const g = guest();
    const u = await makeUser();

    await addToWishlist(g, f.product.id);
    const result = await mergeGuestWishlist(u.userId, g.tokenHash);

    expect(result.merged).toBe(1);
    expect(await getWishlistView(u)).toHaveLength(1);
  });

  it('unions rather than duplicating when both saved the same product', async () => {
    const f = await published();
    const g = guest();
    const u = await makeUser();

    await addToWishlist(u, f.product.id);
    await addToWishlist(g, f.product.id);

    await mergeGuestWishlist(u.userId, g.tokenHash);
    expect(await getWishlistView(u)).toHaveLength(1);
  });

  it('is safe to repeat', async () => {
    const f = await published();
    const g = guest();
    const u = await makeUser();

    await addToWishlist(g, f.product.id);
    await mergeGuestWishlist(u.userId, g.tokenHash);
    const second = await mergeGuestWishlist(u.userId, g.tokenHash);

    expect(second.merged).toBe(0);
    expect(await getWishlistView(u)).toHaveLength(1);
  });

  it('removes the guest wishlist afterwards', async () => {
    const f = await published();
    const g = guest();
    const u = await makeUser();

    await addToWishlist(g, f.product.id);
    await mergeGuestWishlist(u.userId, g.tokenHash);

    expect(await getWishlistView(g)).toHaveLength(0);
    const [{ count }] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(wishlists)
      .where(eq(wishlists.anonymousTokenHash, g.tokenHash));
    expect(Number(count)).toBe(0);
  });

  it('cannot be replayed into a second account', async () => {
    const f = await published();
    const g = guest();
    const a = await makeUser();
    const b = await makeUser();

    await addToWishlist(g, f.product.id);
    await mergeGuestWishlist(a.userId, g.tokenHash);

    const second = await mergeGuestWishlist(b.userId, g.tokenHash);
    expect(second.merged).toBe(0);
    expect(await getWishlistView(b)).toHaveLength(0);
    expect(await getWishlistView(a)).toHaveLength(1);
  });

  it('does nothing when there is no guest wishlist', async () => {
    const u = await makeUser();
    expect(await mergeGuestWishlist(u.userId, hashGuestToken(generateGuestToken()))).toEqual({
      merged: 0,
    });
  });

  it('preserves the original saved-at timestamp', async () => {
    const f = await published();
    const g = guest();
    const u = await makeUser();

    await addToWishlist(g, f.product.id);
    const [before] = await db()
      .select({ createdAt: wishlistItems.createdAt })
      .from(wishlistItems);

    await mergeGuestWishlist(u.userId, g.tokenHash);

    const items = await getWishlistView(u);
    expect(items[0].savedAt.getTime()).toBe(before.createdAt.getTime());
  });
});
