import { asc, isNull, and, eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { categories, collections } from './schema';
/** Option shapes the admin product form consumes. Defined here, in the module
 *  that produces them, so the business layer never imports from the UI. */
export type CategoryOption = { id: string; name: string; path: string; depth: number };
export type CollectionOption = { id: string; title: string };

/** Options the product form needs. Includes inactive rows: an administrator
 *  may legitimately place a product into a category that is not yet live. */
export async function loadFormOptions(): Promise<{
  categories: CategoryOption[];
  collections: CollectionOption[];
}> {
  const db = getDb();
  const [cats, cols] = await Promise.all([
    db
      .select({
        id: categories.id,
        name: categories.name,
        path: categories.path,
        depth: categories.depth,
      })
      .from(categories)
      .where(isNull(categories.deletedAt))
      .orderBy(asc(categories.path)),
    db
      .select({ id: collections.id, title: collections.title })
      .from(collections)
      .where(and(isNull(collections.deletedAt), eq(collections.isActive, true)))
      .orderBy(asc(collections.position)),
  ]);
  return { categories: cats, collections: cols };
}
