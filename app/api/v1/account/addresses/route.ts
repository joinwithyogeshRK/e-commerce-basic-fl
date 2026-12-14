import { route } from '@/core/http/handler';
import { POLICIES } from '@/core/security/rate-limit';
import { createAddress, listAddresses } from '@/modules/identity/address-service';
import {
  createAddressSchema,
  type CreateAddressInput,
} from '@/modules/identity/address-validation';

export const runtime = 'nodejs';

/**
 * Saved delivery addresses.
 *
 * `auth: 'required'` and the owner is `principal.userId` — there is no
 * customer id in the path, the query or the body, so there is nothing an
 * attacker could change to read someone else's addresses.
 */
export const GET = route(
  { auth: 'required', rateLimit: POLICIES.readApi },
  async ({ principal }) => ({ addresses: await listAddresses(principal!.userId) })
);

export const POST = route<CreateAddressInput>(
  {
    auth: 'required',
    rateLimit: POLICIES.writeApi,
    schemas: { body: createAddressSchema },
    status: 201,
  },
  async ({ body, principal }) => ({
    address: await createAddress(principal!.userId, body),
  })
);
