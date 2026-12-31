import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import {
  DEFAULT_IDENTITY,
  clearStorefrontIdentity,
  hasStoredIdentity,
  readStorefrontIdentity,
  storefrontIdentitySchema,
  writeStorefrontIdentity,
} from '@/modules/platform/storefront-identity';

export const runtime = 'nodejs';

/**
 * The shop's own name and words.
 *
 * `SETTINGS_WRITE`, because this is what the storefront calls itself — the
 * same class of decision as the tax rate, not the same as editing a product.
 */

type Body = z.infer<typeof storefrontIdentitySchema>;

export const GET = route(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.readApi,
  },
  async () => ({
    identity: await readStorefrontIdentity(),
    defaults: DEFAULT_IDENTITY,
    // Tells the form whether it is showing a saved value or the shipped one.
    customised: await hasStoredIdentity(),
  })
);

export const PUT = route<Body>(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: storefrontIdentitySchema },
  },
  async ({ body, principal }) => ({
    identity: await writeStorefrontIdentity(body, principal),
    customised: true,
  })
);

/** Puts the shop back to the text it shipped with. */
export const DELETE = route(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
  },
  async ({ principal }) => {
    await clearStorefrontIdentity(principal);
    return { identity: DEFAULT_IDENTITY, customised: false };
  }
);
