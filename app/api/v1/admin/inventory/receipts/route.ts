import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { receiveStock } from '@/modules/inventory/stock-service';
import { receiveStockSchema, type ReceiveStockInput } from '@/modules/inventory/validation';

export const runtime = 'nodejs';

/**
 * Records stock physically received by Atlas & Oak.
 *
 * Idempotent: the Idempotency-Key is leased before the handler runs, so a
 * retry after a network timeout replays the original result instead of
 * adding the same delivery to stock twice. That is not a nicety — a
 * double-counted receipt oversells and is only discovered at the shelf.
 */
export const POST = route<ReceiveStockInput>(
  {
    auth: 'required',
    permission: PERMISSIONS.INVENTORY_WRITE,
    rateLimit: POLICIES.writeApi,
    idempotency: { scope: 'inventory.receipt' },
    schemas: { body: receiveStockSchema },
    status: 201,
  },
  async ({ body, principal }) => receiveStock(body, principal)
);
