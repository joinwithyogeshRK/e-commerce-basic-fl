import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createCategoryFixture,
  createProductFixture,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';
import {
  archiveProduct,
  deleteProduct,
  publishProduct,
  updateProduct,
} from '@/modules/catalog/product-service';
import {
  getFilterFacets,
  getProductBySlug,
  listProducts,
  listPublishedSlugs,
  listRelatedProducts,
} from '@/modules/catalog/repository';
import { searchProducts, suggestProducts } from '@/modules/catalog/search-service';
import { productListQuerySchema } from '@/modules/catalog/validation';
import { decodeCursor } from '@/modules/catalog/cursor';

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const q = (over: Record<string, unknown> = {}) => ({
  ...productListQuerySchema.parse({}),
  ...over,
});

async function publish(overrides: Parameters<typeof createProductFixture>[0] = {}) {
  const product = await createProductFixture(overrides);
  return publishProduct(product.id, product.version, null);
}

describe('storefront visibility', () => {
  it('hides drafts from every listing', async () => {
    await createProductFixture({ title: 'Secret Draft' });
    const result = await listProducts(q());
    expect(result.items).toHaveLength(0);
  });

  it('hides drafts from search', async () => {
    await createProductFixture({ title: 'Unreleased Cashmere' });
    const result = await searchProducts(q({ q: 'Cashmere' }));
    expect(result.items).toHaveLength(0);
  });

  it('hides drafts from suggestions', async () => {
    await createProductFixture({ title: 'Unreleased Cashmere' });
    expect(await suggestProducts('Unreleased')).toHaveLength(0);
  });

  it('hides drafts from the sitemap', async () => {
    await createProductFixture();
    expect(await listPublishedSlugs()).toHaveLength(0);
  });

  it('404s a draft by its exact slug rather than revealing it', async () => {
    const product = await createProductFixture();
    expect(await getProductBySlug(product.slug)).toBeNull();
    // The admin preview path can still reach it.
    expect(await getProductBySlug(product.slug, { includeUnpublished: true })).not.toBeNull();
  });

  it('removes an archived product from the storefront', async () => {
    const live = await publish();
    await archiveProduct(live.id, live.version, null);
    expect(await listProducts(q())).toMatchObject({ items: [] });
  });

  it('removes a soft-deleted product from the storefront', async () => {
    const live = await publish();
    await deleteProduct(live.id, null);
    expect((await listProducts(q())).items).toHaveLength(0);
  });
});

