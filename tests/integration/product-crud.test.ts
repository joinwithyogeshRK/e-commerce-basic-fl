import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { products, productVariants } from '@/modules/catalog/schema';
import {
  addProductImage,
  archiveProduct,
  createProduct,
  deleteProduct,
  publishProduct,
  restoreProduct,
  unpublishProduct,
  updateProduct,
} from '@/modules/catalog/product-service';
import { adminListProducts, getProductBySlug } from '@/modules/catalog/repository';
import { createCategoryFixture, ensureRoles, resetDatabase, teardown } from '../helpers/db';

/**
 * A product's whole life, from the admin's side.
 *
 * ── Why the full cycle and not each step alone ─────────────────────────────
 * The steps interact. Deleting deactivates the variants; restoring has to
 * decide what to do about that. Archiving must take the product off the
 * storefront without taking it out of the orders that reference it.
 * Publishing a product whose only variant was deleted would put something
 * unbuyable on sale. None of that shows up testing one operation at a time.
 *
 * ── The gap this was written for ───────────────────────────────────────────
 * Delete was one-way. `deleteProduct` stamped `deleted_at`, nothing cleared
 * it, and the admin had no screen that would even list a deleted product —
 * so a mis-click was permanent unless somebody went into SQL. A reversible
 * operation with no way to reverse it is a destructive one wearing a
 * friendlier word.
 */

const db = () => getDb();

let seq = 0;
async function newProduct(overrides: { title?: string; status?: string } = {}) {
  seq += 1;
  const suffix = `crud-${Date.now().toString(36)}-${seq}`;
  const category = await createCategoryFixture(`Cat ${suffix}`);
  return createProduct(
    {
      title: overrides.title ?? `Product ${suffix}`,
      slug: `product-${suffix}`,
      shortDescription: 'Short.',
      description: 'A full description, long enough to publish.',
      productType: 'apparel',
      brandId: null,
      currency: 'INR',
      seoTitle: null,
      seoDescription: null,
      categoryIds: [category.id],
      primaryCategoryId: category.id,
      collectionIds: [],
      variants: [
        {
          sku: `SKU-${suffix}-A`,
          title: 'Sand / M',
          price: '149900',
          compareAtPrice: null,
          currency: 'INR' as const,
          options: { size: 'M', color: 'Sand' },
          weightGrams: null,
          isActive: true,
          position: 0,
        },
      ],
    },
    null
  );
}

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('create', () => {
  it('starts as a draft, invisible to the storefront', async () => {
    const product = await newProduct();
    expect(product.status).toBe('draft');
    // `getProductBySlug` is the storefront's read and only sees live rows.
    expect(await getProductBySlug(product.slug)).toBeNull();
  });

  it('gives a duplicate slug a discriminator rather than failing', async () => {
    /*
     * Deliberate, and the opposite of what I first asserted here.
     *
     * `insertWithUniqueSlug` inserts, catches the unique violation and
     * retries with a suffix, because a SELECT-then-INSERT check is a race
     * two concurrent creates both lose. Refusing the create would push that
     * race onto the operator as a validation error on a title they chose
     * reasonably.
     */
    const first = await newProduct();
    const second = await createProduct(
      {
        title: 'Another',
        slug: first.slug,
        shortDescription: 's',
        description: 'd',
        productType: 'apparel',
        brandId: null,
        currency: 'INR',
        seoTitle: null,
        seoDescription: null,
        categoryIds: [],
        primaryCategoryId: null,
        collectionIds: [],
        variants: [],
      },
      null
    );

    expect(second.slug).not.toBe(first.slug);
    expect(second.slug.startsWith(first.slug)).toBe(true);
  });
});

describe('update', () => {
  it('changes what it is told to and leaves the rest alone', async () => {
    const product = await newProduct();
    const updated = await updateProduct(
      product.id,
      { title: 'Renamed', version: product.version },
      null
    );
    expect(updated.title).toBe('Renamed');
    expect(updated.slug).toBe(product.slug);
    expect(updated.description).toBe(product.description);
  });

  it('refuses a stale version rather than overwriting somebody else', async () => {
    const product = await newProduct();
    await updateProduct(product.id, { title: 'First', version: product.version }, null);
    // A second administrator still holding the original version.
    await expect(
      updateProduct(product.id, { title: 'Second', version: product.version }, null)
    ).rejects.toThrow();
  });
});

describe('publish and archive', () => {
  it('puts a product on the storefront and takes it off again', async () => {
    const product = await newProduct();

    const live = await publishProduct(product.id, product.version, null);
    expect(live.status).toBe('active');
    expect(await getProductBySlug(product.slug)).not.toBeNull();

    const down = await unpublishProduct(product.id, live.version, null);
    expect(down.status).toBe('draft');
    expect(await getProductBySlug(product.slug)).toBeNull();
  });

  it('archives without deleting', async () => {
    const product = await newProduct();
    const live = await publishProduct(product.id, product.version, null);
    const archived = await archiveProduct(product.id, live.version, null);

    expect(archived.status).toBe('archived');
    expect(archived.deletedAt).toBeNull();
    expect(await getProductBySlug(product.slug)).toBeNull();
  });
});

