import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asc, desc, eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { productImages, productVariants } from '@/modules/catalog/schema';
import {
  addProductImage,
  deleteProductImage,
  reorderProductImages,
  updateProductImage,
} from '@/modules/catalog/product-service';
import { createProductFixture, ensureRoles, resetDatabase, teardown } from '../helpers/db';

/**
 * A product's photographs.
 *
 * ── Why the main photograph is the whole subject here ──────────────────────
 * `product_images` carries a partial unique index allowing at most one
 * primary row per product, which means every operation that touches primacy
 * either does the demotion in the same transaction or throws a constraint
 * violation at whoever happened to be clicking. And the failure in the other
 * direction is worse because it is silent: a product left with photographs
 * and no primary renders as a blank card everywhere it appears, with nothing
 * in any log to say why.
 *
 * These tests are the reason the admin screen can offer a one-click "make
 * this the main photo" at all.
 */

const db = () => getDb();

const gallery = (productId: string) =>
  db()
    .select({
      id: productImages.id,
      url: productImages.url,
      alt: productImages.alt,
      isPrimary: productImages.isPrimary,
      position: productImages.position,
    })
    .from(productImages)
    .where(eq(productImages.productId, productId))
    .orderBy(asc(productImages.position), asc(productImages.id));

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('adding photographs', () => {
  it('makes the first one the main photograph without being asked', async () => {
    const product = await createProductFixture();
    const image = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    expect(image.isPrimary).toBe(true);
  });

  it('does not promote the second one over the first', async () => {
    const product = await createProductFixture();
    await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    const second = await addProductImage(product.id, { url: 'https://cdn.test/b.jpg' }, null);
    expect(second.isPrimary).toBe(false);

    const rows = await gallery(product.id);
    expect(rows.filter((r) => r.isPrimary)).toHaveLength(1);
  });

  it('puts each new photograph after the last, not on top of it', async () => {
    const product = await createProductFixture();
    for (const name of ['a', 'b', 'c']) {
      await addProductImage(product.id, { url: `https://cdn.test/${name}.jpg` }, null);
    }
    // The bug this prevents: every image defaulting to position 0, so the
    // gallery order became whichever row the database happened to return.
    expect((await gallery(product.id)).map((r) => r.position)).toEqual([0, 1, 2]);
  });

  it('records where an uploaded file was stored', async () => {
    const product = await createProductFixture();
    const image = await addProductImage(
      product.id,
      { url: 'https://blob.test/x.jpg', storageKey: 'products/p/x.jpg', width: 1200, height: 1500 },
      null
    );
    expect(image.storageKey).toBe('products/p/x.jpg');
    expect(image.width).toBe(1200);
    expect(image.height).toBe(1500);
  });
});

describe('changing the main photograph', () => {
  it('promotes one and demotes the other in the same breath', async () => {
    const product = await createProductFixture();
    const first = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    const second = await addProductImage(product.id, { url: 'https://cdn.test/b.jpg' }, null);

    await updateProductImage(product.id, second.id, { isPrimary: true }, null);

    const rows = await gallery(product.id);
    expect(rows.find((r) => r.id === second.id)?.isPrimary).toBe(true);
    expect(rows.find((r) => r.id === first.id)?.isPrimary).toBe(false);
    // The index would have rejected a second primary; this asserts the state
    // rather than trusting that no error was thrown.
    expect(rows.filter((r) => r.isPrimary)).toHaveLength(1);
  });

  it('saves a description without disturbing which one is main', async () => {
    const product = await createProductFixture();
    const image = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    await updateProductImage(product.id, image.id, { alt: 'Grey hoodie, front' }, null);

    const [row] = await gallery(product.id);
    expect(row.alt).toBe('Grey hoodie, front');
    expect(row.isPrimary).toBe(true);
  });

  it('refuses to touch an image belonging to another product', async () => {
    const a = await createProductFixture();
    const b = await createProductFixture();
    const image = await addProductImage(a.id, { url: 'https://cdn.test/a.jpg' }, null);

    await expect(updateProductImage(b.id, image.id, { isPrimary: true }, null)).rejects.toThrow();
    await expect(deleteProductImage(b.id, image.id, null)).rejects.toThrow();
    // And it is still there, untouched.
    expect(await gallery(a.id)).toHaveLength(1);
  });
});

