/**
 * The shop's vocabulary for the database's enum values.
 *
 * ── Why this is one file ───────────────────────────────────────────────────
 * Because the same order state is shown on the overview, in the order list
 * and on the order itself, and three copies of a translation table drift
 * into three different words for one thing. The person running the shop
 * then has to learn that "confirmed", "Paid" and "payment received" are the
 * same state, which is exactly the kind of work this rewording exists to
 * remove.
 *
 * ── Why the enums keep their own names ─────────────────────────────────────
 * The values are the database's, and renaming them would mean a migration,
 * a rewrite of every query and a rewrite of every test, to change words that
 * only ever appear on a screen. The schema keeps its vocabulary; the screen
 * gets the shop's. This file is the join between them.
 *
 * Every enum value must appear here. A value with no entry falls back to the
 * raw identifier, which is how `partially_shipped` would end up in front of
 * a customer-facing operator — so `tests/unit/admin-words.test.ts` asserts
 * the coverage against the schema itself.
 */

/** `orders.status` — how far along the order is overall. */
export const ORDER_STAGE: Record<string, string> = {
  pending: 'Not paid yet',
  confirmed: 'Paid',
  processing: 'Being packed',
  partially_shipped: 'Part sent',
  shipped: 'Sent',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
};

/** `orders.payment_status` — where the money is. */
export const PAYMENT_WORDS: Record<string, string> = {
  unpaid: 'Not paid',
  authorized: 'Money held',
  paid: 'Paid',
  partially_refunded: 'Part refunded',
  refunded: 'Refunded',
  failed: 'Payment failed',
};

/** `orders.fulfillment_status` — where the parcel is. */
export const DELIVERY_WORDS: Record<string, string> = {
  paid: 'Ready to pack',
  processing: 'Being packed',
  ready_to_ship: 'Packed, awaiting courier',
  shipped: 'Sent',
  in_transit: 'On the way',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  rto: 'Coming back to us',
  returned: 'Returned',
};

/** `returns.status` — where a return has got to. */
export const RETURN_WORDS: Record<string, string> = {
  requested: 'Customer asked to return',
  approved: 'Approved — waiting for the parcel',
  rejected: 'Refused',
  in_transit: 'On its way back',
  received: 'Back with us',
  refunded: 'Refunded',
  closed: 'Closed',
};

/** Looks a value up, falling back to something readable rather than blank. */
export function words(table: Record<string, string>, value: string | null | undefined): string {
  if (!value) return '—';
  return table[value] ?? value.replace(/_/g, ' ');
}
