import { z } from 'zod';
import { route } from '@/core/http/handler';
import { AppError } from '@/core/errors/app-error';
import { POLICIES } from '@/core/security/rate-limit';
import {
  deleteAddress,
  getAddress,
  setDefaultAddress,
  updateAddress,
} from '@/modules/identity/address-service';
import {
  addressIdParamSchema,
  updateAddressSchema,
} from '@/modules/identity/address-validation';

export const runtime = 'nodejs';

type Params = z.infer<typeof addressIdParamSchema>;
type Body = z.infer<typeof updateAddressSchema> & { makeDefault?: boolean };

const bodySchema = updateAddressSchema.extend({ makeDefault: z.boolean().optional() });

/**
 * Every operation is scoped by the session's user id inside the service, so
 * naming another customer's address id returns 404 rather than their data —
 * and 404 rather than 403, so the endpoint cannot be used to discover which
 * ids exist.
 */
export const GET = route<undefined, undefined, Params>(
  {
    auth: 'required',
    rateLimit: POLICIES.readApi,
    schemas: { params: addressIdParamSchema },
  },
  async ({ params, principal }) => {
    const address = await getAddress(principal!.userId, params.addressId);
    if (!address) throw AppError.notFound('address');
    return { address };
  }
);

export const PATCH = route<Body, undefined, Params>(
  {
    auth: 'required',
    rateLimit: POLICIES.writeApi,
    schemas: { body: bodySchema, params: addressIdParamSchema },
  },
  async ({ body, params, principal }) => {
    const { makeDefault, ...rest } = body;
    const address = makeDefault
      ? await setDefaultAddress(principal!.userId, params.addressId)
      : await updateAddress(principal!.userId, params.addressId, rest);
    return { address };
  }
);

export const DELETE = route<undefined, undefined, Params>(
  {
    auth: 'required',
    rateLimit: POLICIES.writeApi,
    schemas: { params: addressIdParamSchema },
  },
  async ({ params, principal }) => deleteAddress(principal!.userId, params.addressId)
);
