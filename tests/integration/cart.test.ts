import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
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
import { updateStockThresholds } from '@/modules/inventory/threshold-service';
import {
  addToCart,
  clearCart,
  findCart,
  mergeGuestCart,
  removeCartItem,
  updateCartItemQuantity,
} from '@/modules/cart/cart-service';
import { getCartView } from '@/modules/cart/repository';
import { hashGuestToken, generateGuestToken } from '@/modules/cart/identity';
import { cartItems, carts } from '@/modules/cart/schema';
import { productVariants, products } from '@/modules/catalog/schema';
import { users } from '@/modules/identity/schema';
import { inventoryMovements } from '@/modules/inventory/schema';
import { randomBytes } from 'node:crypto';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const guest = (): { kind: 'guest'; tokenHash: string } => ({
  kind: 'guest',
  tokenHash: hashGuestToken(generateGuestToken()),
});

async function makeUser(): Promise<{ kind: 'user'; userId: string }> {
  const [user] = await db()
    .insert(users)
    .values({ email: `cart-${randomBytes(4).toString('hex')}@test.local`, status: 'active' })
    .returning({ id: users.id });
  return { kind: 'user', userId: user.id };
}

/** A published product with one variant and `quantity` units in stock. */
async function stocked(quantity: number, variants = 1) {
  const f = await createInventoryFixture({ variants });
  const { publishProduct } = await import('@/modules/catalog/product-service');
  await publishProduct(f.product.id, f.product.version, null);
  for (const v of f.variants) await receiveStock({ variantId: v.id, quantity }, null);
  return f;
}

/* ------------------------------------------------------------------ *
 *  Ownership and persistence
 * ------------------------------------------------------------------ */

describe('cart ownership', () => {
  it('creates and persists a guest cart', async () => {
    const f = await stocked(5);
    const owner = guest();

    await addToCart(owner, { variantId: f.variantId, quantity: 2 });

    const view = await getCartView(owner);
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0].quantity).toBe(2);
    // Survives a fresh read, i.e. it is in the database, not in memory.
    expect((await getCartView(owner)).totalQuantity).toBe(2);
  });

  it('creates and persists an authenticated cart', async () => {
    const f = await stocked(5);
    const owner = await makeUser();

    await addToCart(owner, { variantId: f.variantId, quantity: 3 });
    expect((await getCartView(owner)).totalQuantity).toBe(3);
  });

  it('keeps two guests separate', async () => {
    const f = await stocked(10);
    const a = guest();
    const b = guest();

    await addToCart(a, { variantId: f.variantId, quantity: 2 });

    expect((await getCartView(a)).totalQuantity).toBe(2);
    expect((await getCartView(b)).lines).toHaveLength(0);
  });

  it('keeps two customers separate — no IDOR via owner', async () => {
    const f = await stocked(10);
    const a = await makeUser();
    const b = await makeUser();

    await addToCart(a, { variantId: f.variantId, quantity: 2 });

    expect((await getCartView(b)).lines).toHaveLength(0);
    // B cannot touch A's line even naming the right variant: the service
    // resolves the cart from the owner, never from an id in the request.
    await expect(
      updateCartItemQuantity(b, { variantId: f.variantId, quantity: 9 })
    ).rejects.toThrow(/not found/i);
    expect((await getCartView(a)).lines[0].quantity).toBe(2);
  });

  it('returns an empty view when no cart exists', async () => {
    const view = await getCartView(guest());
    expect(view.lines).toEqual([]);
    expect(view.subtotal).toBe(0);
  });

  it('never creates two carts for one owner under concurrent adds', async () => {
    const f = await stocked(20);
    const owner = guest();

    await Promise.allSettled([
      addToCart(owner, { variantId: f.variantId, quantity: 1 }),
      addToCart(owner, { variantId: f.variantId, quantity: 1 }),
      addToCart(owner, { variantId: f.variantId, quantity: 1 }),
    ]);

    const [{ count }] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(carts)
      .where(eq(carts.anonymousTokenHash, owner.kind === 'guest' ? owner.tokenHash : ''));
    expect(Number(count)).toBe(1);
  });
});

/* ------------------------------------------------------------------ *
 *  Adding
 * ------------------------------------------------------------------ */

