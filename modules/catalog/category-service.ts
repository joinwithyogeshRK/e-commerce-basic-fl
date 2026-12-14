import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '@/core/db/client';
import { sqlState, violatedConstraint, withTransaction } from '@/core/db/transaction';
import { AppError } from '@/core/errors/app-error';
import type { SessionPrincipal } from '@/core/security/session';
import { diff, recordAudit } from '@/modules/platform/audit-service';
import { isValidSlug, slugify, withDiscriminator } from './slug';
import { categories, productCategories } from './schema';
import type { CreateCategoryInput, UpdateCategoryInput } from './validation';

/**
 * Category tree maintenance.
 *
 * The invariant this file exists to protect: `path` and `depth` are derived
 * values that must agree with `parent_id` for every row, always. The
 * storefront resolves a whole subtree with a prefix scan on `path`, so a
 * stale path silently hides products rather than erroring — the worst kind of
 * bug. Every parent change therefore rewrites the subtree in the same
 * transaction that changes the parent.
 */

type Actor = SessionPrincipal | null;

const MAX_DEPTH = 5;
const MAX_SLUG_ATTEMPTS = 8;

function isUniqueViolation(e: unknown, constraint: string): boolean {
  return sqlState(e) === '23505' && violatedConstraint(e) === constraint;
}

async function resolveParent(parentId: string | null | undefined, tx: Tx) {
  if (!parentId) return { path: '', depth: -1 };
  const [parent] = await tx
    .select({ id: categories.id, path: categories.path, depth: categories.depth })
    .from(categories)
    .where(and(eq(categories.id, parentId), isNull(categories.deletedAt)))
    .limit(1);
  if (!parent) throw AppError.validation('The parent category does not exist.');
  if (parent.depth + 1 > MAX_DEPTH) {
    throw AppError.validation(`A category tree may be at most ${MAX_DEPTH + 1} levels deep.`);
  }
  return parent;
}

export async function createCategory(input: CreateCategoryInput, actor: Actor) {
  if (input.slug && !isValidSlug(input.slug)) {
    throw AppError.validation('The supplied slug is not valid.');
  }
  const base = input.slug ?? slugify(input.name);
  if (!base) throw AppError.validation('A slug could not be derived. Provide one explicitly.');

  // One transaction per attempt: a unique violation aborts the transaction it
  // occurs in, so a retry inside it would fail with 25P02 instead.
  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
    const slug = attempt === 1 ? base : withDiscriminator(base, attempt);
    try {
      return await withTransaction(
        async (tx) => {
          const parent = await resolveParent(input.parentId, tx);
          const [row] = await tx
            .insert(categories)
            .values({
              parentId: input.parentId ?? null,
              slug,
              name: input.name,
              description: input.description ?? null,
              imageUrl: input.imageUrl ?? null,
              path: `${parent.path}/${slug}`,
              depth: parent.depth + 1,
              position: input.position,
              isActive: input.isActive,
              seoTitle: input.seoTitle ?? null,
              seoDescription: input.seoDescription ?? null,
            })
            .returning();

          await recordAudit(
            {
              action: 'catalog.category.created',
              resourceType: 'category',
              resourceId: row.id,
              changes: { slug, name: input.name, parentId: input.parentId ?? null },
              actor,
            },
            tx
          );
          return row;
        },
        { name: 'catalog.createCategory' }
      );
    } catch (e) {
      if (!isUniqueViolation(e, 'categories_slug_uq') || attempt === MAX_SLUG_ATTEMPTS) throw e;
    }
  }
  throw AppError.conflict('Could not allocate a unique slug. Provide one explicitly.');
}

/**
 * Rewrites `path` and `depth` for a category and everything beneath it.
 *
 * One statement, not a recursive walk in application code: a subtree move
 * must be atomic, and doing it row-by-row would leave the tree inconsistent
 * if anything failed halfway.
 */
async function rewriteSubtree(oldPath: string, newPath: string, newDepth: number, tx: Tx) {
  const depthShift = newDepth - (oldPath.split('/').length - 2);

  await tx.execute(sql`
    update ${categories}
    -- substr(), and an explicit ::int, on purpose: drizzle binds the offset as
    -- a parameter, and "substring(path from $1)" with a text-typed parameter
    -- is the REGULAR EXPRESSION form of substring. It then returns NULL for
    -- every row that does not match, which silently nulls the whole subtree.
    set path  = ${newPath} || substr(path, ${oldPath.length + 1}::int),
        depth = depth + ${depthShift},
        updated_at = now()
    where path = ${oldPath} or path like ${oldPath + '/%'}
  `);

  const [deepest] = await tx
    .select({ depth: sql<number>`max(depth)::int` })
    .from(categories)
    .where(sql`${categories.path} = ${newPath} or ${categories.path} like ${newPath + '/%'}`);

  if (Number(deepest?.depth ?? 0) > MAX_DEPTH) {
    throw AppError.validation(
      `That move would push descendants past the ${MAX_DEPTH + 1}-level limit.`
    );
  }
}

