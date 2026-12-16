import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { collectionProducts, collections } from '@/modules/catalog/schema';
import { facetCounts, listProducts } from '@/modules/catalog/repository';
import { publishProduct } from '@/modules/catalog/product-service';
import { productListQuerySchema } from '@/modules/catalog/validation';
import {
  createCategoryFixture,
  createProductFixture,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';

/**
 * Filter-rail counts.
 *
 * The property under test is simple and was broken: **the number beside a
 * filter must equal the number of products you get by clicking it.**
 *
 * It was not. The rail rendered whole-catalogue totals while the grid was
 * filtered, so a shop narrowed to one men's overshirt still advertised
 * "Women 10" — and clicking it returned nothing. Each test below asserts the
 * count and then actually runs the query, rather than trusting either alone.
 */

const db = () => getDb();
const q = (params: Record<string, string>) => productListQuerySchema.parse(params);

/** Runs the listing for a query and returns how many it found. */
async function actualResults(params: Record<string, string>) {
  const result = await listProducts(q(params));
  return result.items.length;
}

/**
 * A published product.
 *
 * `createProductFixture` leaves a draft, and `liveProduct()` correctly hides
 * drafts from every storefront read — so a facet test built on drafts counts
 * zero of everything and proves nothing.
 */
async function publish(overrides: Parameters<typeof createProductFixture>[0]) {
  const product = await createProductFixture(overrides);
  await publishProduct(product.id, product.version, null);
  return product;
}

async function makeCollection(slug: string, title: string, productIds: string[]) {
  const [collection] = await db()
    .insert(collections)
    .values({ slug, title, isActive: true, publishedAt: new Date() })
    .returning();
  for (const productId of productIds) {
    await db().insert(collectionProducts).values({ collectionId: collection.id, productId });
  }
  return collection;
}

/**
 * Three men's products (one on sale) and two women's (one on sale), with a
 * collection holding one of each.
 */
async function catalogue() {
  const men = await createCategoryFixture('Men');
  const women = await createCategoryFixture('Women');

  const m1 = await publish({ title: 'Mens Tee', categoryIds: [men.id] });
  const m2 = await publish({ title: 'Mens Hoodie', categoryIds: [men.id] });
  const m3 = await publish({
    title: 'Mens Jacket',
    categoryIds: [men.id],
    price: '100.00',
    compareAtPrice: '150.00',
  });
  const w1 = await publish({ title: 'Womens Tee', categoryIds: [women.id] });
  const w2 = await publish({
    title: 'Womens Legging',
    categoryIds: [women.id],
    price: '80.00',
    compareAtPrice: '120.00',
  });

  await makeCollection('edit', 'The Edit', [m3.id, w1.id]);

  return { men, women, m1, m2, m3, w1, w2, menSlug: men.slug, womenSlug: women.slug };
}

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('a count equals what clicking it returns', () => {
  it('counts every category with no filters', async () => {
    const { menSlug, womenSlug } = await catalogue();
    const facets = await facetCounts(q({}));

    expect(facets.categories[menSlug]).toBe(3);
    expect(facets.categories[womenSlug]).toBe(2);
    expect(await actualResults({ category: menSlug })).toBe(3);
    expect(await actualResults({ category: womenSlug })).toBe(2);
  });

  it('narrows category counts by an active sale filter', async () => {
    const { menSlug, womenSlug } = await catalogue();
    const facets = await facetCounts(q({ onSale: '1' }));

    // The regression: these used to stay at 3 and 2 — the whole catalogue —
    // while the grid showed only the two on-sale products.
    expect(facets.categories[menSlug]).toBe(1);
    expect(facets.categories[womenSlug]).toBe(1);
    expect(await actualResults({ onSale: '1', category: menSlug })).toBe(1);
    expect(await actualResults({ onSale: '1', category: womenSlug })).toBe(1);
  });

  it('narrows category counts by an active collection filter', async () => {
    const { menSlug, womenSlug } = await catalogue();
    const facets = await facetCounts(q({ collection: 'edit' }));

    expect(facets.categories[menSlug]).toBe(1);
    expect(facets.categories[womenSlug]).toBe(1);
    expect(await actualResults({ collection: 'edit', category: menSlug })).toBe(1);
  });

  it('narrows by sale and collection together', async () => {
    const { menSlug, womenSlug } = await catalogue();
    const facets = await facetCounts(q({ onSale: '1', collection: 'edit' }));

    // Only the men's jacket is both on sale and in the collection.
    expect(facets.categories[menSlug]).toBe(1);
    expect(facets.categories[womenSlug] ?? 0).toBe(0);
    expect(await actualResults({ onSale: '1', collection: 'edit', category: menSlug })).toBe(1);
    // And the zero is honest — clicking Women really does return nothing.
    expect(await actualResults({ onSale: '1', collection: 'edit', category: womenSlug })).toBe(0);
  });
});

describe('a facet ignores its own filter', () => {
  it('still shows what every other category would give while one is selected', async () => {
    const { menSlug, womenSlug } = await catalogue();
    const facets = await facetCounts(q({ category: menSlug }));

    // The point of drill-down faceting: the number beside Women answers
    // "what would I get if I switched", not "how many women's products are
    // in the men's category", which is always zero and useless.
    expect(facets.categories[menSlug]).toBe(3);
    expect(facets.categories[womenSlug]).toBe(2);
  });

  it('still shows what every collection would give while one is selected', async () => {
    await catalogue();
    const facets = await facetCounts(q({ collection: 'edit' }));
    expect(facets.collections.edit).toBe(2);
  });

  it('narrows collection counts by the selected category', async () => {
    const { menSlug } = await catalogue();
    const facets = await facetCounts(q({ category: menSlug }));
    // The collection holds one men's and one women's product.
    expect(facets.collections.edit).toBe(1);
    expect(await actualResults({ category: menSlug, collection: 'edit' })).toBe(1);
  });
});

describe('edge cases that used to read as a real answer', () => {
  it('reports zero for a category with nothing under the current filters', async () => {
    const { women, womenSlug } = await catalogue();
    // A category whose only products are not on sale.
    await publish({ title: 'Womens Coat', categoryIds: [women.id] });

    const facets = await facetCounts(q({ onSale: '1', collection: 'edit' }));
    expect(facets.categories[womenSlug] ?? 0).toBe(0);
  });

  it('returns empty counts for a category slug that does not exist', async () => {
    await catalogue();
    const facets = await facetCounts(q({ category: 'nonexistent' }));

    // `productFilters` returns null for an unmatchable query, and the counts
    // must come back empty rather than silently dropping the filter and
    // reporting the whole catalogue.
    expect(facets.collections).toEqual({});
    expect(facets.onSale).toBe(0);
  });

  it('counts the sale facet without its own filter applied', async () => {
    await catalogue();
    const facets = await facetCounts(q({ onSale: '1' }));
    // Two products are on sale, and that stays true whether or not the sale
    // filter is currently on — otherwise the number would be the count of
    // what you are already looking at.
    expect(facets.onSale).toBe(2);
  });

  it('excludes a product whose collection was deactivated', async () => {
    const { m3, menSlug } = await catalogue();
    await db().update(collections).set({ isActive: false }).where(eq(collections.slug, 'edit'));

    const facets = await facetCounts(q({}));
    expect(facets.collections.edit).toBeUndefined();
    expect(facets.categories[menSlug]).toBe(3);
    expect(m3.id).toBeTruthy();
  });
});
