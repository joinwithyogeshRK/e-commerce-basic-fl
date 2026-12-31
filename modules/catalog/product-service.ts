import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { Tx } from '@/core/db/client';
import { sqlState, violatedConstraint, withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import { fromNumericString } from '@/core/money';
import { removeImage } from '@/core/storage/image-store';
import { log } from '@/core/observability/context';
import type { SessionPrincipal } from '@/core/security/session';
import { diff, recordAudit } from '@/modules/platform/audit-service';
import { recomputeProductPricing, publishBlockers } from './pricing';
import { isValidSlug, slugify, withDiscriminator } from './slug';
import {
  categories,
  collectionProducts,
  collections,
  productAttributeValues,
  productCategories,
  productImages,
  productVariants,
  products,
} from './schema';
import type {
  CreateProductInput,
  CreateVariantInput,
  UpdateProductInput,
  UpdateVariantInput,
} from './validation';

/**
 * Catalogue writes.
 *
 * Every mutation here runs in one transaction and ends in an audit row
 * committed with it. Three rules are enforced in this file and nowhere else,
 * so there is exactly one place to read them:
 *
 *  1. Concurrency. Edits are guarded by `version`, compared inside the
 *     UPDATE's WHERE clause. Two administrators saving the same product
 *     cannot silently overwrite each other; the loser gets a 409 and sees
 *     the other's change before retrying.
 *  2. Pricing. `products.min_price`/`max_price`/`on_sale` are recomputed from
 *     variants on every variant write, never assigned by a caller.
 *  3. Lifecycle. draft -> active -> archived, and back to draft from either.
 *     `pending_review` exists in the enum for migration reasons and is
 *     unreachable: nothing below can produce it.
 */

type Actor = SessionPrincipal | null;
type ProductRow = typeof products.$inferSelect;
type VariantRow = typeof productVariants.$inferSelect;

const PRODUCT_STATES = {
  draft: ['active', 'archived'],
  active: ['draft', 'archived'],
  archived: ['draft'],
  pending_review: ['draft'],
} as const satisfies Record<string, readonly string[]>;

export type ProductStatus = keyof typeof PRODUCT_STATES;

function assertTransition(from: ProductStatus, to: ProductStatus): void {
  const allowed = PRODUCT_STATES[from] as readonly string[];
  if (!allowed.includes(to)) {
    throw AppError.conflict(`A ${from} product cannot move directly to ${to}.`);
  }
}

/* ------------------------------------------------------------------ *
 *  Slug allocation
 * ------------------------------------------------------------------ */

/**
 * Allocates a unique slug by trying the database, not by asking it first.
 *
 * A SELECT-then-INSERT check is a time-of-check/time-of-use race: two
 * concurrent creates both see the slug free and one hits the unique index
 * anyway. The index is the only authority, so this inserts, catches 23505 and
 * retries with a discriminator.
 */
const MAX_SLUG_ATTEMPTS = 8;

function isUniqueViolation(e: unknown, constraint?: string): boolean {
  if (sqlState(e) !== '23505') return false;
  if (!constraint) return true;
  return violatedConstraint(e) === constraint;
}

/**
 * Retries with a fresh transaction per attempt.
 *
 * A unique violation aborts the entire Postgres transaction — every
 * subsequent statement in it fails with 25P02 — so the retry cannot happen
 * inside the transaction that just failed. Each attempt therefore runs its
 * own transaction, and `insert` is handed a candidate slug.
 */
async function insertWithUniqueSlug<T>(
  base: string,
  constraint: string,
  insert: (slug: string) => Promise<T>
): Promise<T> {
  if (!base) {
    throw AppError.validation(
      'A slug could not be derived from the title. Provide one explicitly.'
    );
  }
  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
    const candidate = attempt === 1 ? base : withDiscriminator(base, attempt);
    try {
      return await insert(candidate);
    } catch (e) {
      if (!isUniqueViolation(e, constraint) || attempt === MAX_SLUG_ATTEMPTS) throw e;
    }
  }
  throw AppError.conflict('Could not allocate a unique slug. Provide one explicitly.');
}

/* ------------------------------------------------------------------ *
 *  Associations
 * ------------------------------------------------------------------ */

/**
 * Replaces a product's categories.
 *
 * Validates that every id exists first: a bad id would otherwise surface as a
 * foreign-key violation, which is a 500-shaped error for what is really a
 * caller mistake.
 */
