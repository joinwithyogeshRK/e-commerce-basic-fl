'use client';

import { useState } from 'react';
import { ChevronDown, Ruler } from 'lucide-react';
import { withArticles, type Availability } from '@/modules/catalog/variant-options';

/**
 * Stock line, size guide and height-based suggestion.
 *
 * ── What this will not do ──────────────────────────────────────────────────
 * Print measurements. The reference's size guide lists chest and length in
 * centimetres; our catalogue has no such field — products carry a material,
 * a care instruction and a fit, and nothing else. Inventing a chest
 * measurement would be inventing the garment, and a shopper who orders to a
 * number we made up finds out when it arrives. So the guide shows what the
 * product actually states and says plainly that measurements are not
 * published yet.
 *
 * The suggestion has the same shape of problem. The reference says "Most guys
 * your height pick S", which is a claim about other customers' behaviour —
 * we have no such data, and with zero orders we could not have it. What is
 * offered instead is a mapping from height to the sizes this product is
 * actually made in, worded as a suggestion rather than as evidence.
 */

type Props = {
  /** Available sizes in catalogue order, e.g. XS → XXL. */
  sizes: string[];
  selected: string | null;
  onPick: (size: string) => void;
  /** The product's own stated fit, if it has one. */
  fit?: string | null;
  /**
   * Whether the current selection can be bought.
   *
   * Three-valued on purpose. This took a boolean derived from
   * `variant?.isActive`, which is false both when a combination is sold out
   * AND when the shopper simply has not picked a colour yet — so choosing a
   * size first printed a red "Unavailable" against a size with stock.
   */
  availability: Availability;
  /** Dimensions still unchosen, so the line can say what is missing. */
  missing: string[];
};

/** Height bands, coarse enough to be honest about what they can tell you. */
const BANDS = ['Under 5′6″', '5′6″–5′9″', '5′9″–6′0″', '6′0″+'];

/**
 * Spreads the bands across whatever sizes exist.
 *
 * A product made in two sizes should not pretend to four recommendations, so
 * the index is scaled by the number available rather than assuming a
 * standard XS–XL run.
 */
function suggestionFor(index: number, sizes: string[]): string | null {
  if (sizes.length === 0) return null;
  const pos = Math.round((index / (BANDS.length - 1)) * (sizes.length - 1));
  return sizes[Math.min(pos, sizes.length - 1)] ?? null;
}

export default function SizeHelp({ sizes, selected, onPick, fit, availability, missing }: Props) {
  const [guideOpen, setGuideOpen] = useState(false);
  const [band, setBand] = useState<number | null>(null);

  // Nothing useful to say about a product that comes one way.
  if (sizes.length < 2) return null;

  const suggested = band === null ? null : suggestionFor(band, sizes);

  return (
    <div className="mt-6 space-y-5">
      {/* Item 7 — what the current choice actually means. */}
      <p className="font-sans text-[13px] text-ink-dim">
        {!selected ? (
          'Choose a size to check availability'
        ) : availability === 'unknown' ? (
          // The honest answer when a colour is still outstanding. Saying
          // "Unavailable" here was a claim about stock made before anything
          // had been looked up.
          <>
            Size {selected}
            <span aria-hidden> · </span>
            choose {withArticles(missing)} to check availability
          </>
        ) : (
          <>
            <span className={availability === 'in-stock' ? 'text-ink' : 'text-red'}>
              {availability === 'in-stock' ? 'In stock' : 'Unavailable'}
            </span>
            <span aria-hidden> · </span>
            Size {selected}
          </>
        )}
      </p>

      {/* Item 9 — the guide, as a disclosure so it costs nothing when unused. */}
      <div className="border-t border-line-soft pt-5">
        <button
          type="button"
          onClick={() => setGuideOpen((v) => !v)}
          aria-expanded={guideOpen}
          className="flex items-center gap-2 font-sans text-[12.5px] uppercase tracking-label text-ink-dim underline-offset-4 transition-colors hover:text-ink-bright"
        >
          <Ruler size={14} />
          Size guide
          <ChevronDown
            size={14}
            className={`transition-transform duration-300 ${guideOpen ? 'rotate-180' : ''}`}
          />
        </button>

        {guideOpen && (
          <div className="mt-4 rounded-card border border-line bg-surface-2 p-4 animate-fade-up">
            <p className="font-sans text-[12.5px] text-ink-dim">This piece is made in</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {sizes.map((s) => (
                <span
                  key={s}
                  className="rounded-pill border border-line-bright px-3 py-1 font-display text-[12px] font-bold uppercase text-ink"
                >
                  {s}
                </span>
              ))}
            </div>
            {fit && (
              <p className="mt-3 font-sans text-[12.5px] text-ink">
                Fit: <span className="text-ink-bright">{fit}</span>
              </p>
            )}
            <p className="mt-3 font-sans text-[12px] leading-relaxed text-ink-faint">
              Garment measurements are not published for this piece yet. If you
              are between sizes, the fit above is the best guide.
            </p>
          </div>
        )}
      </div>

      {/* Item 8 — a suggestion, clearly labelled as one. */}
      <div className="rounded-card border border-line bg-surface-2 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-display text-[14px] font-bold uppercase text-ink-bright">
              Not sure? Find your size
            </p>
            <p className="mt-0.5 font-sans text-[12.5px] text-ink-dim">
              Pick your height and we will suggest a starting point.
            </p>
          </div>
          <span className="shrink-0 rounded-pill bg-amber/15 px-2.5 py-1 font-sans text-[10.5px] font-semibold uppercase tracking-label text-amber">
            10 sec
          </span>
        </div>

        <fieldset className="mt-4">
          <legend className="label">Your height</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {BANDS.map((label, i) => {
              const picked = band === i;
              return (
                <button
                  key={label}
                  type="button"
                  onClick={() => setBand(i)}
                  aria-pressed={picked}
                  className={`rounded-card border px-2 py-2.5 text-center transition-colors ${
                    picked
                      ? 'border-white bg-white text-black'
                      : 'border-line-bright text-ink hover:border-white'
                  }`}
                >
                  <span className="block font-sans text-[12.5px] leading-tight">{label}</span>
                  <span
                    className={`mt-0.5 block font-display text-[11px] font-bold uppercase ${
                      picked ? 'text-black/60' : 'text-ink-dim'
                    }`}
                  >
                    Size {suggestionFor(i, sizes)}
                  </span>
                </button>
              );
            })}
          </div>
        </fieldset>

        {suggested && (
          <div className="mt-4 rounded-card border border-line-soft bg-surface p-4 animate-fade-up">
            <p className="font-sans text-[12.5px] text-ink-dim">We suggest</p>
            <p className="mt-0.5 font-display text-[30px] font-bold uppercase leading-none text-red">
              Size {suggested}
            </p>
            <p className="mt-2 font-sans text-[12px] text-ink-faint">
              Based on height alone{fit ? `, for a ${fit.toLowerCase()} fit` : ''}. Size
              down if you prefer it closer.
            </p>
            {suggested !== selected && (
              <button
                type="button"
                onClick={() => onPick(suggested)}
                className="btn-ghost btn-sm mt-3"
              >
                Select size {suggested}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
