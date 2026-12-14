import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import {
  getInventorySummary,
  listInventory,
  listUntrackedVariants,
} from '@/modules/inventory/repository';
import {
  inventoryListQuerySchema,
  type InventoryListQuery,
} from '@/modules/inventory/validation';

export const runtime = 'nodejs';

/**
 * Inventory list and overview.
 *
 * `INVENTORY_READ`, which a catalog manager holds and a customer does not.
 * Stock levels are commercially sensitive and are never exposed anonymously.
 */
export const GET = route<undefined, InventoryListQuery>(
  {
    auth: 'required',
    permission: PERMISSIONS.INVENTORY_READ,
    rateLimit: POLICIES.readApi,
    schemas: { query: inventoryListQuerySchema },
  },
  async ({ query }) => {
    const [summary, page, untracked] = await Promise.all([
      getInventorySummary(),
      listInventory(query),
      listUntrackedVariants(25),
    ]);

    return {
      summary,
      items: page.items.map((r) => ({
        ...r,
        updatedAt: r.updatedAt?.toISOString() ?? null,
      })),
      // Live variants that have never been received. Reported separately
      // because "no balance row" means unknown, not zero.
      untracked,
      pagination: { page: page.page, pages: page.pages, total: page.total, limit: query.limit },
    };
  }
);
