'use client';

import {
  buildOptionDimensions,
  humaniseKey,
  reachableValues,
  type SelectableVariant,
  type Selection,
} from '@/modules/catalog/variant-options';

/**
 * The option chooser that rises over the lower half of a listing card.
 *
 * ── Why it reuses the product page's engine ────────────────────────────────
 * `buildOptionDimensions` and `reachableValues` are the same functions the
 * product page's BuyBox calls. A second, simpler implementation here would
 * be a second opinion about which combinations exist — and the two would
 * disagree exactly where it matters, on the products with an incomplete
 * matrix. The card must offer what the product page offers.
 *
 * ── Why unreachable values are struck through, not hidden ──────────────────
 * Someone who picks Sand and sees XL ruled out learns that Sand has no XL.
 * Hiding XL would make it look like the garment is not made in that size at
 * all. The same reasoning the BuyBox already applies, carried onto the card.
 */
export default function CardChooser({
  variants,
  selection,
  onPick,
}: {
  variants: SelectableVariant[];
  selection: Selection;
  onPick: (key: string, value: string) => void;
}) {
  /**
   * ── Why the card shows fewer rows than the product page ──────────────────
   * Two presentation rules, applied here and not in `buildOptionDimensions`,
   * because they are about the size of a card and not about which
   * combinations exist. The engine still sees every dimension, so a
   * one-value dimension is still pre-selected and still resolves a variant.
   *
   * 1. A dimension with a single value is dropped. "Colour: Oat" beneath a
   *    photograph of the oat hoodie is a control with nothing to control,
   *    and on a card there is no room for it.
   * 2. Colour leads. It is the choice a shopper makes by looking, and the
   *    size follows from it — the reverse of the order the options happen
   *    to be stored in.
   */
  const dimensions = buildOptionDimensions(variants)
    .filter((d) => d.values.length > 1)
    .sort((a, b) => Number(b.kind === 'swatch') - Number(a.kind === 'swatch'));

  if (dimensions.length === 0) return null;

  return (
    <div className="space-y-3">
      {dimensions.map((dim) => {
        const reachable = reachableValues(variants, selection, dim.key);
        return (
          <div key={dim.key}>
            <p className="mb-1.5 font-display text-[13px] font-bold text-white">
              {humaniseKey(dim.key)}:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {dim.values.map((v) => {
                const picked = selection[dim.key] === v.value;
                const out = !reachable.has(v.value);
                return (
                  <button
                    key={v.value}
                    type="button"
                    // Not `disabled`: a disabled control is skipped by the
                    // keyboard entirely, so a sighted mouse user would learn
                    // that Sand has no XL and a keyboard user would not.
                    aria-disabled={out}
                    aria-pressed={picked}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!out) onPick(dim.key, v.value);
                    }}
                    className={[
                      'min-w-[2.6rem] rounded-sm px-2.5 py-1.5 font-display text-[13px] font-bold uppercase leading-none transition-colors duration-200',
                      picked
                        ? 'bg-white text-black'
                        : out
                          ? 'cursor-not-allowed text-white/25 line-through decoration-white/40'
                          : 'bg-white/10 text-white hover:bg-white/25',
                    ].join(' ')}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
