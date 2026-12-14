import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { getDb } from '@/core/db/client';
import { asc, isNull } from 'drizzle-orm';
import { categories } from '@/modules/catalog/schema';
import { createCategory } from '@/modules/catalog/category-service';
import { invalidateCategory } from '@/modules/catalog/cache';
import { createCategorySchema, type CreateCategoryInput } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

/** Flat list including inactive categories — the admin tree builder needs both. */
export const GET = route(
  { auth: 'required', permission: PERMISSIONS.PRODUCT_READ_ANY, rateLimit: POLICIES.readApi },
  async () => {
    const rows = await getDb()
      .select({
        id: categories.id,
        parentId: categories.parentId,
        slug: categories.slug,
        name: categories.name,
        path: categories.path,
        depth: categories.depth,
        position: categories.position,
        isActive: categories.isActive,
      })
      .from(categories)
      .where(isNull(categories.deletedAt))
      .orderBy(asc(categories.path));
    return { categories: rows };
  }
);

export const POST = route<CreateCategoryInput>(
  {
    auth: 'required',
    permission: PERMISSIONS.CATEGORY_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: createCategorySchema },
    status: 201,
  },
  async ({ body, principal }) => {
    const category = await createCategory(body, principal);
    invalidateCategory(category.slug);
    return { id: category.id, slug: category.slug, path: category.path, depth: category.depth };
  }
);