async function setCategories(
  productId: string,
  categoryIds: string[],
  primaryCategoryId: string | null | undefined,
  tx: Tx
): Promise<void> {
  await tx.delete(productCategories).where(eq(productCategories.productId, productId));
  if (categoryIds.length === 0) return;

  const unique = [...new Set(categoryIds)];
  const found = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(inArray(categories.id, unique), isNull(categories.deletedAt)));

  if (found.length !== unique.length) {
    const known = new Set(found.map((c) => c.id));
    throw AppError.validation('One or more categories do not exist.', {
      missing: unique.filter((id) => !known.has(id)),
    });
  }

  // Exactly one primary. Defaulting to the first keeps the breadcrumb and
  // canonical URL deterministic instead of depending on row order.
  const primary = primaryCategoryId && unique.includes(primaryCategoryId) ? primaryCategoryId : unique[0];

  await tx.insert(productCategories).values(
    unique.map((categoryId) => ({ productId, categoryId, isPrimary: categoryId === primary }))
  );
}

async function setCollections(productId: string, collectionIds: string[], tx: Tx): Promise<void> {
  await tx.delete(collectionProducts).where(eq(collectionProducts.productId, productId));
  if (collectionIds.length === 0) return;

  const unique = [...new Set(collectionIds)];
  const found = await tx
    .select({ id: collections.id })
    .from(collections)
    .where(and(inArray(collections.id, unique), isNull(collections.deletedAt)));

  if (found.length !== unique.length) {
    const known = new Set(found.map((c) => c.id));
    throw AppError.validation('One or more collections do not exist.', {
      missing: unique.filter((id) => !known.has(id)),
    });
  }

  await tx
    .insert(collectionProducts)
    .values(unique.map((collectionId, i) => ({ productId, collectionId, position: i })));
}

/**
 * A variant's currency must equal its product's.
 *
 * `products.currency` is what the listing renders and what
 * `recomputeProductPricing` maintains; `product_variants.currency` is what the
 * cart, the quote and the order row carry. Nothing previously tied the two
 * together, so they drifted — and a cart assembled from drifted rows totals
 * across currencies. Enforced here because this is the one insert path both
 * `createProduct` and `addVariant` share.
 *
 * A CHECK constraint would be stronger, but Postgres CHECK cannot read another
 * table; the database-level equivalent is a trigger or a composite foreign key
 * on (product_id, currency), which needs a migration and a unique index to
 * point at. Service-level for now — see docs/ARCHITECTURE.md §33.
 */
async function assertVariantCurrency(
  productId: string,
  currencies: readonly string[],
  tx: Tx
): Promise<void> {
  const distinct = [...new Set(currencies)];
  if (distinct.length === 0) return;

  const [product] = await tx
    .select({ currency: products.currency })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);
  if (!product) throw AppError.notFound('product');

  const wrong = distinct.filter((c) => c !== product.currency);
  if (wrong.length > 0) {
    throw AppError.validation(
      `A variant must be priced in the product's currency (${product.currency}). Received: ${wrong.join(', ')}.`
    );
  }
}

async function insertVariants(
  productId: string,
  variants: CreateVariantInput[],
  tx: Tx
): Promise<void> {
  if (variants.length === 0) return;
  await assertVariantCurrency(productId, variants.map((v) => v.currency), tx);
  try {
    await tx.insert(productVariants).values(
      variants.map((v, i) => ({
        productId,
        sku: v.sku,
        title: v.title ?? null,
        price: fromNumericString(v.price),
        compareAtPrice: v.compareAtPrice ? fromNumericString(v.compareAtPrice) : null,
        currency: v.currency,
        options: v.options,
        weightGrams: v.weightGrams ?? null,
        isActive: v.isActive,
        position: v.position || i,
      }))
    );
  } catch (e) {
    if (isUniqueViolation(e, 'product_variants_sku_uq')) {
      throw AppError.conflict('That SKU already exists.');
    }
    throw e;
  }
}

/* ------------------------------------------------------------------ *
 *  Create
 * ------------------------------------------------------------------ */

export async function createProduct(input: CreateProductInput, actor: Actor) {
  const base = input.slug ?? slugify(input.title);
  if (input.slug && !isValidSlug(input.slug)) {
    throw AppError.validation('The supplied slug is not valid.');
  }

  const created = await insertWithUniqueSlug(base, 'products_slug_uq', (slug) =>
    withTransaction(
      async (tx) => {
        const [product] = await tx
          .insert(products)
          .values({
            slug,
            title: input.title,
            shortDescription: input.shortDescription ?? null,
            description: input.description ?? null,
            productType: input.productType,
            brandId: input.brandId ?? null,
            currency: input.currency,
            seoTitle: input.seoTitle ?? null,
            seoDescription: input.seoDescription ?? null,
            // Always created as a draft. A product cannot be born published:
            // publishing is a separate, permissioned, validated step.
            status: 'draft',
          })
          .returning();

        await insertVariants(product.id, input.variants, tx);
        await setCategories(product.id, input.categoryIds, input.primaryCategoryId, tx);
        await setCollections(product.id, input.collectionIds, tx);
        await recomputeProductPricing(product.id, tx);

        await recordAudit(
          {
            action: 'catalog.product.created',
            resourceType: 'product',
            resourceId: product.id,
            changes: { slug, title: input.title, variants: input.variants.length },
            actor,
          },
          tx
        );

        return product;
      },
      { name: 'catalog.createProduct' }
    )
  );

  log().info('catalog.product_created', { productId: created.id, slug: created.slug });
  return created;
}

