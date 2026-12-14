import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { deleteCollection, updateCollection } from '@/modules/catalog/collection-service';
import { invalidateCollection } from '@/modules/catalog/cache';
import { updateCollectionSchema, uuidSchema } from '@/modules/catalog/validation';

export const runtime = 'nodejs';

const paramsSchema = z.object({ collectionId: uuidSchema });
type Params = z.infer<typeof paramsSchema>;
type Body = z.infer<typeof updateCollectionSchema>;

export const PATCH = route<Body, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.COLLECTION_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: updateCollectionSchema, params: paramsSchema },
  },
  async ({ body, params, principal }) => {
    const collection = await updateCollection(params.collectionId, body, principal);
    invalidateCollection(collection.slug);
    return { id: collection.id, slug: collection.slug, isActive: collection.isActive };
  }
);

export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    permission: PERMISSIONS.COLLECTION_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { params: paramsSchema },
  },
  async ({ params, principal }) => {
    await deleteCollection(params.collectionId, principal);
    invalidateCollection();
    return { id: params.collectionId, deleted: true };
  }
);