describe('adding to cart', () => {
  it('increments an existing line rather than duplicating it', async () => {
    const f = await stocked(10);
    const owner = guest();

    await addToCart(owner, { variantId: f.variantId, quantity: 2 });
    await addToCart(owner, { variantId: f.variantId, quantity: 3 });

    const view = await getCartView(owner);
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0].quantity).toBe(5);
  });

  it('refuses an unknown variant', async () => {
    await stocked(5);
    await expect(
      addToCart(guest(), { variantId: '00000000-0000-7000-8000-000000000000', quantity: 1 })
    ).rejects.toThrow(/not found|variant/i);
  });

  it('refuses an untracked variant — unknown stock is not availability', async () => {
    const f = await createInventoryFixture();
    const { publishProduct } = await import('@/modules/catalog/product-service');
    await publishProduct(f.product.id, f.product.version, null);
    // No receipt, so no inventory row at all.

    await expect(addToCart(guest(), { variantId: f.variantId, quantity: 1 })).rejects.toThrow(
      /not currently available/i
    );
  });

  it('refuses an inactive variant', async () => {
    const f = await stocked(5);
    await db()
      .update(productVariants)
      .set({ isActive: false })
      .where(eq(productVariants.id, f.variantId));

    await expect(addToCart(guest(), { variantId: f.variantId, quantity: 1 })).rejects.toThrow(
      /no longer available/i
    );
  });

  it('refuses an unpublished product', async () => {
    const f = await createInventoryFixture();
    await receiveStock({ variantId: f.variantId, quantity: 5 }, null);
    // Product left as a draft.

    await expect(addToCart(guest(), { variantId: f.variantId, quantity: 1 })).rejects.toThrow(
      /no longer available/i
    );
  });

  it('refuses a deleted product', async () => {
    const f = await stocked(5);
    const { deleteProduct } = await import('@/modules/catalog/product-service');
    await deleteProduct(f.product.id, null);

    await expect(addToCart(guest(), { variantId: f.variantId, quantity: 1 })).rejects.toThrow();
  });

  it('refuses more than is available, and says how many there are', async () => {
    const f = await stocked(3);

    try {
      await addToCart(guest(), { variantId: f.variantId, quantity: 5 });
      throw new Error('should have thrown');
    } catch (e) {
      const details = (e as { details?: { available?: number; requested?: number } }).details;
      expect(details?.available).toBe(3);
      expect(details?.requested).toBe(5);
    }
  });

  it('counts safety stock against what can be added', async () => {
    const f = await stocked(10);
    await updateStockThresholds({ variantId: f.variantId, safetyStock: 8 }, null);

    // 10 on hand, 8 held back: 2 sellable.
    await expect(addToCart(guest(), { variantId: f.variantId, quantity: 3 })).rejects.toThrow();
    await expect(addToCart(guest(), { variantId: f.variantId, quantity: 2 })).resolves.toBeDefined();
  });

  it('refuses when a second add would exceed availability in total', async () => {
    const f = await stocked(3);
    const owner = guest();

    await addToCart(owner, { variantId: f.variantId, quantity: 2 });
    await expect(addToCart(owner, { variantId: f.variantId, quantity: 2 })).rejects.toThrow();
    expect((await getCartView(owner)).lines[0].quantity).toBe(2);
  });

  it('never lets concurrent adds exceed availability', async () => {
    const f = await stocked(1);
    const owner = guest();

    await Promise.allSettled([
      addToCart(owner, { variantId: f.variantId, quantity: 1 }),
      addToCart(owner, { variantId: f.variantId, quantity: 1 }),
    ]);

    const view = await getCartView(owner);
    expect(view.lines[0]?.quantity ?? 0).toBeLessThanOrEqual(1);
  });
});

/* ------------------------------------------------------------------ *
 *  Updating and removing
 * ------------------------------------------------------------------ */