/* ------------------------------------------------------------------ *
 *  Update
 * ------------------------------------------------------------------ */

/**
 * Applies an optimistic-concurrency update.
 *
 * The version check lives in the WHERE clause, so the comparison and the
 * write are a single atomic statement. Reading the version, comparing it in
 * JavaScript and then writing would reintroduce exactly the race this exists
 * to close.
 */
async function updateVersioned<R>(
  table: typeof products | typeof productVariants,
  id: string,
  expectedVersion: number,
  values: Record<string, unknown>,
  tx: Tx,
  label: string
): Promise<R> {
  const [row] = await tx
    .update(table)
    .set({ ...values, version: sql`${table.version} + 1`, updatedAt: new Date() })
    .where(and(eq(table.id, id), eq(table.version, expectedVersion), isNull(table.deletedAt)))
    .returning();

  if (!row) {
    // Distinguish "gone" from "changed underneath you" — they need different
    // actions from the administrator.
    const [current] = await tx
      .select({ version: table.version })
      .from(table)
      .where(eq(table.id, id))
      .limit(1);

    if (!current) throw AppError.notFound(label);
    throw AppError.conflict(
      `This ${label} was modified by someone else. Reload and reapply your changes.`,
      { expectedVersion, currentVersion: current.version }
    );
  }
  return row as R;
}

export async function updateProduct(productId: string, input: UpdateProductInput, actor: Actor) {
  if (input.slug && !isValidSlug(input.slug)) {
    throw AppError.validation('The supplied slug is not valid.');
  }

  return withTransaction(
    async (tx) => {
      const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('product');

      const values: Record<string, unknown> = {};
      if (input.title !== undefined) values.title = input.title;
      if (input.slug !== undefined) values.slug = input.slug;
      if (input.shortDescription !== undefined) values.shortDescription = input.shortDescription;
      if (input.description !== undefined) values.description = input.description;
      if (input.productType !== undefined) values.productType = input.productType;
      if (input.brandId !== undefined) values.brandId = input.brandId;
      if (input.currency !== undefined) {
        // Refused rather than cascaded. Rewriting every variant's currency
        // would leave the numbers untouched and silently restate a 220 USD
        // variant as 220 INR — a different amount of money. Repricing is the
        // administrator's decision, so this reports what is in the way.
        const [stuck] = await tx
          .select({ sku: productVariants.sku, currency: productVariants.currency })
          .from(productVariants)
          .where(
            and(
              eq(productVariants.productId, productId),
              isNull(productVariants.deletedAt),
              ne(productVariants.currency, input.currency)
            )
          )
          .limit(1);
        if (stuck) {
          throw AppError.validation(
            `Variant ${stuck.sku} is priced in ${stuck.currency}. Reprice every variant before changing the product currency to ${input.currency}.`
          );
        }
        values.currency = input.currency;
      }
      if (input.seoTitle !== undefined) values.seoTitle = input.seoTitle;
      if (input.seoDescription !== undefined) values.seoDescription = input.seoDescription;

      let updated;
      try {
        updated = await updateVersioned<ProductRow>(
          products,
          productId,
          input.version,
          values,
          tx,
          'product'
        );
      } catch (e) {
        if (isUniqueViolation(e, 'products_slug_uq')) {
          throw AppError.conflict('That slug is already in use by another product.');
        }
        throw e;
      }

      if (input.categoryIds !== undefined) {
        await setCategories(productId, input.categoryIds, input.primaryCategoryId, tx);
      }
      if (input.collectionIds !== undefined) {
        await setCollections(productId, input.collectionIds, tx);
      }

      await recordAudit(
        {
          action: 'catalog.product.updated',
          resourceType: 'product',
          resourceId: productId,
          changes: diff(before as Record<string, unknown>, values),
          actor,
        },
        tx
      );

      return updated;
    },
    { name: 'catalog.updateProduct' }
  );
}

/* ------------------------------------------------------------------ *
 *  Lifecycle
 * ------------------------------------------------------------------ */

