import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { deleteCategory, updateCategory } from '@/modules/catalog/category-service';
import { invalidateCategory } from '@/modules/catalog/cache';
import { updateCategorySchema, uuidSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

const paramsSchema = z.object({ categoryId: uuidSchema });
type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof updateCategorySchema>;

/**
 * Updates a category. Changing the parent or slug rewrites `path` and `depth`
 * for the whole subtree in the same transaction.
 */
export const PATCH = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.CATEGORY_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: updateCategorySchema, params: paramsSchema },
  },
  async ({ body, params, principal }) => {
    const category = await updateCategory(params.categoryId, body, principal);
    invalidateCategory(category.slug);
    return { id: category.id, slug: category.slug, path: category.path, depth: category.depth };
  }
);

/** Refused while the category still holds products or subcategories. */
export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.CATEGORY_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: paramsSchema },
  },
  async ({ params, principal }) => {
    await deleteCategory(params.categoryId, principal);
    invalidateCategory();
    return { id: params.categoryId, deleted: true };
  }
);
