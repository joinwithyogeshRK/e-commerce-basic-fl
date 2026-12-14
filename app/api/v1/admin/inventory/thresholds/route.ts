import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { updateStockThresholds } from '@/modules/inventory/threshold-service';
import {
  updateThresholdsSchema,
  type UpdateThresholdsInput,
} from '@/modules/inventory/validation';

export const runtime = 'nodejs';

/**
 * Configures safety stock and reorder point for a variant.
 *
 * `INVENTORY_WRITE`, the same permission stock changes require: raising
 * safety stock removes units from sale just as surely as writing them off,
 * so it is not a read-level action.
 *
 * No Idempotency-Key, unlike the receipt and write-off endpoints. Those add
 * or subtract, so a replay must be suppressed. This sets absolute values, so
 * applying the same request twice leaves exactly the same state — it is
 * idempotent by construction and a key would add ceremony without safety.
 */
export const PATCH = route<UpdateThresholdsInput>(
  {
    auth: 'required',
    permission: PERMISSIONS.INVENTORY_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: updateThresholdsSchema },
  },
  async ({ body, principal }) => updateStockThresholds(body, principal)
);