describe('keyset pagination', () => {
  it('pages without repeating or skipping', async () => {
    for (let i = 0; i < 7; i++) await publish({ title: `Paged ${i}` });

    const first = await listProducts(q({ limit: 3 }));
    expect(first.items).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();

    const second = await listProducts(q({ limit: 3, cursor: first.nextCursor! }));
    const third = await listProducts(q({ limit: 3, cursor: second.nextCursor! }));

    const ids = [...first.items, ...second.items, ...third.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(7);
    expect(third.nextCursor).toBeNull();
  });

  it('pages a price-sorted list correctly', async () => {
    for (const price of ['10.00', '20.00', '30.00', '40.00']) await publish({ price });

    const first = await listProducts(q({ limit: 2, sort: 'price_asc' }));
    const second = await listProducts(q({ limit: 2, sort: 'price_asc', cursor: first.nextCursor! }));

    const prices = [...first.items, ...second.items].map((i) => i.minPrice);
    expect(prices).toEqual([1000, 2000, 3000, 4000]);
  });

  it('rejects a malformed cursor instead of returning a wrong page', async () => {
    expect(() => decodeCursor('not-a-cursor')).toThrow(/cursor is not valid/i);
  });
});

describe('filters', () => {
  it('filters by sale', async () => {
    await publish({ title: 'Full price' });
    const reduced = await publish({ title: 'Reduced', price: '80.00', compareAtPrice: '120.00' });

    const result = await listProducts(q({ onSale: true }));
    expect(result.items.map((i) => i.id)).toEqual([reduced.id]);
  });

  it('filters by price range', async () => {
    await publish({ price: '50.00' });
    const mid = await publish({ price: '150.00' });
    await publish({ price: '500.00' });

    const result = await listProducts(q({ minPrice: '100.00', maxPrice: '200.00' }));
    expect(result.items.map((i) => i.id)).toEqual([mid.id]);
  });

  it('returns nothing for an unknown category rather than everything', async () => {
    await publish();
    const result = await listProducts(q({ category: 'does-not-exist' }));
    expect(result.items).toHaveLength(0);
  });
});

describe('search', () => {
  it('matches a plural against a singular title', async () => {
    const shirt = await publish({ title: 'Oak Linen Shirt' });
    const result = await searchProducts(q({ q: 'shirts' }));

    expect(result.strategy).toBe('full_text');
    expect(result.items.map((i) => i.id)).toContain(shirt.id);
  });

  it('falls back to fuzzy matching for a misspelling', async () => {
    const shirt = await publish({ title: 'Oak Linen Shirt' });
    const result = await searchProducts(q({ q: 'linnen shrit' }));

    expect(result.strategy).toBe('fuzzy');
    expect(result.items.map((i) => i.id)).toContain(shirt.id);
  });

  it('reports no strategy when nothing matches at all', async () => {
    await publish({ title: 'Oak Linen Shirt' });
    const result = await searchProducts(q({ q: 'xylophone concerto' }));

    expect(result.items).toHaveLength(0);
    expect(result.strategy).toBe('none');
  });

  it('treats a LIKE wildcard in a suggestion as a literal', async () => {
    await publish({ title: 'Oak Linen Shirt' });
    expect(await suggestProducts('%')).toHaveLength(0);
  });

  it('suggests on a word inside the title, not only the first one', async () => {
    await publish({ title: 'Atlas Heavyweight Hoodie' });

    // Every title in this catalogue leads with a brand word, so a shopper
    // typing the thing they actually want saw an empty list.
    const hits = await suggestProducts('hoodie');
    expect(hits.map((h) => h.title)).toContain('Atlas Heavyweight Hoodie');
  });

  it('puts a prefix match above a mid-title match', async () => {
    await publish({ title: 'Merino Beanie' });
    await publish({ title: 'Beanie, Ribbed' });

    const hits = await suggestProducts('beanie');
    expect(hits.map((h) => h.title)).toEqual(['Beanie, Ribbed', 'Merino Beanie']);
  });

  it('still suggests nothing for a term in no title', async () => {
    await publish({ title: 'Oak Linen Shirt' });
    // Matching anywhere must not become matching everything.
    expect(await suggestProducts('xylophone')).toHaveLength(0);
  });

  it('reflects a title change in search immediately', async () => {
    const product = await publish({ title: 'Original Name' });
    await updateProduct(product.id, { version: product.version, title: 'Renamed Cashmere' }, null);

    const stale = await searchProducts(q({ q: 'Original' }));
    const fresh = await searchProducts(q({ q: 'Cashmere' }));

    expect(stale.items).toHaveLength(0);
    expect(fresh.items.map((i) => i.id)).toContain(product.id);
  });
});

describe('related products', () => {
  it('suggests live products sharing a category', async () => {
    const shirts = await createCategoryFixture('Shirts');

    const a = await createProductFixture({ categoryIds: [shirts.id] });
    const b = await createProductFixture({ categoryIds: [shirts.id] });
    const draft = await createProductFixture({ categoryIds: [shirts.id] });

    await publishProduct(a.id, a.version, null);
    await publishProduct(b.id, b.version, null);

    const related = await listRelatedProducts(a.id);
    const ids = related.map((r) => r.id);

    expect(ids).toContain(b.id);
    expect(ids).not.toContain(a.id);
    expect(ids).not.toContain(draft.id);
  });
});

describe('facets', () => {
  it('counts only live products', async () => {
    const product = await publish();
    const { productAttributes, productAttributeValues } = await import('@/modules/catalog/schema');
    const { getDb } = await import('@/core/db/client');
    const db = getDb();

    const [attribute] = await db
      .insert(productAttributes)
      .values({ key: 'material', label: 'Material', scope: 'descriptive', isFilterable: true })
      .returning();

    await db
      .insert(productAttributeValues)
      .values({ productId: product.id, attributeId: attribute.id, value: 'Linen' });

    const before = await getFilterFacets();
    expect(before[0].values[0].productCount).toBe(1);

    await archiveProduct(product.id, product.version, null);
    const after = await getFilterFacets();
    expect(after).toHaveLength(0);
  });
});
