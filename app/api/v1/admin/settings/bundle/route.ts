import { z } from 'zod';
import { route } from '@/core/http/handler';
import { PERMISSIONS } from '@/core/security/rbac';
import { POLICIES } from '@/core/security/rate-limit';
import { getDb } from '@/core/db/client';
import { eq } from 'drizzle-orm';
import { storeSettings } from '@/modules/platform/schema';
import {
  BUNDLE_OFFER_KEY,
  bundleOfferSchema,
  readBundleOffer,
  writeBundleOffer,
} from '@/modules/platform/bundle-offer';

export const runtime = 'nodejs';

/**
 * The quantity-break offer, as an operator can change it.
 *
 * `SETTINGS_WRITE` rather than `PROMOTION_WRITE`: this changes what every
 * customer is charged at checkout, which is the same class of decision as
 * the tax rate beside it, not the same as issuing a coupon code.
 */

type Body = z.infer<typeof bundleOfferSchema>;

/**
 * Reads the row directly rather than through `readBundleOffer`.
 *
 * That function deliberately returns null for an offer that is disabled or
 * out of window, which is right for the storefront and wrong here — an
 * operator editing a scheduled offer must be able to see it.
 */
export const GET = route(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.readApi,
  },
  async () => {
    const d = getDb();
    const [row] = await d
      .select({ value: storeSettings.value })
      .from(storeSettings)
      .where(eq(storeSettings.key, BUNDLE_OFFER_KEY))
      .limit(1);

    const parsed = row ? bundleOfferSchema.safeParse(row.value) : null;
    return {
      offer: parsed?.success ? parsed.data : null,
      live: await readBundleOffer(),
      malformed: Boolean(row) && parsed?.success === false,
    };
  }
);

export const PUT = route<Body>(
  {
    auth: 'required',
    permission: PERMISSIONS.SETTINGS_WRITE,
    rateLimit: POLICIES.writeApi,
    schemas: { body: bundleOfferSchema },
  },
  async ({ body, principal }) => {
    const saved = await writeBundleOffer(body, principal);
    return { offer: saved, live: await readBundleOffer() };
  }
);
