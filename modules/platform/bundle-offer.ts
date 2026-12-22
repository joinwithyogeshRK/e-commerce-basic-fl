import { eq } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { log } from '@/core/observability/context';
import type { SessionPrincipal } from '@/core/security/session';
import { storeSettings } from '@/modules/platform/schema';
import { recordAudit } from '@/modules/platform/audit-service';
import {
  BUNDLE_OFFER_KEY,
  bundleOfferSchema,
  normaliseOffer,
  type BundleOffer,
} from '@/modules/platform/bundle-offer-math';

/**
 * Reading and writing the bundle offer.
 *
 * ── Why it lives in store_settings ─────────────────────────────────────────
 * Same reasoning as the tax rate beside it. A bundle is a merchandising
 * decision with a date attached — it starts on a Friday and ends on a Sunday
 * — and "redeploy the site" is the wrong answer to "the sale is over". Every
 * write is audited, because this decides how much a customer is charged.
 *
 * ── What it deliberately does not do ───────────────────────────────────────
 * Default to an offer. A missing row means no offer, not a guessed one. The
 * banner disappears and every customer pays the shelf price, which is the
 * only safe reading of "nobody has decided".
 */

export * from '@/modules/platform/bundle-offer-math';

/**
 * The offer as stored, or null when none is configured or it is out of
 * window.
 *
 * Returns null rather than throwing on a malformed row, for the same reason
 * the checkout policy does: a settings table that takes the shop down
 * because one JSON value drifted is worse than one that logs loudly and
 * charges full price.
 */
export async function readBundleOffer(
  exec: Executor = getDb(),
  now: Date = new Date()
): Promise<BundleOffer | null> {
  const d = exec as ReturnType<typeof getDb>;

  const [row] = await d
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(eq(storeSettings.key, BUNDLE_OFFER_KEY))
    .limit(1);

  if (!row) return null;

  const parsed = bundleOfferSchema.safeParse(row.value);
  if (!parsed.success) {
    log().error('bundle_offer.malformed', { issues: parsed.error.issues.length });
    return null;
  }

  const offer = parsed.data;
  if (!offer.enabled) return null;
  if (offer.startsAt && new Date(offer.startsAt) > now) return null;
  if (offer.endsAt && new Date(offer.endsAt) < now) return null;

  return normaliseOffer(offer);
}

/**
 * Writes the offer, with an audit entry naming the actor.
 *
 * The previous value is captured before the write so the entry records what
 * changed rather than only what it became.
 */
export async function writeBundleOffer(
  offer: BundleOffer,
  actor: SessionPrincipal | null,
  exec: Executor = getDb()
): Promise<BundleOffer> {
  const d = exec as ReturnType<typeof getDb>;
  const parsed = bundleOfferSchema.parse(offer);

  const [before] = await d
    .select({ value: storeSettings.value })
    .from(storeSettings)
    .where(eq(storeSettings.key, BUNDLE_OFFER_KEY))
    .limit(1);

  await d
    .insert(storeSettings)
    .values({ key: BUNDLE_OFFER_KEY, value: parsed, updatedBy: actor?.userId ?? null })
    .onConflictDoUpdate({
      target: storeSettings.key,
      set: { value: parsed, updatedBy: actor?.userId ?? null, updatedAt: new Date() },
    });

  await recordAudit(
    {
      actor,
      action: 'settings.bundle_offer_updated',
      resourceType: 'store_setting',
      changes: { before: before?.value ?? null, after: parsed },
    },
    d
  );

  log().info('settings.bundle_offer_updated', {
    enabled: parsed.enabled,
    tiers: parsed.tiers.length,
  });

  return normaliseOffer(parsed);
}
