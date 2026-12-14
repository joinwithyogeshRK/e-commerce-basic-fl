import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { recordDamagedStock } from '@/modules/inventory/stock-service';
import { damageStockSchema, type DamageStockInput } from '@/modules/inventory/validation';

export const runtime = 'nodejs';

/**
 * Writes off damaged or otherwise unsellable stock as `shrinkage`.
 *
 * Refuses when the quantity would eat into reserved stock. Releasing a
 * customer's hold silently is never the right answer: the order has to be
 * cancelled explicitly so somebody tells the customer.
 */
export const POST = route<DamageStockInput>(
  {
    auth: 'required',
    permission: PERMISSIONS.INVENTORY_WRITE,
    rateLimit: POLICIES.writeApi,
    idempotency: { scope: 'inventory.damage' },
    schemas: { body: damageStockSchema },
    status: 201,
  },
  async ({ body, principal }) => recordDamagedStock(body, principal)
);
