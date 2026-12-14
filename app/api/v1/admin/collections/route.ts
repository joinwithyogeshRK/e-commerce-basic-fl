import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { getDb } from '@/core/db/client';
import { asc, isNull, sql } from 'drizzle-orm';
import { collectionProducts, collections } from '@/modules/catalog/schema';
import { createCollection } from '@/modules/catalog/collection-service';
import { invalidateCollection } from '@/modules/catalog/cache';
import { createCollectionSchema, type CreateCollectionInput } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

export const GET = route(
  { auth: 'required', permission: PERMISSIONS.PRODUCT_READ_ANY, rateLimit: POLICIES.readApi },
  async () => {
    const rows = await getDb()
      .select({
        id: collections.id,
        slug: collections.slug,
        title: collections.title,
        isActive: collections.isActive,
        position: collections.position,
        productCount: sql<number>`(
          select count(*)::int from ${collectionProducts} cp
          where cp.collection_id = ${collections.id}
        )`,
      })
      .from(collections)
      .where(isNull(collections.deletedAt))
      .orderBy(asc(collections.position), asc(collections.title));
    return { collections: rows.map((c) => ({ ...c, productCount: Number(c.productCount) })) };
  }
);

export const POST = route<CreateCollectionInput>(
  {
    auth: 'required',
    permission: PERMISSIONS.COLLECTION_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: createCollectionSchema },
    status: 201,
  },
  async ({ body, principal }) => {
    const collection = await createCollection(body, principal);
    invalidateCollection(collection.slug);
    return { id: collection.id, slug: collection.slug, isActive: collection.isActive };
  }
);