describe('updating and removing', () => {
  it('sets an absolute quantity — last write wins', async () => {
    const f = await stocked(10);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 2 });

    await updateCartItemQuantity(owner, { variantId: f.variantId, quantity: 7 });
    expect((await getCartView(owner)).lines[0].quantity).toBe(7);

    await updateCartItemQuantity(owner, { variantId: f.variantId, quantity: 1 });
    expect((await getCartView(owner)).lines[0].quantity).toBe(1);
  });

  it('refuses an update beyond availability', async () => {
    const f = await stocked(4);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });

    await expect(
      updateCartItemQuantity(owner, { variantId: f.variantId, quantity: 9 })
    ).rejects.toThrow();
    expect((await getCartView(owner)).lines[0].quantity).toBe(1);
  });

  it('leaves exactly one of two concurrent updates applied', async () => {
    const f = await stocked(10);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });

    await Promise.allSettled([
      updateCartItemQuantity(owner, { variantId: f.variantId, quantity: 4 }),
      updateCartItemQuantity(owner, { variantId: f.variantId, quantity: 6 }),
    ]);

    const quantity = (await getCartView(owner)).lines[0].quantity;
    expect([4, 6]).toContain(quantity);
  });

  it('removes a line', async () => {
    const f = await stocked(5);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 2 });

    const result = await removeCartItem(owner, f.variantId);
    expect(result.removed).toBe(true);
    expect((await getCartView(owner)).lines).toHaveLength(0);
  });

  it('treats removing an absent line as a no-op', async () => {
    const f = await stocked(5);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });
    await removeCartItem(owner, f.variantId);

    expect((await removeCartItem(owner, f.variantId)).removed).toBe(false);
  });

  it('clears every line', async () => {
    const f = await stocked(10, 3);
    const owner = guest();
    for (const v of f.variants) await addToCart(owner, { variantId: v.id, quantity: 1 });

    const result = await clearCart(owner);
    expect(result.removed).toBe(3);
    expect((await getCartView(owner)).lines).toHaveLength(0);
  });
});

/* ------------------------------------------------------------------ *
 *  Stale carts
 * ------------------------------------------------------------------ */

describe('a cart that goes stale', () => {
  it('flags a line when stock falls below the quantity held', async () => {
    const f = await stocked(10);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 6 });

    await updateStockThresholds({ variantId: f.variantId, safetyStock: 8 }, null);

    const view = await getCartView(owner);
    expect(view.lines[0].availability).toBe('limited');
    expect(view.lines[0].issue).toMatch(/Only 2 available/);
    expect(view.hasIssues).toBe(true);
  });

  it('flags a line as out of stock without deleting it', async () => {
    const f = await stocked(5);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 2 });

    await updateStockThresholds({ variantId: f.variantId, safetyStock: 5 }, null);

    const view = await getCartView(owner);
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0].availability).toBe('out_of_stock');
  });

  it('flags a line whose product was unpublished, and keeps it', async () => {
    const f = await stocked(5);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });

    await db()
      .update(products)
      .set({ status: 'draft' })
      .where(eq(products.id, f.product.id));

    const view = await getCartView(owner);
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0].availability).toBe('unavailable');
    expect(view.lines[0].productTitle).toBe(f.product.title);
  });

  it('excludes unavailable lines from the subtotal', async () => {
    const f = await stocked(5, 2);
    const owner = guest();
    await addToCart(owner, { variantId: f.variants[0].id, quantity: 1 });
    await addToCart(owner, { variantId: f.variants[1].id, quantity: 1 });

    await db()
      .update(productVariants)
      .set({ isActive: false })
      .where(eq(productVariants.id, f.variants[1].id));

    const view = await getCartView(owner);
    const live = view.lines.find((l) => l.variantId === f.variants[0].id)!;
    expect(view.subtotal).toBe(Number(live.unitPrice));
  });
});

/* ------------------------------------------------------------------ *
 *  Pricing
 * ------------------------------------------------------------------ */

describe('pricing', () => {
  it('always reports the live price, not the price when added', async () => {
    const f = await stocked(5);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 2 });

    const before = await getCartView(owner);
    expect(before.lines[0].priceChanged).toBe(false);

    const { updateVariant } = await import('@/modules/catalog/product-service');
    const [variant] = await db()
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, f.variantId));
    await updateVariant(f.product.id, f.variantId, { version: variant.version, price: '250.00' }, null);

    const after = await getCartView(owner);
    expect(Number(after.lines[0].unitPrice)).toBe(25_000);
    expect(after.lines[0].priceChanged).toBe(true);
    expect(Number(after.lines[0].addedAtPrice)).toBe(10_000);
    // The subtotal follows the live price, not the snapshot.
    expect(after.subtotal).toBe(50_000);
  });

  it('records the server price on add, never a client value', async () => {
    const f = await stocked(5);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 1 });

    const [line] = await db()
      .select({ snapshot: cartItems.unitPriceSnapshot })
      .from(cartItems)
      .where(eq(cartItems.variantId, f.variantId));

    const [variant] = await db()
      .select({ price: productVariants.price })
      .from(productVariants)
      .where(eq(productVariants.id, f.variantId));

    expect(Number(line.snapshot)).toBe(Number(variant.price));
  });
});

/* ------------------------------------------------------------------ *
 *  Inventory is untouched
 * ------------------------------------------------------------------ */