export async function publishProduct(productId: string, version: number, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('product');

      assertTransition(before.status as ProductStatus, 'active');

      // Pricing is recomputed first: publishability depends on min_price,
      // which depends on the variants as they are right now.
      await recomputeProductPricing(productId, tx);

      const blockers = await publishBlockers(productId, tx);
      if (blockers.length > 0) {
        throw AppError.validation('This product is not ready to publish.', { blockers });
      }

      const updated = await updateVersioned<ProductRow>(
        products,
        productId,
        version,
        {
          status: 'active',
          publishedAt: before.publishedAt ?? new Date(),
          archivedAt: null,
        },
        tx,
        'product'
      );

      await recordAudit(
        {
          action: 'catalog.product.published',
          resourceType: 'product',
          resourceId: productId,
          changes: { from: before.status, to: 'active' },
          actor,
        },
        tx
      );

      return updated;
    },
    { name: 'catalog.publishProduct' }
  );
}

export async function unpublishProduct(productId: string, version: number, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('product');
      assertTransition(before.status as ProductStatus, 'draft');

      const updated = await updateVersioned<ProductRow>(
        products,
        productId,
        version,
        { status: 'draft', archivedAt: null },
        tx,
        'product'
      );

      await recordAudit(
        {
          action: 'catalog.product.unpublished',
          resourceType: 'product',
          resourceId: productId,
          changes: { from: before.status, to: 'draft' },
          actor,
        },
        tx
      );
      return updated;
    },
    { name: 'catalog.unpublishProduct' }
  );
}

/**
 * Archiving, not deleting.
 *
 * An archived product disappears from the storefront but keeps its row, so
 * historical orders referencing it still resolve to a real title and price.
 * Hard deletion of a product that has ever been ordered destroys order
 * history, which is why `deleteProduct` below refuses it.
 */
export async function archiveProduct(productId: string, version: number, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('product');
      assertTransition(before.status as ProductStatus, 'archived');

      const updated = await updateVersioned<ProductRow>(
        products,
        productId,
        version,
        { status: 'archived', archivedAt: new Date() },
        tx,
        'product'
      );

      await recordAudit(
        {
          action: 'catalog.product.archived',
          resourceType: 'product',
          resourceId: productId,
          changes: { from: before.status, to: 'archived' },
          actor,
        },
        tx
      );
      return updated;
    },
    { name: 'catalog.archiveProduct' }
  );
}

/**
 * Soft deletion.
 *
 * Sets `deleted_at` rather than removing the row. The partial unique index on
 * variant SKUs excludes deleted rows, so a deleted product's SKUs become
 * reusable while its history stays intact.
 */
export async function deleteProduct(productId: string, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
      if (!before) throw AppError.notFound('product');
      if (before.deletedAt) return before;

      const now = new Date();
      const [updated] = await tx
        .update(products)
        .set({ deletedAt: now, status: 'archived', archivedAt: before.archivedAt ?? now })
        .where(eq(products.id, productId))
        .returning();

      await tx
        .update(productVariants)
        .set({ deletedAt: now, isActive: false })
        .where(and(eq(productVariants.productId, productId), isNull(productVariants.deletedAt)));

      await recordAudit(
        {
          action: 'catalog.product.deleted',
          resourceType: 'product',
          resourceId: productId,
          changes: { slug: before.slug, title: before.title },
          actor,
        },
        tx
      );
      return updated;
    },
    { name: 'catalog.deleteProduct' }
  );
}

/**
 * Brings a deleted product back.
 *
 * ── Why delete needed an undo ──────────────────────────────────────────────
 * `deleteProduct` is a soft delete — it stamps `deleted_at` and deactivates
 * the variants, because an order's line items reference a variant and
 * erasing the row would take the order history with it. But nothing undid
 * it, so from the operator's side "Delete" was permanent: a product removed
 * by a mis-click could only come back by hand, in SQL. A reversible
 * operation with no way to reverse it is a destructive one wearing a
 * friendlier word.
 *
 * ── Why it comes back as a DRAFT ───────────────────────────────────────────
 * Two reasons, and the second was found by a test rather than by thinking.
 *
 * It must not come back `active`: that would republish the product to the
 * storefront the instant somebody undid a mistake, a second surprise on top
 * of the first. Restoring puts the row back; it does not decide the thing
 * should be on sale.
 *
 * It must not come back `archived` either, which is what this did first.
 * `PRODUCT_STATES` deliberately forbids `archived -> active` — an archived
 * product has to pass back through draft — so restoring to archived left
 * the operator holding a product they had restored and could not publish,
 * with "A archived product cannot move directly to active." as the only
 * explanation. Draft is the state that is both off the storefront and
 * one step from being on it.
 *
 * ── Why the variants come back active ──────────────────────────────────────
 * `deleteProduct` stamps `deleted_at` AND sets `is_active` to false in one
 * write, so restore reverses both. Clearing only `deleted_at` — which this
 * did first — gave the product its variants back with none of them
 * sellable, and publishing then failed with "This product is not ready to
 * publish" on a product that looked complete. Found by a test, not by
 * reading it.
 *
 * The imprecision is acknowledged: a variant deliberately switched off
 * before the product was deleted comes back on, because nothing records
 * which of the two writes turned it off. Recording that is a column and a
 * migration for an undo path, and the colours-and-sizes screen can switch
 * one back off in a click. A restored product that cannot be sold is the
 * worse failure.
 */
