import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { getDb } from '@/core/db/client';
import { asc } from 'drizzle-orm';
import { productAttributes } from '@/modules/catalog/schema';
import { createAttributeSchema } from '@/modules/catalog/validation';
import { AppError } from '@/core/errors/app-error';
import { recordAudit } from '@/modules/platform/audit-service';
import type { z } from 'zod';

export const runtime = 'nodejs';

type Body = z.infer<typeof createAttributeSchema>;

export const GET = route(
  { auth: 'required', permission: PERMISSIONS.PRODUCT_READ_ANY, rateLimit: POLICIES.readApi },
  async () => ({
    attributes: await getDb()
      .select()
      .from(productAttributes)
      .orderBy(asc(productAttributes.position), asc(productAttributes.label)),
  })
);

/**
 * Defines an attribute.
 *
 * `scope` decides whether it is a spec the customer reads or an option the
 * customer chooses — the two must not be conflated, so it is explicit here
 * rather than inferred from usage.
 */
export const POST = route<Body>(
  {
    auth: 'required',
    permission: PERMISSIONS.PRODUCT_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: createAttributeSchema },
    status: 201,
  },
  async ({ body, principal }) => {
    try {
      const [row] = await getDb().insert(productAttributes).values(body).returning();
      await recordAudit({
        action: 'catalog.attribute.created',
        resourceType: 'product_attribute',
        resourceId: row.id,
        changes: { key: row.key, scope: row.scope },
        actor: principal,
      });
      return { id: row.id, key: row.key, scope: row.scope };
    } catch (e) {
      if (e && typeof e === 'object' && (e as { code?: string }).code === '23505') {
        throw AppError.conflict('An attribute with that key already exists.');
      }
      throw e;
    }
  }
);