describe('cart operations never touch inventory', () => {
  it('leaves on-hand, reserved and the ledger unchanged', async () => {
    const f = await stocked(10);
    const owner = guest();

    const before = await readBalance(f.variantId, f.warehouseId);
    const movementsBefore = await readMovements(f.variantId);

    await addToCart(owner, { variantId: f.variantId, quantity: 3 });
    await updateCartItemQuantity(owner, { variantId: f.variantId, quantity: 5 });
    await removeCartItem(owner, f.variantId);
    await addToCart(owner, { variantId: f.variantId, quantity: 2 });
    await clearCart(owner);

    const after = await readBalance(f.variantId, f.warehouseId);
    const movementsAfter = await readMovements(f.variantId);

    expect(after!.onHand).toBe(before!.onHand);
    expect(after!.reserved).toBe(before!.reserved);
    expect(movementsAfter).toHaveLength(movementsBefore.length);
  });

  it('creates no reservation rows', async () => {
    const f = await stocked(10);
    await addToCart(guest(), { variantId: f.variantId, quantity: 3 });

    const { inventoryReservations } = await import('@/modules/inventory/schema');
    const [{ count }] = await db()
      .select({ count: sql<number>`count(*)::int` })
      .from(inventoryReservations);
    expect(Number(count)).toBe(0);
  });

  it('writes no movement of any reason', async () => {
    const f = await stocked(10);
    const owner = guest();
    await addToCart(owner, { variantId: f.variantId, quantity: 3 });
    await clearCart(owner);

    const rows = await db()
      .select({ reason: inventoryMovements.reason })
      .from(inventoryMovements)
      .where(eq(inventoryMovements.variantId, f.variantId));

    expect(rows.map((r) => r.reason)).toEqual(['receipt']);
  });
});

/* ------------------------------------------------------------------ *
 *  Guest merge
 * ------------------------------------------------------------------ */

describe('guest to account merge', () => {
  it('carries a guest cart into the account', async () => {
    const f = await stocked(10);
    const g = guest();
    const u = await makeUser();

    await addToCart(g, { variantId: f.variantId, quantity: 2 });
    const result = await mergeGuestCart(u.userId, g.tokenHash);

    expect(result.merged).toBe(1);
    expect((await getCartView(u)).lines[0].quantity).toBe(2);
  });

  it('sums quantities when both carts hold the same variant', async () => {
    const f = await stocked(10);
    const g = guest();
    const u = await makeUser();

    await addToCart(u, { variantId: f.variantId, quantity: 3 });
    await addToCart(g, { variantId: f.variantId, quantity: 2 });

    await mergeGuestCart(u.userId, g.tokenHash);
    expect((await getCartView(u)).lines[0].quantity).toBe(5);
  });

  it('caps the merged quantity at availability and reports the reduction', async () => {
    const f = await stocked(4);
    const g = guest();
    const u = await makeUser();

    await addToCart(u, { variantId: f.variantId, quantity: 3 });
    await addToCart(g, { variantId: f.variantId, quantity: 3 });

    const result = await mergeGuestCart(u.userId, g.tokenHash);

    expect(result.reduced).toHaveLength(1);
    expect(result.reduced[0]).toMatchObject({ requested: 6, applied: 4 });
    expect((await getCartView(u)).lines[0].quantity).toBe(4);
  });

  it('reports a line that can no longer be carried over', async () => {
    const f = await stocked(5);
    const g = guest();
    const u = await makeUser();

    await addToCart(g, { variantId: f.variantId, quantity: 1 });
    await db()
      .update(products)
      .set({ status: 'draft' })
      .where(eq(products.id, f.product.id));

    const result = await mergeGuestCart(u.userId, g.tokenHash);

    expect(result.merged).toBe(0);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toMatch(/no longer available/i);
  });

  it('is safe to repeat — a second merge does not double anything', async () => {
    const f = await stocked(10);
    const g = guest();
    const u = await makeUser();
    const tokenHash = g.tokenHash;

    await addToCart(g, { variantId: f.variantId, quantity: 2 });

    await mergeGuestCart(u.userId, tokenHash);
    const second = await mergeGuestCart(u.userId, tokenHash);

    expect(second.merged).toBe(0);
    expect((await getCartView(u)).lines[0].quantity).toBe(2);
  });

  it('retires the guest cart and detaches its token', async () => {
    const f = await stocked(5);
    const g = guest();
    const u = await makeUser();
    const tokenHash = g.tokenHash;

    await addToCart(g, { variantId: f.variantId, quantity: 1 });
    await mergeGuestCart(u.userId, tokenHash);

    // The token resolves to nothing afterwards.
    expect(await findCart(g)).toBeNull();

    const [row] = await db()
      .select({ status: carts.status, token: carts.anonymousTokenHash })
      .from(carts)
      .where(eq(carts.status, 'merged'));
    expect(row.token).toBeNull();
  });

  it('cannot merge one guest cart into a second customer afterwards', async () => {
    const f = await stocked(10);
    const g = guest();
    const a = await makeUser();
    const b = await makeUser();
    const tokenHash = g.tokenHash;

    await addToCart(g, { variantId: f.variantId, quantity: 2 });
    await mergeGuestCart(a.userId, tokenHash);

    // The same token presented for a different account finds nothing.
    const second = await mergeGuestCart(b.userId, tokenHash);
    expect(second.merged).toBe(0);
    expect((await getCartView(b)).lines).toHaveLength(0);
    expect((await getCartView(a)).lines[0].quantity).toBe(2);
  });

  it('does nothing when there is no guest cart', async () => {
    const u = await makeUser();
    const result = await mergeGuestCart(u.userId, hashGuestToken(generateGuestToken()));
    expect(result).toMatchObject({ merged: 0, skipped: [], reduced: [] });
  });

  it('does not change inventory', async () => {
    const f = await stocked(10);
    const g = guest();
    const u = await makeUser();

    await addToCart(g, { variantId: f.variantId, quantity: 2 });
    const before = await readBalance(f.variantId, f.warehouseId);

    await mergeGuestCart(u.userId, g.tokenHash);

    const after = await readBalance(f.variantId, f.warehouseId);
    expect(after!.onHand).toBe(before!.onHand);
    expect(after!.reserved).toBe(before!.reserved);
  });
});