export async function restoreProduct(productId: string, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx.select().from(products).where(eq(products.id, productId)).limit(1);
      if (!before) throw AppError.notFound('product');
      if (!before.deletedAt) return before;

      const [updated] = await tx
        .update(products)
        .set({ deletedAt: null, status: 'draft', archivedAt: null, updatedAt: new Date() })
        .where(eq(products.id, productId))
        .returning();

      await tx
        .update(productVariants)
        .set({ deletedAt: null, isActive: true })
        .where(eq(productVariants.productId, productId));

      await recordAudit(
        {
          action: 'catalog.product.restored',
          resourceType: 'product',
          resourceId: productId,
          changes: { slug: before.slug, title: before.title, restoredTo: 'draft' },
          actor,
        },
        tx
      );
      return updated;
    },
    { name: 'catalog.restoreProduct' }
  );
}

/* ------------------------------------------------------------------ *
 *  Variants
 * ------------------------------------------------------------------ */

export async function addVariant(productId: string, input: CreateVariantInput, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [product] = await tx
        .select({ id: products.id, deletedAt: products.deletedAt })
        .from(products)
        .where(eq(products.id, productId))
        .limit(1);
      if (!product || product.deletedAt) throw AppError.notFound('product');

      await insertVariants(productId, [input], tx);
      await recomputeProductPricing(productId, tx);

      const [variant] = await tx
        .select()
        .from(productVariants)
        .where(and(eq(productVariants.productId, productId), eq(productVariants.sku, input.sku)))
        .limit(1);

      await recordAudit(
        {
          action: 'catalog.variant.created',
          resourceType: 'product_variant',
          resourceId: variant?.id ?? null,
          changes: { productId, sku: input.sku },
          actor,
        },
        tx
      );
      return variant;
    },
    { name: 'catalog.addVariant' }
  );
}

export async function updateVariant(
  productId: string,
  variantId: string,
  input: UpdateVariantInput,
  actor: Actor
) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx
        .select()
        .from(productVariants)
        .where(and(eq(productVariants.id, variantId), eq(productVariants.productId, productId)))
        .limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('variant');

      const values: Record<string, unknown> = {};
      if (input.sku !== undefined) values.sku = input.sku;
      if (input.title !== undefined) values.title = input.title;
      if (input.price !== undefined) values.price = fromNumericString(input.price);
      if (input.compareAtPrice !== undefined) {
        values.compareAtPrice = input.compareAtPrice ? fromNumericString(input.compareAtPrice) : null;
      }
      if (input.currency !== undefined) {
        await assertVariantCurrency(productId, [input.currency], tx);
        values.currency = input.currency;
      }
      if (input.options !== undefined) values.options = input.options;
      if (input.weightGrams !== undefined) values.weightGrams = input.weightGrams;
      if (input.isActive !== undefined) values.isActive = input.isActive;
      if (input.position !== undefined) values.position = input.position;

      let updated;
      try {
        updated = await updateVersioned<VariantRow>(
          productVariants,
          variantId,
          input.version,
          values,
          tx,
          'variant'
        );
      } catch (e) {
        if (isUniqueViolation(e, 'product_variants_sku_uq')) {
          throw AppError.conflict('That SKU already exists.');
        }
        throw e;
      }

      await recomputeProductPricing(productId, tx);

      await recordAudit(
        {
          action: 'catalog.variant.updated',
          resourceType: 'product_variant',
          resourceId: variantId,
          changes: diff(before as Record<string, unknown>, values),
          actor,
        },
        tx
      );
      return updated;
    },
    { name: 'catalog.updateVariant' }
  );
}

/**
 * Removes a variant, refusing to remove the last active one on a live product.
 *
 * An active product with no purchasable variant is a page that cannot be
 * bought from. The database CHECK cannot express "across sibling rows", so
 * the rule lives here and the publish path enforces the same invariant.
 */
