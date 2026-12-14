import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { adjustStock } from '@/modules/inventory/stock-service';
import { adjustStockSchema, type AdjustStockInput } from '@/modules/inventory/validation';

export const runtime = 'nodejs';

/**
 * Corrects a balance, with a mandatory reason and note.
 *
 * The ledger keeps the correction as its own movement; it never overwrites
 * what came before. History records what happened, not merely where the
 * balance ended up.
 */
export const POST = route<AdjustStockInput>(
  {
    auth: 'required',
    permission: PERMISSIONS.INVENTORY_WRITE,
    rateLimit: POLICIES.writeApi,
    idempotency: { scope: 'inventory.adjustment' },
    schemas: { body: adjustStockSchema },
    status: 201,
  },
  async ({ body, principal }) => adjustStock(body, principal)
);