/* ------------------------------------------------------------------ *
 *  Generic variant options
 * ------------------------------------------------------------------ */

describe('generic variant options in the cart', () => {
  it('shows whatever option dimensions a variant actually has', async () => {
    const f = await createInventoryFixture();
    const { publishProduct, addVariant } = await import('@/modules/catalog/product-service');

    const strap = await addVariant(
      f.product.id,
      {
        sku: `STRAP-${randomBytes(3).toString('hex')}`,
        price: '620.00',
        compareAtPrice: null,
        // Matches the fixture product's currency; this test is about
        // option display, not money.
        currency: 'USD',
        options: { strap: 'Leather' },
        weightGrams: null,
        isActive: true,
        position: 5,
      },
      null
    );
    await publishProduct(f.product.id, f.product.version, null);
    await receiveStock({ variantId: strap!.id, quantity: 4 }, null);

    const owner = guest();
    await addToCart(owner, { variantId: strap!.id, quantity: 1 });

    const line = (await getCartView(owner)).lines[0];
    expect(line.options).toEqual({ strap: 'Leather' });
  });

  it('drops colorHex from displayed options', async () => {
    const f = await createInventoryFixture();
    const { publishProduct, addVariant } = await import('@/modules/catalog/product-service');

    const v = await addVariant(
      f.product.id,
      {
        sku: `HEX-${randomBytes(3).toString('hex')}`,
        price: '100.00',
        compareAtPrice: null,
        // Matches the fixture product's currency; this test is about
        // option display, not money.
        currency: 'USD',
        options: { color: 'Sand', colorHex: '#e4d3b8' },
        weightGrams: null,
        isActive: true,
        position: 6,
      },
      null
    );
    await publishProduct(f.product.id, f.product.version, null);
    await receiveStock({ variantId: v!.id, quantity: 2 }, null);

    const owner = guest();
    await addToCart(owner, { variantId: v!.id, quantity: 1 });

    expect((await getCartView(owner)).lines[0].options).toEqual({ color: 'Sand' });
  });

  it('handles an option-less default variant', async () => {
    const f = await createInventoryFixture({ variants: 0 });
    const { ensureDefaultVariant, publishProduct } = await import(
      '@/modules/catalog/product-service'
    );
    const { variant } = await ensureDefaultVariant(f.product.id, { price: '220.00' }, null);
    await publishProduct(f.product.id, f.product.version, null);
    await receiveStock({ variantId: variant.id, quantity: 3 }, null);

    const owner = guest();
    await addToCart(owner, { variantId: variant.id, quantity: 1 });

    const line = (await getCartView(owner)).lines[0];
    expect(line.options).toEqual({});
    expect(line.sku).toBe(variant.sku);
  });
});