export async function deleteVariant(productId: string, variantId: string, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx
        .select()
        .from(productVariants)
        .where(and(eq(productVariants.id, variantId), eq(productVariants.productId, productId)))
        .limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('variant');

      const [product] = await tx
        .select({ status: products.status })
        .from(products)
        .where(eq(products.id, productId))
        .limit(1);

      const [{ count }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(productVariants)
        .where(
          and(
            eq(productVariants.productId, productId),
            eq(productVariants.isActive, true),
            isNull(productVariants.deletedAt)
          )
        );

      if (product?.status === 'active' && Number(count) <= 1 && before.isActive) {
        throw AppError.conflict(
          'A published product must keep at least one active variant. Archive the product instead.'
        );
      }

      await tx
        .update(productVariants)
        .set({ deletedAt: new Date(), isActive: false })
        .where(eq(productVariants.id, variantId));

      await recomputeProductPricing(productId, tx);

      await recordAudit(
        {
          action: 'catalog.variant.deleted',
          resourceType: 'product_variant',
          resourceId: variantId,
          changes: { productId, sku: before.sku },
          actor,
        },
        tx
      );
    },
    { name: 'catalog.deleteVariant' }
  );
}

/* ------------------------------------------------------------------ *
 *  Default variant
 * ------------------------------------------------------------------ */

/**
 * Derives a SKU from the product slug: `silk-scarf` -> `SILK-SCARF`.
 * Slug characters are already within the SKU charset, so no escaping is
 * needed; uniqueness is settled by the index, not by this function.
 */
function skuFromSlug(slug: string, attempt: number): string {
  const base = slug.toUpperCase().slice(0, 70).replace(/-+$/g, '');
  return attempt === 1 ? base : `${base}-${attempt}`;
}

/**
 * Gives a product exactly one option-less purchasable variant.
 *
 * Some things Atlas & Oak sells have nothing to choose: a one-size scarf, a
 * standard necklace, a single-finish wallet. Price lives on the variant, not
 * the product, because the variant is what a customer buys and what stock is
 * held against — so such a product still needs a variant row. Before this,
 * publishing one meant hand-creating a dummy variant.
 *
 * This creates a GENUINE variant: a real unique SKU, its own price, its own
 * inventory and reservation behaviour. It is not a placeholder and it takes
 * no shortcut around variant-level pricing or stock.
 *
 * Idempotent. If the product already has any live variant, that variant is
 * returned untouched and nothing is created — a retried request, a
 * double-clicked button or a replayed job cannot produce a second default.
 * The check and the insert share one transaction, so two concurrent callers
 * cannot both pass the check; the partial unique index on SKU is the backstop.
 */
export async function ensureDefaultVariant(
  productId: string,
  input: { price: string; compareAtPrice?: string | null; sku?: string | null },
  actor: Actor
): Promise<{ variant: VariantRow; created: boolean }> {
  const MAX_SKU_ATTEMPTS = 8;

  for (let attempt = 1; attempt <= MAX_SKU_ATTEMPTS; attempt++) {
    try {
      return await withTransaction(
        async (tx) => {
          const [product] = await tx
            .select({
              id: products.id,
              slug: products.slug,
              deletedAt: products.deletedAt,
              // Inherited below. Omitting it let the column default ('INR')
              // stand while the product said something else, which is how the
              // seeded cashmere scarf ended up as a ₹220 variant on a USD
              // product and rendered as "$220.00" in the listing.
              currency: products.currency,
            })
            .from(products)
            .where(eq(products.id, productId))
            .limit(1);
          if (!product || product.deletedAt) throw AppError.notFound('product');

          // Idempotency: any surviving variant means this product is already
          // served, whether it has options or not.
          const existing = await tx
            .select()
            .from(productVariants)
            .where(
              and(eq(productVariants.productId, productId), isNull(productVariants.deletedAt))
            )
            .limit(1);

          if (existing.length > 0) return { variant: existing[0], created: false };

          const [variant] = await tx
            .insert(productVariants)
            .values({
              productId,
              sku: input.sku?.trim() || skuFromSlug(product.slug, attempt),
              title: null,
              price: fromNumericString(input.price),
              compareAtPrice: input.compareAtPrice
                ? fromNumericString(input.compareAtPrice)
                : null,
              currency: product.currency,
              // No options: this is precisely what marks it as the product's
              // single, unchoosable variant, and what the storefront reads to
              // decide not to render a selector.
              options: {},
              isActive: true,
              position: 0,
            })
            .returning();

          await recomputeProductPricing(productId, tx);

          await recordAudit(
            {
              action: 'catalog.variant.default_created',
              resourceType: 'product_variant',
              resourceId: variant.id,
              changes: { productId, sku: variant.sku },
              actor,
            },
            tx
          );

          return { variant, created: true };
        },
        { name: 'catalog.ensureDefaultVariant' }
      );
    } catch (e) {
      // A caller-supplied SKU that collides is their mistake, not something
      // to silently rename.
      if (input.sku) {
        if (isUniqueViolation(e, 'product_variants_sku_uq')) {
          throw AppError.conflict('That SKU already exists.');
        }
        throw e;
      }
      if (!isUniqueViolation(e, 'product_variants_sku_uq') || attempt === MAX_SKU_ATTEMPTS) throw e;
    }
  }

  throw AppError.conflict('Could not allocate a unique SKU. Provide one explicitly.');
}

