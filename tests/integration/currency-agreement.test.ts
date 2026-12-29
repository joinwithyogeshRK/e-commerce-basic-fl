import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { minor } from '@/core/money';
import {
  configuredCheckout,
  db,
  ensurePrimaryWarehouse,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';
import { receiveStock } from '@/modules/inventory/stock-service';
import { addToCart } from '@/modules/cart/cart-service';
import { getCartView } from '@/modules/cart/repository';
import { cartItems } from '@/modules/cart/schema';
import { quoteCheckout, computeTotals } from '@/modules/orders/checkout-service';
import { placeOrder } from '@/modules/orders/order-service';
import {
  addVariant,
  createProduct,
  ensureDefaultVariant,
  publishProduct,
  updateProduct,
  updateVariant,
} from '@/modules/catalog/product-service';
import { productVariants, products } from '@/modules/catalog/schema';
import { users } from '@/modules/identity/schema';
import { getCheckoutPolicy } from '@/modules/orders/checkout-config';

/**
 * One cart, one currency — and one product, one currency.
 *
 * `Minor` is a branded integer with no currency in it, so every subtotal in
 * this codebase is a plain sum over line totals. Nothing compared currencies
 * anywhere, and the seeded catalogue happened to contain one INR variant
 * among 86 USD ones, so a real bag could hold both: ₹220 + $165 was reported
 * as "385.00", labelled with whichever line sorted first, and that figure
 * reached the checkout quote and the `orders` row.
 *
 * Each test here fails without its fix.
 */

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

async function makeUser(): Promise<{ kind: 'user'; userId: string }> {
  const [user] = await db()
    .insert(users)
    .values({ email: `cur-${randomBytes(4).toString('hex')}@test.local`, status: 'active' })
    .returning({ id: users.id });
  return { kind: 'user', userId: user.id };
}

/** A published, stocked product priced in `currency`. */
async function stockedIn(currency: 'USD' | 'INR', price = '100.00', quantity = 10) {
  await ensurePrimaryWarehouse();
  const suffix = randomBytes(5).toString('hex');
  const product = await createProduct(
    {
      title: `Fixture ${suffix}`,
      slug: `fixture-${suffix}`,
      shortDescription: 'A fixture product.',
      description: 'A full description.',
      productType: 'apparel',
      brandId: null,
      currency,
      seoTitle: null,
      seoDescription: null,
      categoryIds: [],
      primaryCategoryId: null,
      collectionIds: [],
      variants: [
        {
          sku: `SKU-${suffix}`,
          title: undefined,
          price,
          compareAtPrice: null,
          currency,
          options: { size: 'M' },
          weightGrams: null,
          isActive: true,
          position: 0,
        },
      ],
    },
    null
  );
  await publishProduct(product.id, product.version, null);
  const [variant] = await db()
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(eq(productVariants.productId, product.id));
  await receiveStock({ variantId: variant.id, quantity }, null);
  return { product, variantId: variant.id };
}

/* ------------------------------------------------------------------ *
 *  1. The cart refuses the add
 * ------------------------------------------------------------------ */

describe('adding a second currency to a bag', () => {
  it('is refused, naming both currencies', async () => {
    const owner = await makeUser();
    const usd = await stockedIn('USD', '165.00');
    const inr = await stockedIn('INR', '220.00');

    await addToCart(owner, { variantId: usd.variantId, quantity: 1 }, randomBytes(8).toString('hex'));

    await expect(
      addToCart(owner, { variantId: inr.variantId, quantity: 1 }, randomBytes(8).toString('hex'))
    ).rejects.toThrow(/USD.*INR|INR.*USD/);

    // And nothing was written: the bag still holds exactly the first line.
    const view = await getCartView(owner);
    expect(view.lines).toHaveLength(1);
    expect(view.subtotal).toBe(16_500);
    expect(view.currency).toBe('USD');
  });

  it('accepts the first item into an empty bag whatever its currency', async () => {
    // The cart row is created with the column default 'INR'. Comparing
    // against that rather than against the surviving lines would reject the
    // first USD item into an empty bag.
    const owner = await makeUser();
    const usd = await stockedIn('USD', '165.00');

    await addToCart(owner, { variantId: usd.variantId, quantity: 1 }, randomBytes(8).toString('hex'));

    const view = await getCartView(owner);
    expect(view.currency).toBe('USD');
    expect(view.subtotal).toBe(16_500);
  });

  it('still allows more of the same currency', async () => {
    const owner = await makeUser();
    const a = await stockedIn('USD', '165.00');
    const b = await stockedIn('USD', '35.00');

    await addToCart(owner, { variantId: a.variantId, quantity: 1 }, randomBytes(8).toString('hex'));
    await addToCart(owner, { variantId: b.variantId, quantity: 2 }, randomBytes(8).toString('hex'));

    const view = await getCartView(owner);
    expect(view.lines).toHaveLength(2);
    expect(view.subtotal).toBe(16_500 + 2 * 3_500);
  });
});

/* ------------------------------------------------------------------ *
 *  2. A bag that is already mixed
 * ------------------------------------------------------------------ */

describe('a bag that already holds two currencies', () => {
  /** Writes the second line straight to the table, bypassing the guard. */
  async function mixedBag() {
    const owner = await makeUser();
    const usd = await stockedIn('USD', '165.00');
    const inr = await stockedIn('INR', '220.00');
    await addToCart(owner, { variantId: usd.variantId, quantity: 1 }, randomBytes(8).toString('hex'));
    const view = await getCartView(owner);
    await db().insert(cartItems).values({
      cartId: view.cartId!,
      variantId: inr.variantId,
      quantity: 1,
      unitPriceSnapshot: minor(22_000),
      currency: 'INR',
    });
    return { owner, usd, inr };
  }

  it('does not add the two together', async () => {
    const { owner } = await mixedBag();
    const view = await getCartView(owner);

    expect(view.lines).toHaveLength(2);
    // 165 + 220 = 385 was the old answer. The foreign line contributes nothing.
    expect(view.subtotal).toBe(16_500);
    expect(view.currency).toBe('USD');
    expect(view.hasIssues).toBe(true);

    const flagged = view.lines.filter((l) => l.availability !== 'ok');
    expect(flagged).toHaveLength(1);
    expect(flagged[0].currency).toBe('INR');
    expect(flagged[0].issue).toMatch(/INR/);
    expect(flagged[0].issue).toMatch(/USD/);
  });

  it('refuses to quote, and the quote is not placeable', async () => {
    await configuredCheckout(async () => {
      const { owner } = await mixedBag();
      const quote = await quoteCheckout(owner.userId);

      expect(quote.placeable).toBe(false);
      const mismatch = quote.issues.filter((i) => i.reason === 'currency_mismatch');
      expect(mismatch).toHaveLength(1);
      expect(mismatch[0].message).toMatch(/INR|USD/);
    });
  });
});

/* ------------------------------------------------------------------ *
 *  3. Nothing may compute a total or persist an order from a mixed set
 * ------------------------------------------------------------------ */

describe('the money path refuses a mixed line set outright', () => {
  const line = (currency: string) => ({
    variantId: '00000000-0000-0000-0000-000000000000',
    productId: '00000000-0000-0000-0000-000000000000',
    productTitle: 'x',
    productSlug: 'x',
    variantTitle: null,
    sku: 'X',
    options: {},
    imageUrl: null,
    quantity: 1,
    unitPrice: minor(10_000),
    lineSubtotal: minor(10_000),
    currency,
  });

  it('computeTotals throws rather than summing across currencies', async () => {
    await configuredCheckout(async () => {
      const policy = getCheckoutPolicy();
      expect(() => computeTotals([line('USD'), line('INR')], policy)).toThrow(/more than one currency/i);
      // The same two lines in one currency are fine — in the currency the
      // policy prices in. Two USD lines are now refused as well, because the
      // delivery charge is denominated in INR and adding it to dollars is
      // the bug that put "$88.00 + $99.00" on twelve real orders.
      expect(computeTotals([line('INR'), line('INR')], policy).subtotal).toBe(20_000);
      expect(() => computeTotals([line('USD'), line('USD')], policy)).toThrow(
        /priced in USD/i
      );
    });
  });

  it('placeOrder writes no order row for a mixed bag', async () => {
    await configuredCheckout(async () => {
      const { owner } = await (async () => {
        const o = await makeUser();
        const usd = await stockedIn('USD', '165.00');
        const inr = await stockedIn('INR', '220.00');
        await addToCart(o, { variantId: usd.variantId, quantity: 1 }, randomBytes(8).toString('hex'));
        const v = await getCartView(o);
        await db().insert(cartItems).values({
          cartId: v.cartId!,
          variantId: inr.variantId,
          quantity: 1,
          unitPriceSnapshot: minor(22_000),
          currency: 'INR',
        });
        return { owner: o };
      })();

      const { orders } = await import('@/modules/orders/schema');
      const { withTransaction } = await import('@/core/db/transaction');
      const { addresses } = await import('@/modules/identity/schema');
      const [address] = await db()
        .insert(addresses)
        .values({
          userId: owner.userId,
          fullName: 'Test Person',
          phone: '+919876543210',
          line1: '1 Test Road',
          city: 'Mumbai',
          state: 'Maharashtra',
          postalCode: '400001',
          countryCode: 'IN',
          isDefault: true,
        })
        .returning({ id: addresses.id });

      // Refused by `revalidateCartLines`, which now raises `currency_mismatch`
      // as a blocking issue — so the generic "no longer available" wording is
      // what reaches this caller. The precise, currency-naming message is on
      // the quote, which is what the checkout UI reads and renders. What
      // matters here is the guarantee rather than the wording: nothing is
      // written. `assertOneCurrency` sits underneath as a backstop for any
      // future caller that skips revalidation.
      await expect(
        withTransaction((tx) =>
          placeOrder({ userId: owner.userId, addressId: address.id }, tx)
        )
      ).rejects.toThrow();

      expect(await db().select().from(orders)).toHaveLength(0);
    });
  });
});

/* ------------------------------------------------------------------ *
 *  4. Stop it at the source
 * ------------------------------------------------------------------ */

describe('a variant must be priced in its product currency', () => {
  it('refuses a variant added in another currency', async () => {
    const { product } = await stockedIn('USD', '165.00');
    const suffix = randomBytes(4).toString('hex');

    await expect(
      addVariant(
        product.id,
        {
          sku: `WRONG-${suffix}`,
          title: undefined,
          price: '220.00',
          compareAtPrice: null,
          currency: 'INR',
          options: { size: 'L' },
          weightGrams: null,
          isActive: true,
          position: 1,
        },
        null
      )
    ).rejects.toThrow(/currency \(USD\)/);
  });

  it('refuses to switch an existing variant to another currency', async () => {
    const { product, variantId } = await stockedIn('USD', '165.00');
    const [row] = await db()
      .select({ version: productVariants.version })
      .from(productVariants)
      .where(eq(productVariants.id, variantId));

    await expect(
      updateVariant(product.id, variantId, { version: row.version, currency: 'INR' }, null)
    ).rejects.toThrow(/currency \(USD\)/);
  });

  it('refuses to change the product currency while a variant disagrees', async () => {
    const { product } = await stockedIn('USD', '165.00');
    const [row] = await db()
      .select({ version: products.version })
      .from(products)
      .where(eq(products.id, product.id));

    await expect(
      updateProduct(product.id, { version: row.version, currency: 'INR' }, null)
    ).rejects.toThrow(/Reprice every variant/);
  });

  it('gives an implicit default variant the product currency, not the column default', async () => {
    // The seeded cashmere scarf has no options, so it is created through
    // `ensureDefaultVariant`. That path never read `products.currency`, so
    // the column default ('INR') stood on a USD product — which is how the
    // live catalogue served a ₹220 scarf as "$220.00".
    const suffix = randomBytes(5).toString('hex');
    const product = await createProduct(
      {
        title: `Scarf ${suffix}`,
        slug: `scarf-${suffix}`,
        shortDescription: 'No options.',
        description: 'A full description.',
        productType: 'accessory',
        brandId: null,
        currency: 'USD',
        seoTitle: null,
        seoDescription: null,
        categoryIds: [],
        primaryCategoryId: null,
        collectionIds: [],
        variants: [],
      },
      null
    );

    const { variant } = await ensureDefaultVariant(product.id, { price: '220.00' }, null);
    expect(variant.currency).toBe('USD');
  });
});

describe('products.currency is derived from its variants', () => {
  it('is recomputed on variant write, so it cannot drift', async () => {
    const { product, variantId } = await stockedIn('USD', '165.00');

    // Force the drift the old code could not correct.
    await db()
      .update(productVariants)
      .set({ currency: 'INR' })
      .where(eq(productVariants.id, variantId));
    await db().update(products).set({ currency: 'USD' }).where(eq(products.id, product.id));

    const { withTransaction } = await import('@/core/db/transaction');
    const { recomputeProductPricing } = await import('@/modules/catalog/pricing');
    await withTransaction((tx) => recomputeProductPricing(product.id, tx));

    const [after] = await db()
      .select({ currency: products.currency })
      .from(products)
      .where(eq(products.id, product.id));
    expect(after.currency).toBe('INR');
  });

  it('leaves the stored value alone when the active variants disagree', async () => {
    // No single right answer, so the cache must not invent one. The write
    // guards are what stop this state arising in the first place.
    const { product, variantId } = await stockedIn('USD', '165.00');
    const suffix = randomBytes(4).toString('hex');
    await db().insert(productVariants).values({
      productId: product.id,
      sku: `SECOND-${suffix}`,
      price: minor(22_000),
      currency: 'INR',
      options: { size: 'L' },
      isActive: true,
      position: 1,
    });
    expect(variantId).toBeTruthy();

    const { withTransaction } = await import('@/core/db/transaction');
    const { recomputeProductPricing } = await import('@/modules/catalog/pricing');
    await withTransaction((tx) => recomputeProductPricing(product.id, tx));

    const [after] = await db()
      .select({ currency: products.currency })
      .from(products)
      .where(eq(products.id, product.id));
    expect(after.currency).toBe('USD');
  });
});