export async function updateCategory(
  categoryId: string,
  input: UpdateCategoryInput & { parentId?: string | null },
  actor: Actor
) {
  if (input.slug && !isValidSlug(input.slug)) {
    throw AppError.validation('The supplied slug is not valid.');
  }

  return withTransaction(
    async (tx) => {
      const [before] = await tx
        .select()
        .from(categories)
        .where(eq(categories.id, categoryId))
        .limit(1);
      if (!before || before.deletedAt) throw AppError.notFound('category');

      const parentChanged = 'parentId' in input && input.parentId !== before.parentId;
      const slugChanged = input.slug !== undefined && input.slug !== before.slug;

      if (parentChanged && input.parentId === categoryId) {
        throw AppError.validation('A category cannot be its own parent.');
      }

      // A category cannot be moved beneath its own descendant: that detaches
      // the subtree from the root and makes `path` meaningless.
      if (parentChanged && input.parentId) {
        const [target] = await tx
          .select({ path: categories.path })
          .from(categories)
          .where(eq(categories.id, input.parentId))
          .limit(1);
        if (target && (target.path === before.path || target.path.startsWith(before.path + '/'))) {
          throw AppError.validation('A category cannot be moved beneath one of its own descendants.');
        }
      }

      const values: Record<string, unknown> = {};
      if (input.name !== undefined) values.name = input.name;
      if (input.slug !== undefined) values.slug = input.slug;
      if (input.description !== undefined) values.description = input.description;
      if (input.imageUrl !== undefined) values.imageUrl = input.imageUrl;
      if (input.position !== undefined) values.position = input.position;
      if (input.isActive !== undefined) values.isActive = input.isActive;
      if (input.seoTitle !== undefined) values.seoTitle = input.seoTitle;
      if (input.seoDescription !== undefined) values.seoDescription = input.seoDescription;

      let newPath = before.path;
      let newDepth = before.depth;

      if (parentChanged || slugChanged) {
        const parent = await resolveParent(input.parentId ?? null, tx);
        newDepth = parent.depth + 1;
        newPath = `${parent.path}/${input.slug ?? before.slug}`;
        values.parentId = input.parentId ?? null;
        values.path = newPath;
        values.depth = newDepth;
      }

      let updated;
      try {
        [updated] = await tx
          .update(categories)
          .set({ ...values, updatedAt: new Date() })
          .where(eq(categories.id, categoryId))
          .returning();
      } catch (e) {
        if (isUniqueViolation(e, 'categories_slug_uq')) {
          throw AppError.conflict('That slug is already in use by another category.');
        }
        throw e;
      }

      if ((parentChanged || slugChanged) && before.path !== newPath) {
        await rewriteSubtree(before.path, newPath, newDepth, tx);
      }

      await recordAudit(
        {
          action: 'catalog.category.updated',
          resourceType: 'category',
          resourceId: categoryId,
          changes: diff(before as Record<string, unknown>, values),
          actor,
        },
        tx
      );
      return updated;
    },
    { name: 'catalog.updateCategory' }
  );
}

/**
 * Soft-deletes a category, refusing while anything depends on it.
 *
 * Deleting a category that still holds products would orphan them from
 * navigation without any visible symptom. The caller must reassign first —
 * the database backs this up with ON DELETE RESTRICT on the join table.
 */
export async function deleteCategory(categoryId: string, actor: Actor) {
  return withTransaction(
    async (tx) => {
      const [before] = await tx
        .select()
        .from(categories)
        .where(eq(categories.id, categoryId))
        .limit(1);
      if (!before) throw AppError.notFound('category');
      if (before.deletedAt) return;

      const [{ products: productCount }] = await tx
        .select({ products: sql<number>`count(*)::int` })
        .from(productCategories)
        .where(eq(productCategories.categoryId, categoryId));

      if (Number(productCount) > 0) {
        throw AppError.conflict(
          `This category still contains ${productCount} product(s). Reassign them first.`,
          { productCount: Number(productCount) }
        );
      }

      const [{ children }] = await tx
        .select({ children: sql<number>`count(*)::int` })
        .from(categories)
        .where(and(eq(categories.parentId, categoryId), isNull(categories.deletedAt)));

      if (Number(children) > 0) {
        throw AppError.conflict(
          `This category has ${children} subcategor(ies). Remove or move them first.`,
          { children: Number(children) }
        );
      }

      await tx
        .update(categories)
        .set({ deletedAt: new Date(), isActive: false })
        .where(eq(categories.id, categoryId));

      await recordAudit(
        {
          action: 'catalog.category.deleted',
          resourceType: 'category',
          resourceId: categoryId,
          changes: { slug: before.slug, name: before.name },
          actor,
        },
        tx
      );
    },
    { name: 'catalog.deleteCategory' }
  );
}
