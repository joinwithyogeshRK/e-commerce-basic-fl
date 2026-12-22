import { z } from 'zod';
import type { Minor } from '@/core/money';

/**
 * Quantity-break bundle offers — the pure half.
 *
 * ── Why this file is separate from the one that reads the database ─────────
 * A listing card prices the offer for its own product, and a card is a
 * client component. Importing the reader here would pull `core/db/client`
 * — and with it `pg`, `dns` and `net` — into the browser bundle, which does
 * not merely bloat it: the build fails outright, which is how this split was
 * found. Schema and arithmetic live here; anything that touches a connection
 * lives in `bundle-offer.ts`.
 *
 * ── Why percentage tiers and not a flat price each ─────────────────────────
 * The design this follows advertises "ANY 3 FOR ₹2,997", which is a flat
 * ₹999 per item. That works there because every garment in the offer is
 * priced the same. This catalogue runs from a ₹299 sock to a ₹6,999 coat,
 * and a flat ₹999 each would *raise* the price of nine products. An offer
 * that charges more than the shelf price is not an offer.
 *
 * So a tier may be expressed either way and the flat form is clamped: a unit
 * never costs more under the offer than it does without it. The live offer
 * is configured as percentages for the reason above; the flat form exists so
 * a single-price collection can use the exact shape the reference does.
 */

export const BUNDLE_OFFER_KEY = 'promotions.bundle';

const tierSchema = z
  .object({
    /** Minimum eligible units in the bag for this tier to apply. */
    quantity: z.number().int().min(1).max(50),
    /** Basis points off each unit. 2000 = 20%. */
    percentOffBps: z.number().int().min(1).max(9000).optional(),
    /** Or a flat price per unit, in minor units. Never charged above list. */
    unitPrice: z.number().int().min(0).optional(),
  })
  .refine(
    (t) => (t.percentOffBps === undefined) !== (t.unitPrice === undefined),
    'A tier sets either a percentage or a flat unit price, not both and not neither.'
  );

export const bundleOfferSchema = z.object({
  enabled: z.boolean(),
  /** Shown on the banner, e.g. "Bundle offer". */
  label: z.string().trim().min(1).max(40),
  /** The supporting line beneath the headline. */
  blurb: z.string().trim().max(160).optional(),
  tiers: z.array(tierSchema).min(1).max(5),
  /** ISO dates. Both optional; an absent end means it runs until switched off. */
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
});

export type BundleTier = z.infer<typeof tierSchema>;
export type BundleOffer = z.infer<typeof bundleOfferSchema>;

/** A line as the discount calculation needs it. Minor units throughout. */
export type BundleLine = {
  unitPrice: Minor | number;
  quantity: number;
};

/** Tiers ascending, so "the best tier reached" is simply the last match. */
export function normaliseOffer(offer: BundleOffer): BundleOffer {
  return { ...offer, tiers: [...offer.tiers].sort((a, b) => a.quantity - b.quantity) };
}

/**
 * What one unit costs under a tier.
 *
 * The clamp is the important line: a flat tier price above the shelf price
 * would otherwise charge more for buying more.
 */
export function unitPriceUnder(tier: BundleTier, listPrice: number): number {
  if (tier.unitPrice !== undefined) return Math.min(listPrice, tier.unitPrice);
  const bps = tier.percentOffBps ?? 0;
  // Round the discount, not the price, so the two always sum back to list.
  return listPrice - Math.round((listPrice * bps) / 10_000);
}

/** The best tier the bag has reached, or null if it has reached none. */
export function tierFor(offer: BundleOffer | null, units: number): BundleTier | null {
  if (!offer) return null;
  let best: BundleTier | null = null;
  for (const tier of offer.tiers) {
    if (units >= tier.quantity) best = tier;
  }
  return best;
}

/**
 * What this bag saves under the offer, in minor units.
 *
 * Pure and synchronous on purpose, like `computeTotals` which calls it: the
 * decision about whether an offer exists belongs to the caller that can read
 * the database, and nothing here can conjure a discount from an absent
 * offer.
 *
 * Every unit in the bag counts toward the tier and every unit receives it.
 * That is the shape the design shows — "mix any wear: styles, colours and
 * sizes" — and it is also the only shape that cannot surprise someone: a
 * rule that counts a garment toward the threshold but then charges it full
 * price is the kind of thing customers write in about.
 */
export function bundleDiscountFor(
  lines: readonly BundleLine[],
  offer: BundleOffer | null
): { discount: number; tier: BundleTier | null; units: number } {
  const units = lines.reduce((n, l) => n + l.quantity, 0);
  const tier = tierFor(offer, units);
  if (!tier) return { discount: 0, tier: null, units };

  let discount = 0;
  for (const line of lines) {
    const list = Number(line.unitPrice);
    discount += (list - unitPriceUnder(tier, list)) * line.quantity;
  }

  // Cannot be negative even if a tier is misconfigured; `unitPriceUnder`
  // already clamps, and this is the second gate before it reaches money.
  return { discount: Math.max(0, discount), tier, units };
}

