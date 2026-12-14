import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { createProductFixture, db, ensureRoles, resetDatabase, teardown } from '../helpers/db';
import {
  ensureDefaultVariant,
  publishProduct,
  deleteVariant,
} from '@/modules/catalog/product-service';
import { getProductBySlug } from '@/modules/catalog/repository';

import {
  hasNoSelectableOptions,
  resolveVariant,
  toSelectableVariants,
} from '@/modules/catalog/variant-options';
import { productVariants } from '@/modules/catalog/schema';
import { toNumericString } from '@/core/money';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const liveVariants = (productId: string) =>
  db()
    .select()
    .from(productVariants)
    .where(and(eq(productVariants.productId, productId), isNull(productVariants.deletedAt)));

describe('a product with nothing to choose', () => {
  it('cannot be published before it has a purchasable variant', async () => {
    const product = await createProductFixture({ variants: 0 });
    await expect(publishProduct(product.id, product.version, null)).rejects.toThrow(
      /not ready to publish/i
    );
  });

  it('becomes publishable once a default variant exists', async () => {
    const product = await createProductFixture({ variants: 0 });
    await ensureDefaultVariant(product.id, { price: '1499.00' }, null);

    const published = await publishProduct(product.id, product.version, null);
    expect(published.status).toBe('active');
  });

  it('derives a unique SKU from the slug', async () => {
    const product = await createProductFixture({ variants: 0 });
    const { variant, created } = await ensureDefaultVariant(product.id, { price: '1499.00' }, null);

    expect(created).toBe(true);
    expect(variant.sku).toBe(product.slug.toUpperCase());
  });

  it('accepts an explicit SKU when one is supplied', async () => {
    const product = await createProductFixture({ variants: 0 });
    const { variant } = await ensureDefaultVariant(
      product.id,
      { price: '1499.00', sku: 'AO-SCARF-SILK' },
      null
    );
    expect(variant.sku).toBe('AO-SCARF-SILK');
  });

  it('rejects an explicit SKU that is already taken rather than renaming it', async () => {
    const taken = await createProductFixture();
    const [existing] = await liveVariants(taken.id);
    const product = await createProductFixture({ variants: 0 });

    await expect(
      ensureDefaultVariant(product.id, { price: '1499.00', sku: existing.sku }, null)
    ).rejects.toThrow(/sku already exists/i);
  });

  it('sets the product price range from the default variant', async () => {
    const product = await createProductFixture({ variants: 0 });
    await ensureDefaultVariant(product.id, { price: '1499.00' }, null);

    const detail = await getProductBySlug(product.slug, { includeUnpublished: true });
    expect(toNumericString(detail!.minPrice!)).toBe('1499.00');
    expect(toNumericString(detail!.maxPrice!)).toBe('1499.00');
  });

  it('creates a real variant that carries its own compare-at price', async () => {
    const product = await createProductFixture({ variants: 0 });
    const { variant } = await ensureDefaultVariant(
      product.id,
      { price: '1499.00', compareAtPrice: '1999.00' },
      null
    );
    expect(toNumericString(variant.price)).toBe('1499.00');
    expect(toNumericString(variant.compareAtPrice!)).toBe('1999.00');
  });
});

describe('idempotency', () => {
  it('never creates a second default when called again', async () => {
    const product = await createProductFixture({ variants: 0 });

    const first = await ensureDefaultVariant(product.id, { price: '1499.00' }, null);
    const second = await ensureDefaultVariant(product.id, { price: '9999.00' }, null);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.variant.id).toBe(first.variant.id);
    // The retry must not silently reprice the existing variant either.
    expect(toNumericString(second.variant.price)).toBe('1499.00');
    expect(await liveVariants(product.id)).toHaveLength(1);
  });

  it('creates exactly one variant under concurrent calls', async () => {
    const product = await createProductFixture({ variants: 0 });

    const results = await Promise.allSettled([
      ensureDefaultVariant(product.id, { price: '1499.00' }, null),
      ensureDefaultVariant(product.id, { price: '1499.00' }, null),
      ensureDefaultVariant(product.id, { price: '1499.00' }, null),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(await liveVariants(product.id)).toHaveLength(1);
  });

  it('does not add a default to a product that already has real variants', async () => {
    const product = await createProductFixture({ variants: 3 });
    const { created } = await ensureDefaultVariant(product.id, { price: '1.00' }, null);

    expect(created).toBe(false);
    expect(await liveVariants(product.id)).toHaveLength(3);
  });

  it('refuses a deleted product', async () => {
    const product = await createProductFixture({ variants: 0 });
    const { deleteProduct } = await import('@/modules/catalog/product-service');
    await deleteProduct(product.id, null);

    await expect(ensureDefaultVariant(product.id, { price: '10.00' }, null)).rejects.toThrow(
      /not found|product/i
    );
  });
});

describe('storefront treatment', () => {
  it('renders no selector for a single option-less variant', async () => {
    const product = await createProductFixture({ variants: 0 });
    await ensureDefaultVariant(product.id, { price: '1499.00' }, null);
    await publishProduct(product.id, product.version, null);

    const detail = await getProductBySlug(product.slug);
    const variants = toSelectableVariants(detail!);

    expect(hasNoSelectableOptions(variants)).toBe(true);
    // Immediately purchasable: an empty selection already resolves.
    expect(resolveVariant(variants, {})?.sku).toBe(product.slug.toUpperCase());
  });

  it('still requires a choice when the single variant has a real option', async () => {
    const product = await createProductFixture({ variants: 1 });
    await publishProduct(product.id, product.version, null);

    const detail = await getProductBySlug(product.slug);
    const variants = toSelectableVariants(detail!);

    expect(hasNoSelectableOptions(variants)).toBe(false);
  });
});

describe('inventory and order participation', () => {
  it('is an ordinary variant row that stock can be held against', async () => {
    const product = await createProductFixture({ variants: 0 });
    const { variant } = await ensureDefaultVariant(product.id, { price: '1499.00' }, null);

    const { inventory, warehouses } = await import('@/modules/inventory/schema');
    const { reserveStock } = await import('@/modules/inventory/reservation-service');
    const { randomBytes } = await import('node:crypto');

    const suffix = randomBytes(4).toString('hex');
    const [warehouse] = await db()
      .insert(warehouses)
      .values({ code: `WH-${suffix}`, name: 'Default' })
      .returning({ id: warehouses.id });

    await db()
      .insert(inventory)
      .values({ variantId: variant.id, warehouseId: warehouse.id, onHand: 1, reserved: 0 });

    // Exactly one of two simultaneous buyers may take the single unit —
    // the default variant takes no shortcut around the reservation path.
    const line = { variantId: variant.id, warehouseId: warehouse.id, quantity: 1 };
    const [a, b] = await Promise.all([
      reserveStock({ lines: [line] }),
      reserveStock({ lines: [line] }),
    ]);

    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expect([a, b].filter((r) => !r.ok)).toHaveLength(1);
  });

  it('can be removed like any other variant when the product is a draft', async () => {
    const product = await createProductFixture({ variants: 0 });
    const { variant } = await ensureDefaultVariant(product.id, { price: '1499.00' }, null);

    await expect(deleteVariant(product.id, variant.id, null)).resolves.not.toThrow();
    expect(await liveVariants(product.id)).toHaveLength(0);
  });
});