/* ------------------------------------------------------------------ *
 *  Attribute values
 * ------------------------------------------------------------------ */

export async function setProductAttributeValues(
  productId: string,
  values: { attributeId: string; value: string }[],
  actor: Actor
) {
  return withTransaction(
    async (tx) => {
      await tx
        .delete(productAttributeValues)
        .where(eq(productAttributeValues.productId, productId));

      if (values.length > 0) {
        // De-duplicate before insert: the unique index would reject a repeated
        // (product, attribute, value) and fail the whole statement.
        const seen = new Set<string>();
        const rows = values.filter((v) => {
          const key = `${v.attributeId}:${v.value}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        await tx.insert(productAttributeValues).values(rows.map((v) => ({ productId, ...v })));
      }

      await recordAudit(
        {
          action: 'catalog.product.attributes_set',
          resourceType: 'product',
          resourceId: productId,
          changes: { count: values.length },
          actor,
        },
        tx
      );
    },
    { name: 'catalog.setAttributeValues' }
  );
}

/* ------------------------------------------------------------------ *
 *  Images
 * ------------------------------------------------------------------ */

/**
 * Adds a product image.
 *
 * No bytes pass through here. `url` references media hosted elsewhere; no
 * storage provider is configured, so there is no upload endpoint and this
 * cannot be used to ingest a file. See docs/ARCHITECTURE.md §20.
 */
export async function addProductImage(
  productId: string,
  input: {
    url: string;
    /** Provider-independent object key, when the file was uploaded here. */
    storageKey?: string | null;
    variantId?: string | null;
    alt?: string | null;
    role?: 'gallery' | 'swatch' | 'lifestyle' | 'size_chart';
    isPrimary?: boolean;
    position?: number;
    width?: number | null;
    height?: number | null;
  },
  actor: Actor
) {
  return withTransaction(
    async (tx) => {
      const [product] = await tx
        .select({ id: products.id, deletedAt: products.deletedAt })
        .from(products)
        .where(eq(products.id, productId))
        .limit(1);
      if (!product || product.deletedAt) throw AppError.notFound('product');

      /*
       * Position and primacy are decided here, not by the caller.
       *
       * A product's first photograph becomes its main one automatically.
       * Leaving that to whoever uploads means the common case — one picture,
       * just added — produces a product with images and no main image, which
       * the storefront renders as a blank card. Nobody would choose that, so
       * nobody is asked.
       */
      const [existing] = await tx
        .select({
          count: sql<number>`count(*)::int`,
          maxPosition: sql<number>`COALESCE(MAX(${productImages.position}), -1)::int`,
        })
        .from(productImages)
        .where(eq(productImages.productId, productId));

      const isFirst = Number(existing?.count ?? 0) === 0;
      const isPrimary = input.isPrimary || isFirst;
      const position = input.position ?? Number(existing?.maxPosition ?? -1) + 1;

      // One primary per product is a partial unique index, so the previous
      // primary must be demoted in the same transaction or the insert fails.
      if (isPrimary) {
        await tx
          .update(productImages)
          .set({ isPrimary: false })
          .where(and(eq(productImages.productId, productId), eq(productImages.isPrimary, true)));
      }

      const [image] = await tx
        .insert(productImages)
        .values({
          productId,
          variantId: input.variantId ?? null,
          url: input.url,
          storageKey: input.storageKey ?? null,
          alt: input.alt ?? null,
          role: input.role ?? 'gallery',
          isPrimary,
          position,
          width: input.width ?? null,
          height: input.height ?? null,
        })
        .returning();

      await recordAudit(
        {
          action: 'catalog.image.added',
          resourceType: 'product_image',
          resourceId: image.id,
          changes: { productId, role: image.role, isPrimary: image.isPrimary },
          actor,
        },
        tx
      );
      return image;
    },
    { name: 'catalog.addProductImage' }
  );
}

/**
 * Changes an image's description, or makes it the main one.
 *
 * ── Why "make this the main one" is an update and not a delete-and-re-add ──
 * Because re-adding loses the image's place in the gallery and its
 * description, and because the obvious alternative — letting the screen send
 * `isPrimary: true` on one row and `false` on the others — is three writes
 * that can half-succeed, leaving a product with two main photographs or
 * none. The partial unique index would reject the first case anyway; this
 * does the demotion and the promotion in one transaction so neither can
 * happen.
 */
export async function updateProductImage(
  productId: string,
  imageId: string,
  input: { alt?: string | null; isPrimary?: boolean; variantId?: string | null },
  actor: Actor
) {
  return withTransaction(
    async (tx) => {
      const [current] = await tx
        .select()
        .from(productImages)
        .where(and(eq(productImages.id, imageId), eq(productImages.productId, productId)))
        .limit(1);
      if (!current) throw AppError.notFound('image');

      if (input.isPrimary) {
        await tx
          .update(productImages)
          .set({ isPrimary: false })
          .where(and(eq(productImages.productId, productId), eq(productImages.isPrimary, true)));
      }

      const changes: Record<string, unknown> = {};
      if (input.alt !== undefined) changes.alt = input.alt ?? null;

      if (input.variantId !== undefined) {
        /*
         * A photograph belongs to a colour, and the column holds a variant.
         *
         * A garment in five sizes has five variant rows per colour, so the
         * storefront matches imagery by the swatch value rather than by the
         * exact row (`toSelectableVariants`). Any variant of the right
         * colour is therefore a correct anchor — but it must belong to THIS
         * product, or the gallery would key off a row the page never loads.
         */
        if (input.variantId) {
          const [owned] = await tx
            .select({ id: productVariants.id })
            .from(productVariants)
            .where(
              and(
                eq(productVariants.id, input.variantId),
                eq(productVariants.productId, productId)
              )
            )
            .limit(1);
          if (!owned) {
            throw AppError.validation('That colour does not belong to this product.');
          }
        }
        changes.variantId = input.variantId ?? null;
      }
      // Demoting the only main photograph would leave the product without
      // one, so this promotes and never demotes. To change which is main,
      // promote a different image.
      if (input.isPrimary) changes.isPrimary = true;

      const [updated] = await tx
        .update(productImages)
        .set({ ...changes, updatedAt: new Date() })
        .where(eq(productImages.id, imageId))
        .returning();

      await recordAudit(
        {
          action: 'catalog.image.updated',
          resourceType: 'product_image',
          resourceId: imageId,
          changes: { productId, before: { alt: current.alt, isPrimary: current.isPrimary }, after: changes },
          actor,
        },
        tx
      );

      return updated;
    },
    { name: 'catalog.updateProductImage' }
  );
}

export async function deleteProductImage(productId: string, imageId: string, actor: Actor) {
  const removed = await withTransaction(
    async (tx) => {
      const [deleted] = await tx
        .delete(productImages)
        .where(and(eq(productImages.id, imageId), eq(productImages.productId, productId)))
        .returning();
      if (!deleted) throw AppError.notFound('image');

      // Losing the primary must not leave the product without one.
      if (deleted.isPrimary) {
        const [next] = await tx
          .select({ id: productImages.id })
          .from(productImages)
          .where(eq(productImages.productId, productId))
          .orderBy(productImages.position, productImages.id)
          .limit(1);
        if (next) {
          await tx
            .update(productImages)
            .set({ isPrimary: true })
            .where(eq(productImages.id, next.id));
        }
      }

      await recordAudit(
        {
          action: 'catalog.image.deleted',
          resourceType: 'product_image',
          resourceId: imageId,
          changes: { productId, url: deleted.url },
          actor,
        },
        tx
      );

      return deleted;
    },
    { name: 'catalog.deleteProductImage' }
  );

  /*
   * The file, after the row — and outside the transaction.
   *
   * After, because a file deleted first would leave a catalogue pointing at
   * nothing if the row delete then failed; a wasted file is the cheaper
   * mistake. Outside, because object storage is a network call to a third
   * party and holding a database transaction open across it turns their
   * slow day into our lock contention.
   */
  await removeImage(removed.url, removed.storageKey);
}

export async function reorderProductImages(productId: string, order: string[], actor: Actor) {
  return withTransaction(
    async (tx) => {
      const existing = await tx
        .select({ id: productImages.id })
        .from(productImages)
        .where(eq(productImages.productId, productId));

      const known = new Set(existing.map((i) => i.id));
      const unknown = order.filter((id) => !known.has(id));
      if (unknown.length > 0) {
        throw AppError.validation('One or more images do not belong to this product.', { unknown });
      }

      for (const [position, id] of order.entries()) {
        await tx.update(productImages).set({ position }).where(eq(productImages.id, id));
      }

      await recordAudit(
        {
          action: 'catalog.image.reordered',
          resourceType: 'product',
          resourceId: productId,
          changes: { count: order.length },
          actor,
        },
        tx
      );
    },
    { name: 'catalog.reorderProductImages' }
  );
}