describe('delete', () => {
  it('is soft, so an order referencing it still resolves', async () => {
    const product = await newProduct();
    await deleteProduct(product.id, null);

    const [row] = await db().select().from(products).where(eq(products.id, product.id));
    // The row survives. Erasing it would take the line items of every order
    // that bought it, which is the order history.
    expect(row).toBeTruthy();
    expect(row.deletedAt).not.toBeNull();
    expect(row.status).toBe('archived');
  });

  it('takes the variants out of circulation', async () => {
    const product = await newProduct();
    await deleteProduct(product.id, null);

    const live = await db()
      .select()
      .from(productVariants)
      .where(and(eq(productVariants.productId, product.id), isNull(productVariants.deletedAt)));
    expect(live).toHaveLength(0);
  });

  it('hides it from the admin list unless asked for', async () => {
    const product = await newProduct();
    await deleteProduct(product.id, null);

    const hidden = await adminListProducts({ limit: 50, includeDeleted: false });
    expect(hidden.items.map((p) => p.id)).not.toContain(product.id);

    const shown = await adminListProducts({ limit: 50, includeDeleted: true });
    expect(shown.items.map((p) => p.id)).toContain(product.id);
  });

  it('is idempotent', async () => {
    const product = await newProduct();
    const first = await deleteProduct(product.id, null);
    const second = await deleteProduct(product.id, null);
    // The second must not move the timestamp — that would make "when was
    // this deleted" a lie every time somebody pressed it twice.
    expect(second.deletedAt?.getTime()).toBe(first.deletedAt?.getTime());
  });
});

describe('restore', () => {
  it('brings it back', async () => {
    const product = await newProduct();
    await deleteProduct(product.id, null);

    const restored = await restoreProduct(product.id, null);
    expect(restored.deletedAt).toBeNull();

    const listed = await adminListProducts({ limit: 50, includeDeleted: false });
    expect(listed.items.map((p) => p.id)).toContain(product.id);
  });

  it('comes back as a draft — off the storefront, but publishable', async () => {
    /*
     * Both halves matter, and the second was found by this test.
     *
     * Off the storefront, because undoing a mistake must not be a second
     * surprise. But NOT archived: `archived -> active` is forbidden, so
     * restoring to archived produced a product that could be restored and
     * then never published, which is a dead end rather than an undo.
     */
    const product = await newProduct();
    await publishProduct(product.id, product.version, null);
    await deleteProduct(product.id, null);

    const restored = await restoreProduct(product.id, null);
    expect(restored.status).toBe('draft');
    expect(await getProductBySlug(product.slug)).toBeNull();
  });

  it('gives the variants back, and gives them back SELLABLE', async () => {
    /*
     * Both halves. Clearing `deleted_at` alone returned the variants with
     * `is_active` still false, so the product came back looking whole and
     * refused to publish — "This product is not ready to publish" — because
     * nothing in it could be bought.
     */
    const product = await newProduct();
    await deleteProduct(product.id, null);
    await restoreProduct(product.id, null);

    const live = await db()
      .select()
      .from(productVariants)
      .where(and(eq(productVariants.productId, product.id), isNull(productVariants.deletedAt)));
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((v) => v.isActive)).toBe(true);
  });

  it('can be published again afterwards', async () => {
    const product = await newProduct();
    await deleteProduct(product.id, null);
    const restored = await restoreProduct(product.id, null);

    await publishProduct(product.id, restored.version, null);
    expect(await getProductBySlug(product.slug)).not.toBeNull();
  });

  it('does nothing to a product that was never deleted', async () => {
    const product = await newProduct();
    const same = await restoreProduct(product.id, null);
    expect(same.status).toBe(product.status);
    expect(same.deletedAt).toBeNull();
  });
});

describe('images through the cycle', () => {
  it('keeps them across delete and restore', async () => {
    const product = await newProduct();
    await addProductImage(product.id, { url: '/api/v1/media/catalogue/abc.jpg' }, null);

    await deleteProduct(product.id, null);
    await restoreProduct(product.id, null);
    await publishProduct(product.id, (await currentVersion(product.id)), null);

    const live = await getProductBySlug(product.slug);
    expect(live?.images ?? []).toHaveLength(1);
    /*
     * Six round trips to a database in another region — create, image,
     * delete, restore, version read, publish, read back — which overruns
     * the thirty-second default from a laptop. Raised here rather than
     * globally: a sixty-second default would hide a genuinely slow query
     * everywhere else.
     */
  }, 90_000);
});

async function currentVersion(productId: string): Promise<number> {
  const [row] = await db()
    .select({ version: products.version })
    .from(products)
    .where(eq(products.id, productId));
  return row.version;
}
