import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { listMovements } from '@/modules/inventory/repository';
import {
  movementListQuerySchema,
  type MovementListQuery,
} from '@/modules/inventory/validation';

export const runtime = 'nodejs';

/**
 * The movement ledger.
 *
 * Read-only by design. There is no PATCH and no DELETE here, and there will
 * not be: an append-only ledger that can be edited is just a table. A mistake
 * is corrected by recording a compensating movement, which leaves both the
 * error and the correction visible.
 */
export const GET = route<undefined, MovementListQuery>(
  {
    auth: 'required',
    permission: PERMISSIONS.INVENTORY_READ,
    rateLimit: POLICIES.readApi,
    schemas: { query: movementListQuerySchema },
  },
  async ({ query }) => {
    const page = await listMovements(query);
    return {
      items: page.items.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
      pagination: { page: page.page, pages: page.pages, total: page.total, limit: query.limit },
    };
  }
);
