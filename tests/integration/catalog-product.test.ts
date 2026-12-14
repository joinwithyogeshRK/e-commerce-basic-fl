import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  createCategoryFixture,
  createProductFixture,
  db,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';
import {
  addVariant,
  archiveProduct,
  createProduct,
  deleteProduct,
  deleteVariant,
  publishProduct,
  unpublishProduct,
  updateProduct,
  updateVariant,
} from '@/modules/catalog/product-service';
import { adminGetProduct, getProductBySlug } from '@/modules/catalog/repository';
import { products, productVariants } from '@/modules/catalog/schema';
import { AppError } from '@/core/errors/app-error';
import { toNumericString } from '@/core/money';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('product creation', () => {
  it('creates a draft, never a published product', async () => {
    const product = await createProductFixture();
    expect(product.status).toBe('draft');
    expect(product.publishedAt).toBeNull();
  });

  it('derives a slug from the title', async () => {
    const product = await createProduct(
      {
        title: 'Café Linen Shirt — Men’s',
        shortDescription: null,
        description: 'desc',
        productType: 'apparel',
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
    expect(product.slug).toBe('cafe-linen-shirt-mens');
  });

  it('discriminates a colliding slug rather than failing', async () => {
    const base = {
      title: 'Linen Shirt',
      shortDescription: null,
      description: 'desc',
      productType: 'apparel' as const,
      brandId: null,
      currency: 'USD' as const,
      seoTitle: null,
      seoDescription: null,
      categoryIds: [],
      primaryCategoryId: null,
      collectionIds: [],
      variants: [],
    };
    const first = await createProduct(base, null);
    const second = await createProduct(base, null);

    expect(first.slug).toBe('linen-shirt');
    expect(second.slug).toBe('linen-shirt-2');
  });

  it('rejects a product whose categories do not exist', async () => {
    await expect(
      createProductFixture({ categoryIds: ['00000000-0000-7000-8000-000000000000'] })
    ).rejects.toThrow(/categories do not exist/i);
  });

  it('records an audit entry committed with the product', async () => {
    const product = await createProductFixture();
    const { auditLogs } = await import('@/modules/platform/schema');
    const rows = await db().select().from(auditLogs).where(eq(auditLogs.resourceId, product.id));
    expect(rows.map((r) => r.action)).toContain('catalog.product.created');
  });
});

describe('pricing denormalisation', () => {
  it('derives the price range from active variants', async () => {
    const product = await createProductFixture({ price: '100.00', variants: 3 });
    await addVariant(
      product.id,
      {
        sku: `${product.slug}-EXTRA`,
        price: '250.00',
        compareAtPrice: null,
        currency: 'USD',
        options: { size: 'XXL' },
        weightGrams: null,
        isActive: true,
        position: 9,
      },
      null
    );

    const [row] = await db().select().from(products).where(eq(products.id, product.id));
    expect(toNumericString(row.minPrice!)).toBe('100.00');
    expect(toNumericString(row.maxPrice!)).toBe('250.00');
  });

  it('sets onSale only when a compare-at exceeds the price', async () => {
    const plain = await createProductFixture({ price: '100.00' });
    const reduced = await createProductFixture({ price: '100.00', compareAtPrice: '150.00' });

    const [a] = await db().select().from(products).where(eq(products.id, plain.id));
    const [b] = await db().select().from(products).where(eq(products.id, reduced.id));

    expect(a.onSale).toBe(false);
    expect(b.onSale).toBe(true);
  });

  it('refuses a compare-at that is not above the price', async () => {
    await expect(
      createProductFixture({ price: '100.00', compareAtPrice: '100.00' })
    ).rejects.toThrow();
  });

  it('recomputes the range when a variant is deactivated', async () => {
    const product = await createProductFixture({ price: '100.00' });
    const extra = await addVariant(
      product.id,
      {
        sku: `${product.slug}-HI`,
        price: '900.00',
        compareAtPrice: null,
        currency: 'USD',
        options: { size: 'XXL' },
        weightGrams: null,
        isActive: true,
        position: 5,
      },
      null
    );

    await updateVariant(product.id, extra!.id, { version: extra!.version, isActive: false }, null);

    const [row] = await db().select().from(products).where(eq(products.id, product.id));
    expect(toNumericString(row.maxPrice!)).toBe('100.00');
  });
});

describe('publishing', () => {
  it('refuses to publish without a description', async () => {
    const product = await createProductFixture({ description: null });
    await expect(publishProduct(product.id, product.version, null)).rejects.toThrow(
      /not ready to publish/i
    );
  });

  it('refuses to publish without an active variant', async () => {
    const product = await createProductFixture({ variants: 0 });
    await expect(publishProduct(product.id, product.version, null)).rejects.toThrow(
      /not ready to publish/i
    );
  });

  it('names what is missing', async () => {
    const product = await createProductFixture({ description: null, variants: 0 });
    try {
      await publishProduct(product.id, product.version, null);
      throw new Error('should have thrown');
    } catch (e) {
      const blockers = (e as AppError).details as { blockers: string[] };
      expect(blockers.blockers).toHaveLength(2);
      expect(blockers.blockers.join(' ')).toMatch(/description/i);
      expect(blockers.blockers.join(' ')).toMatch(/variant/i);
    }
  });

  it('publishes a complete product and makes it visible', async () => {
    const product = await createProductFixture();
    expect(await getProductBySlug(product.slug)).toBeNull();

    const published = await publishProduct(product.id, product.version, null);
    expect(published.status).toBe('active');
    expect(published.publishedAt).not.toBeNull();
    expect(await getProductBySlug(product.slug)).not.toBeNull();
  });

  it('keeps the original publish date across an unpublish and republish', async () => {
    const product = await createProductFixture();
    const first = await publishProduct(product.id, product.version, null);
    const draft = await unpublishProduct(product.id, first.version, null);
    const again = await publishProduct(product.id, draft.version, null);

    expect(again.publishedAt?.getTime()).toBe(first.publishedAt?.getTime());
  });

  it('archives a published product and removes it from the storefront', async () => {
    const product = await createProductFixture();
    const live = await publishProduct(product.id, product.version, null);
    const archived = await archiveProduct(product.id, live.version, null);

    expect(archived.status).toBe('archived');
    expect(archived.archivedAt).not.toBeNull();
    expect(await getProductBySlug(product.slug)).toBeNull();
    // Still reachable in the admin, so order history resolves.
    expect(await adminGetProduct(product.id)).not.toBeNull();
  });
});

describe('optimistic concurrency', () => {
  it('rejects a second save made against a stale version', async () => {
    const product = await createProductFixture();

    await updateProduct(product.id, { version: product.version, title: 'First writer' }, null);

    await expect(
      updateProduct(product.id, { version: product.version, title: 'Second writer' }, null)
    ).rejects.toThrow(/modified by someone else/i);
  });

  it('reports both versions so the UI can explain the conflict', async () => {
    const product = await createProductFixture();
    await updateProduct(product.id, { version: product.version, title: 'A' }, null);

    try {
      await updateProduct(product.id, { version: product.version, title: 'B' }, null);
      throw new Error('should have thrown');
    } catch (e) {
      const details = (e as AppError).details as { expectedVersion: number; currentVersion: number };
      expect(details.expectedVersion).toBe(1);
      expect(details.currentVersion).toBe(2);
    }
  });

  it('only one of two concurrent writers wins', async () => {
    const product = await createProductFixture();

    const results = await Promise.allSettled([
      updateProduct(product.id, { version: product.version, title: 'Writer A' }, null),
      updateProduct(product.id, { version: product.version, title: 'Writer B' }, null),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
  });
});

describe('variants', () => {
  it('rejects a duplicate SKU', async () => {
    const product = await createProductFixture();
    const [variant] = await db()
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, product.id));

    await expect(
      addVariant(
        product.id,
        {
          sku: variant.sku,
          price: '50.00',
          compareAtPrice: null,
          currency: 'USD',
          options: {},
          weightGrams: null,
          isActive: true,
          position: 1,
        },
        null
      )
    ).rejects.toThrow(/sku already exists/i);
  });

  it('frees a SKU once the product is soft-deleted', async () => {
    const product = await createProductFixture();
    const [variant] = await db()
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, product.id));

    await deleteProduct(product.id, null);

    const other = await createProductFixture();
    const reused = await addVariant(
      other.id,
      {
        sku: variant.sku,
        price: '50.00',
        compareAtPrice: null,
        currency: 'USD',
        options: {},
        weightGrams: null,
        isActive: true,
        position: 1,
      },
      null
    );
    expect(reused?.sku).toBe(variant.sku);
  });

  it('refuses to remove the last active variant of a published product', async () => {
    const product = await createProductFixture();
    await publishProduct(product.id, product.version, null);

    const [variant] = await db()
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, product.id));

    await expect(deleteVariant(product.id, variant.id, null)).rejects.toThrow(
      /at least one active variant/i
    );
  });

  it('allows removing a variant while others remain', async () => {
    const product = await createProductFixture({ variants: 2 });
    await publishProduct(product.id, product.version, null);

    const rows = await db()
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, product.id));

    await expect(deleteVariant(product.id, rows[0].id, null)).resolves.not.toThrow();
  });
});

describe('deletion', () => {
  it('soft-deletes and hides the product everywhere public', async () => {
    const product = await createProductFixture();
    await publishProduct(product.id, product.version, null);

    await deleteProduct(product.id, null);

    expect(await getProductBySlug(product.slug)).toBeNull();
    const [row] = await db().select().from(products).where(eq(products.id, product.id));
    expect(row.deletedAt).not.toBeNull();
  });

  it('is idempotent', async () => {
    const product = await createProductFixture();
    await deleteProduct(product.id, null);
    await expect(deleteProduct(product.id, null)).resolves.toBeDefined();
  });
});

describe('category assignment', () => {
  it('forces exactly one primary category', async () => {
    const a = await createCategoryFixture('Shirts');
    const b = await createCategoryFixture('Linen');

    const product = await createProductFixture({ categoryIds: [a.id, b.id] });
    const detail = await adminGetProduct(product.id);

    const primaries = detail!.categories.filter((c) => c.isPrimary);
    expect(primaries).toHaveLength(1);
  });
});
