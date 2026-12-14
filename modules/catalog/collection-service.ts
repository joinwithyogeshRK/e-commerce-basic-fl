import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Tx } from '@/core/db/client';
import { sqlState, violatedConstraint, withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import type { SessionPrincipal } from '@/core/security/session';
import { diff, recordAudit } from '@/modules/platform/audit-service';
import { isValidSlug, slugify, withDiscriminator } from './slug';
import { collectionProducts, collections, products } from './schema';
import type { CreateCollectionInput, UpdateCollectionInput } from './validation';

/**
 * Editorial collections.
 *
 * Collections overlap by design — a product can sit in "New Season" and
 * "Linen" at once — so unlike categories there is no tree, no path and no
 * exclusivity rule. Membership order is explicit (`position`), because
 * merchandising is a human decision, not a sort.
 */

type Actor = SessionPrincipal | null;
const MAX_SLUG_ATTEMPTS = 8;

function isUniqueViolation(e: unknown, constraint: string): boolean {
  return sqlState(e) === '23505' && violatedConstraint(e) === constraint;
}

async function setMembers(collectionId: string, productIds: string[], tx: Tx) {
  await tx.delete(collectionProducts).where(eq(collectionProducts.collectionId, collectionId));
  if (productIds.length === 0) return;

  const unique = [...new Set(productIds)];
  const found = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(inArray(products.id, unique), isNull(products.deletedAt)));

  if (found.length !== unique.length) {
    const known = new Set(found.map((p) => p.id));
    throw AppError.validation('One or more products do not exist.', {
      missing: unique.filter((id) => !known.has(id)),
    });
  }

  await tx
    .insert(collectionProducts)
    .values(unique.map((productId, position) => ({ collectionId, productId, position })));
}

export async function createCollection(input: CreateCollectionInput, actor: Actor) {
  if (input.slug && !isValidSlug(input.slug)) {
    throw AppError.validation('The supplied slug is not valid.');
  }
  const base = input.slug ?? slugify(input.title);
  if (!base) throw AppError.validation('A slug could not be derived. Provide one explicitly.');

  // One transaction per attempt — see createCategory for why.
  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
    const slug = attempt === 1 ? base : withDiscriminator(base, attempt);
    try {
      return await withTransaction(
        async (tx) => {
          const [row] = await tx
            .insert(collections)
            .values({
              slug,
              title: input.title,
              description: input.description ?? null,
              heroImageUrl: input.heroImageUrl ?? null,
              isActive: input.isActive,
              position: input.position,
              seoTitle: input.seoTitle ?? null,
              seoDescription: input.seoDescription ?? null,
              publishedAt: input.isActive ? new Date() : null,
            })
            .returning();

          await setMembers(row.id, input.productIds, tx);

          await recordAudit(
            {
              action: 'catalog.collection.created',
              resourceType: 'collection',
              resourceId: row.id,
              changes: { slug, title: input.title, products: input.productIds.length },
              actor,
            },
            tx
          );
          return row;
        },
        { name: 'catalog.createCollection' }
      );
    } catch (e) {
      if (!isUniqueViolation(e, 'collections_slug_uq') || attempt === MAX_SLUG_ATTEMPTS) throw e;
    }
  }
  throw AppError.conflict('Could not allocate a unique slug. Provide one explicitly.');
}

export async function updateCollection(
  collectionId: string,
  input: UpdateCollectionInput,
  actor: Actor
) {
  if (input.slug && !isValidSlug(input.slug)) {
    throw AppError.validation('The supplied slug is not valid.');
  }

  return withTransaction(
    async (tx) => {
      const [before] = await tx
        .select()
        .from(collections)
        .where(eq(collections.id, collectionId))
        .limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('collection');

      const values: Record<string, unknown> = {};
      if (input.title !== undefined) values.title = input.title;
      if (input.slug !== undefined) values.slug = input.slug;
      if (input.description !== undefined) values.description = input.description;
      if (input.heroImageUrl !== undefined) values.heroImageUrl = input.heroImageUrl;
      if (input.position !== undefined) values.position = input.position;
      if (input.seoTitle !== undefined) values.seoTitle = input.seoTitle;
      if (input.seoDescription !== undefined) values.seoDescription = input.seoDescription;
      if (input.isActive !== undefined) {
        values.isActive = input.isActive;
        // First activation stamps publishedAt; deactivating keeps it, so the
        // original publish date survives a temporary unpublish.
        if (input.isActive && !before.publishedAt) values.publishedAt = new Date();
      }

      let updated;
      try {
        [updated] = await tx
          .update(collections)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(collections.id, collectionId))
          .returning();
      } catch (e) {
        if (isUniqueViolation(e, 'collections_slug_uq')) {
          throw AppError.conflict('That slug is already in use by another collection.');
        }
        throw e;
      }

      if (input.productIds !== undefined) await setMembers(collectionId, input.productIds, tx);

      await recordAudit(
        {
          action: 'catalog.collection.updated',
          resourceType: 'collection',
          resourceId: collectionId,
          changes: diff(before as Record<string, unknown>, values),
          actor,
        },
        tx
      );
      return updated;
    },
    { name: 'catalog.updateCollection' }
  );
}

export async function deleteCollection(collectionId: string, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx
        .select()
        .from(collections)
        .where(eq(collections.id, collectionId))
        .limit(1);
      if (!before) throw AppError.notFound('collection');
      if (before.deletedAt) return;

      // Membership rows are safe to remove: a collection is merchandising, so
      // deleting it loses no product data and no order history.
      await tx.delete(collectionProducts).where(eq(collectionProducts.collectionId, collectionId));
      await tx
        .update(collections)
        .set({ deletedAt: new Date(), isActive: false })
        .where(eq(collections.id, collectionId));

      await recordAudit(
        {
          action: 'catalog.collection.deleted',
          resourceType: 'collection',
          resourceId: collectionId,
          changes: { slug: before.slug, title: before.title },
          actor,
        },
        tx
      );
    },
    { name: 'catalog.deleteCollection' }
  );
}