/** The created product's variant ids, which `createProduct` does not return. */
const variantsOf = (productId: string) =>
  db()
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(eq(productVariants.productId, productId))
    .orderBy(asc(productVariants.position));

describe('pinning a photograph to a colour', () => {
  it('records the variant so the storefront can follow a colour choice', async () => {
    const product = await createProductFixture({ variants: 2 });
    const image = await addProductImage(product.id, { url: 'https://cdn.test/sand.jpg' }, null);
    const variantId = (await variantsOf(product.id))[0].id;

    await updateProductImage(product.id, image.id, { variantId }, null);

    const [row] = await db()
      .select({ variantId: productImages.variantId })
      .from(productImages)
      .where(eq(productImages.id, image.id));
    expect(row.variantId).toBe(variantId);
  });

  it('releases it back to the whole product', async () => {
    const product = await createProductFixture({ variants: 2 });
    const image = await addProductImage(
      product.id,
      { url: 'https://cdn.test/a.jpg', variantId: (await variantsOf(product.id))[0].id },
      null
    );

    await updateProductImage(product.id, image.id, { variantId: null }, null);

    const [row] = await db()
      .select({ variantId: productImages.variantId })
      .from(productImages)
      .where(eq(productImages.id, image.id));
    expect(row.variantId).toBeNull();
  });

  it('refuses a variant belonging to a different product', async () => {
    // Otherwise the gallery would key off a row the product page never
    // loads, and the image would simply never appear.
    const product = await createProductFixture();
    const other = await createProductFixture();
    const image = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);

    await expect(
      updateProductImage(
        product.id,
        image.id,
        { variantId: (await variantsOf(other.id))[0].id },
        null
      )
    ).rejects.toThrow(/does not belong/i);
  });

  it('does not disturb which photograph is main', async () => {
    const product = await createProductFixture({ variants: 2 });
    const first = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    await addProductImage(product.id, { url: 'https://cdn.test/b.jpg' }, null);

    const rows = await variantsOf(product.id);
    await updateProductImage(product.id, first.id, { variantId: rows[1].id }, null);

    const [row] = await db()
      .select({ isPrimary: productImages.isPrimary })
      .from(productImages)
      .where(eq(productImages.id, first.id));
    expect(row.isPrimary).toBe(true);
  });
});

describe('removing a photograph', () => {
  it('hands the main role to the next one rather than leaving none', async () => {
    const product = await createProductFixture();
    const first = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    await addProductImage(product.id, { url: 'https://cdn.test/b.jpg' }, null);

    await deleteProductImage(product.id, first.id, null);

    const rows = await gallery(product.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].isPrimary).toBe(true);
  });

  it('leaves a product with no photographs when the last one goes', async () => {
    const product = await createProductFixture();
    const only = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    await deleteProductImage(product.id, only.id, null);
    expect(await gallery(product.id)).toEqual([]);
  });
});

describe('reordering', () => {
  it('writes the order it was given', async () => {
    const product = await createProductFixture();
    const a = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    const b = await addProductImage(product.id, { url: 'https://cdn.test/b.jpg' }, null);
    const c = await addProductImage(product.id, { url: 'https://cdn.test/c.jpg' }, null);

    await reorderProductImages(product.id, [c.id, a.id, b.id], null);

    expect((await gallery(product.id)).map((r) => r.id)).toEqual([c.id, a.id, b.id]);
  });

  it('refuses an order containing an image from somewhere else', async () => {
    const product = await createProductFixture();
    const other = await createProductFixture();
    const mine = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    const theirs = await addProductImage(other.id, { url: 'https://cdn.test/b.jpg' }, null);

    await expect(
      reorderProductImages(product.id, [theirs.id, mine.id], null)
    ).rejects.toThrow(/do not belong/);
  });

  it('does not change which photograph is main', async () => {
    const product = await createProductFixture();
    const a = await addProductImage(product.id, { url: 'https://cdn.test/a.jpg' }, null);
    const b = await addProductImage(product.id, { url: 'https://cdn.test/b.jpg' }, null);

    await reorderProductImages(product.id, [b.id, a.id], null);

    const [primary] = await db()
      .select({ id: productImages.id })
      .from(productImages)
      .where(eq(productImages.productId, product.id))
      .orderBy(desc(productImages.isPrimary))
      .limit(1);
    expect(primary.id).toBe(a.id);
  });
});
