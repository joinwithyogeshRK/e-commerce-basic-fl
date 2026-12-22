import { CreditCard } from 'lucide-react';
import { money } from '@/lib/format';
import { tierFor, unitPriceUnder, type BundleOffer } from '@/modules/platform/bundle-offer-math';

/**
 * The quantity-break offer, across the top of a listing.
 *
 * ── What the numbers are ───────────────────────────────────────────────────
 * Every figure here is computed from the configured tiers and a real
 * catalogue price. Nothing is typed in. The headline says what the top tier
 * saves; each card says what that tier charges per unit and what the set
 * comes to.
 *
 * ── Why a reference price is needed at all ─────────────────────────────────
 * "ANY 3 FOR ₹2,997" is only a number if every item costs the same. Ours do
 * not, so the cards are priced off one representative product — the
 * commonest price in the catalogue — and the banner says "from", because for
 * a cheaper item the saving is smaller in rupees and for a dearer one it is
 * larger. The percentage, which is the thing actually guaranteed, is stated
 * plainly beside it.
 */
export default function BundleBanner({
  offer,
  referencePrice,
  currency,
}: {
  offer: BundleOffer;
  /** A real catalogue price, in minor units, used to illustrate the tiers. */
  referencePrice: number;
  currency: string;
}) {
  const top = offer.tiers[offer.tiers.length - 1];
  if (!top) return null;

  const topUnit = unitPriceUnder(top, referencePrice);
  const topTotal = topUnit * top.quantity;

  /** Describes a tier in the words the cards use. */
  const describe = (quantity: number) => {
    const tier = tierFor(offer, quantity);
    const unit = tier ? unitPriceUnder(tier, referencePrice) : referencePrice;
    return { tier, unit, total: unit * quantity };
  };

  // One card per tier, plus a "buy 1" card for the undiscounted baseline, so
  // the saving is visible as a comparison rather than asserted.
  const cards = [1, ...offer.tiers.map((t) => t.quantity)]
    .filter((q, i, all) => all.indexOf(q) === i)
    .sort((a, b) => a - b)
    .map((quantity) => ({ quantity, ...describe(quantity) }));

  return (
    <section className="reveal relative isolate overflow-hidden border-y border-line bg-surface">
      {/* The red wash the design carries at the right edge. Decorative, and
          behind everything — `isolate` on the section keeps it from bleeding
          over the page's own stacking. */}
      <div
        aria-hidden
        className="bloom bloom-red absolute -right-32 top-1/2 h-[420px] w-[620px] -translate-y-1/2 opacity-40"
      />
      <span aria-hidden className="absolute inset-x-0 top-0 h-[2px] bg-red" />

      <div className="above-bloom shell grid items-center gap-8 py-9 lg:grid-cols-[1fr_auto] lg:gap-14 lg:py-10">
        <div>
          <p className="flex flex-wrap items-center gap-3">
            <span className="rounded-sm bg-red px-2.5 py-1 font-display text-[11px] font-bold uppercase tracking-label text-white">
              {offer.label}
            </span>
            {offer.endsAt && (
              <span className="font-sans text-[13px] text-ink-dim">
                Until{' '}
                {new Date(offer.endsAt).toLocaleDateString('en-IN', {
                  day: 'numeric',
                  month: 'long',
                })}
              </span>
            )}
          </p>

          <h2 className="mt-3.5 font-display text-[clamp(2rem,5vw,3.4rem)] font-bold uppercase leading-[0.95] text-ink-bright">
            Any {top.quantity}{' '}
            <span className="text-red">
              {top.percentOffBps !== undefined
                ? `${top.percentOffBps / 100}% off each`
                : `from ${money(topTotal / 100, currency)}`}
            </span>
          </h2>

          {offer.blurb && (
            <p className="mt-3 max-w-lg font-sans text-[14.5px] leading-relaxed text-ink-dim">
              {offer.blurb}
            </p>
          )}

          <p className="mt-5 inline-flex items-center gap-2.5 rounded-card border border-line-bright px-3.5 py-2.5">
            <CreditCard size={15} className="shrink-0 text-ink-dim" aria-hidden />
            <span className="font-sans text-[13px] text-ink">
              Applied automatically in the bag — no code needed.
            </span>
          </p>
        </div>

        {/* The tier cards. The best one is inverted, as in the design. */}
        <ul className="grid grid-cols-3 gap-2.5 lg:gap-3">
          {cards.map((c) => {
            const best = c.quantity === top.quantity;
            return (
              <li
                key={c.quantity}
                className={`relative rounded-card px-4 py-4 text-center lg:px-6 lg:py-5 ${
                  best ? 'bg-white text-black' : 'border border-line-bright bg-surface-2'
                }`}
              >
                {best && (
                  <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-sm bg-red px-2 py-0.5 font-display text-[9.5px] font-bold uppercase tracking-label text-white">
                    Best value
                  </span>
                )}
                <p
                  className={`font-display text-[10.5px] font-bold uppercase tracking-label ${
                    best ? 'text-black/55' : 'text-ink-dim'
                  }`}
                >
                  Buy {c.quantity}
                </p>
                <p
                  className={`mt-1.5 font-display text-[clamp(1.1rem,2.4vw,1.75rem)] font-bold leading-none ${
                    best ? 'text-black' : 'text-ink-bright'
                  }`}
                >
                  {money(c.unit / 100, currency)}
                </p>
                <p
                  className={`mt-1.5 font-sans text-[11px] leading-tight ${
                    best ? 'text-black/55' : 'text-ink-faint'
                  }`}
                >
                  {c.quantity === 1 ? 'usual price' : `each · ${money(c.total / 100, currency)}`}
                </p>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Stated once, plainly, rather than hidden in a tooltip: the cards are
          an illustration at one price, and the guarantee is the percentage. */}
      <p className="above-bloom shell pb-6 font-sans text-[11.5px] text-ink-faint">
        Prices shown for an item at {money(referencePrice / 100, currency)}. The discount is a
        percentage, so your saving follows what you actually put in the bag.
      </p>
    </section>
  );
}
