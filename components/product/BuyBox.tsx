'use client';

import { useMemo, useState } from 'react';
import { Heart, ShoppingBag } from 'lucide-react';
import {
  buildOptionDimensions,
  buyState,
  describeSelection,
  hasNoSelectableOptions,
  initialSelection,
  reachableValues,
  resolveVariant,
  variantForDisplay,
  withArticles,
  type SelectableVariant,
  type Selection,
} from '@/modules/catalog/variant-options';
import { discountPercent, money } from '@/lib/format';
import { ApiError, api } from '@/lib/api';
import { useCart } from '@/components/cart/CartProvider';
import SizeHelp from '@/components/product/SizeHelp';
import { useToast } from '@/lib/toast';
import { features } from '@/lib/site';

/** Variant prices arrive as integer minor units; display wants major. */
const major = (m: number) => m / 100;

/**
 * Variant selection and add-to-bag.
 *
 * Option dimensions are discovered from the data (`buildOptionDimensions`),
 * never hard-coded to size/colour — a product whose variants differ by strap
 * or by capacity renders correctly without a change here. Unreachable
 * combinations are disabled rather than hidden, so the shape of what is
 * available stays visible.
 */
export default function BuyBox({
  productId,
  title,
  variants,
  onVariantChange,
  fit,
}: {
  productId: string;
  title: string;
  variants: SelectableVariant[];
  onVariantChange?: (variant: SelectableVariant | null) => void;
  /** The product's stated fit, used by the size guide. Optional: not every
   *  product declares one, and the guide says so rather than guessing. */
  fit?: string | null;
}) {
  const dimensions = useMemo(() => buildOptionDimensions(variants), [variants]);
  const optionless = useMemo(() => hasNoSelectableOptions(variants), [variants]);
  const [selection, setSelection] = useState<Selection>(() => initialSelection(variants));
  const [saving, setSaving] = useState(false);
  const { add, busy } = useCart();
  const { toast } = useToast();

  // An option-less product has exactly one variant; it is selected by
  // definition and the selector is not rendered at all.
  const variant = optionless
    ? (variants.find((v) => v.isActive) ?? null)
    : resolveVariant(variants, selection);

  /**
   * The size dimension, if this product has one.
   *
   * Found by key rather than by position: the option model here is generic —
   * a watch varies by strap, a bottle by capacity — so nothing may assume
   * dimension[0] is a size.
   */
  const sizeDimension = dimensions.find((d) => d.key.toLowerCase() === 'size');
  const sizeKey = sizeDimension?.key ?? null;
  const sizeValues = sizeDimension?.values.map((v) => v.value) ?? [];
  const selectedSize = sizeKey ? (selection[sizeKey] ?? null) : null;

  const active = variants.filter((v) => v.isActive);
  const prices = active.map((v) => v.price);
  const from = prices.length ? Math.min(...prices) : null;
  const to = prices.length ? Math.max(...prices) : null;
  const currency = variants[0]?.currency ?? 'INR';

  /**
   * The button and the stock line, decided together.
   *
   * Previously each worked it out separately from the same `variant === null`
   * and reached different conclusions — see `buyState` for the contradiction
   * that produced.
   */
  const buy = buyState(dimensions, selection, variant, optionless);

  const shownPrice = variant ? variant.price : from;
  const shownCompare = variant ? variant.compareAtPrice : null;
  const off =
    shownPrice !== null && shownCompare !== null
      ? discountPercent(shownPrice, shownCompare)
      : null;

  function choose(key: string, value: string) {
    const next = { ...selection, [key]: selection[key] === value ? '' : value };
    setSelection(next);
    // `variantForDisplay`, not `resolveVariant`: the gallery should follow a
    // colour as soon as it is picked. Requiring a size first meant a shopper
    // comparing Sand against Charcoal saw the same photograph for both.
    // Buying still needs the full resolution — see `variant` above.
    onVariantChange?.(variantForDisplay(variants, next));
  }

  async function addToBag() {
    if (!variant) {
      // Says which of the two cases it is, rather than assuming the shopper
      // simply has not started.
      toast(
        buy.missing.length > 0
          ? `Choose ${withArticles(buy.missing)} first.`
          : 'That combination is not available.',
        'error'
      );
      return;
    }
    await add(variant.id, 1, title);
  }

  async function saveForLater() {
    setSaving(true);
    try {
      await api.post('/wishlist/items', { productId });
      toast('Saved to your wishlist');
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Could not save that.', 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {/* Price. One number when a variant is picked, a range before that —
          never a single figure that the chosen variant might not match. */}
      <div className="flex flex-wrap items-baseline gap-3">
        <span className="font-display text-[34px] font-bold leading-none text-ink-bright">
          {shownPrice === null
            ? '—'
            : variant || from === to
              ? money(major(shownPrice), currency)
              : `${money(major(from ?? 0), currency)} – ${money(major(to ?? 0), currency)}`}
        </span>
        {!variant && from !== to && (
          <span className="font-sans text-[12px] uppercase tracking-label text-ink-faint">
            by option
          </span>
        )}
        {shownCompare !== null && off !== null && (
          <>
            <span className="font-sans text-[15px] text-ink-faint line-through">
              {money(major(shownCompare), currency)}
            </span>
            <span className="flag">{off}% off</span>
          </>
        )}
      </div>

      {/* Tax line is deliberately absent. The store has not configured a tax
          policy, and the previous build printed an invented 8% here. */}

      {dimensions.length > 0 && (
        <div className="mt-8 space-y-6">
          {dimensions.map((dim) => {
            const reachable = reachableValues(variants, selection, dim.key);
            return (
              <fieldset key={dim.key}>
                <legend className="mb-3 flex w-full items-baseline justify-between">
                  <span className="font-sans text-[11px] font-semibold uppercase tracking-label text-ink-dim">
                    {dim.label}
                  </span>
                  {selection[dim.key] && (
                    <span className="font-sans text-[13px] text-ink-bright">
                      {dim.values.find((v) => v.value === selection[dim.key])?.label}
                    </span>
                  )}
                </legend>

                <div className="flex flex-wrap gap-2">
                  {dim.values.map((v) => {
                    const isSelected = selection[dim.key] === v.value;
                    const isReachable = reachable.has(v.value);

                    if (dim.kind === 'swatch') {
                      return (
                        <button
                          key={v.value}
                          type="button"
                          onClick={() => choose(dim.key, v.value)}
                          disabled={!isReachable}
                          aria-pressed={isSelected}
                          title={v.label}
                          className={[
                            'relative h-10 w-10 rounded-full border-2 transition-all',
                            isSelected ? 'border-white' : 'border-line-bright hover:border-ink-dim',
                            !isReachable && 'cursor-not-allowed opacity-25',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          style={v.hex ? { backgroundColor: v.hex } : undefined}
                        >
                          {!v.hex && (
                            <span className="absolute inset-0 flex items-center justify-center text-[10px] text-ink">
                              {v.label.slice(0, 2)}
                            </span>
                          )}
                          <span className="sr-only">{v.label}</span>
                        </button>
                      );
                    }

                    return (
                      <button
                        key={v.value}
                        type="button"
                        onClick={() => choose(dim.key, v.value)}
                        disabled={!isReachable}
                        aria-pressed={isSelected}
                        className={[
                          'min-w-[3.25rem] border px-4 py-2.5 font-display text-[14px] font-bold uppercase tracking-[0.02em] transition-all',
                          isSelected
                            ? 'border-white bg-white text-black'
                            : 'border-line-bright text-ink-bright hover:border-white',
                          !isReachable &&
                            'cursor-not-allowed border-line text-ink-faint line-through hover:border-line',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {v.label}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
        </div>
      )}

      {/* Stock line, size guide and the height suggestion. Renders itself
          away when the product has no size dimension, so an option-less
          piece or one that varies only by colour is unaffected. */}
      <SizeHelp
        sizes={sizeValues}
        selected={selectedSize}
        onPick={(value) => choose(sizeKey!, value)}
        fit={fit ?? null}
        availability={buy.availability}
        missing={buy.missing}
      />

      <div className="mt-9 flex gap-2.5">
        <button
          type="button"
          onClick={addToBag}
          disabled={busy || buy.disabled}
          className="btn-red h-14 flex-1 text-[16px]"
        >
          <ShoppingBag size={18} strokeWidth={2.25} />
          {/* The add is a round trip to a database two continents away and
              can take seconds. Leaving the label as "Add to bag" while the
              button greys out is indistinguishable from a button that was
              disabled all along — which is precisely how this was reported. */}
          {busy ? 'Adding…' : buy.label}
        </button>

        {features.wishlist && (
          <button
            type="button"
            onClick={saveForLater}
            disabled={saving}
            aria-label="Save to wishlist"
            className="flex h-14 w-14 shrink-0 items-center justify-center border border-line-bright text-ink-bright transition-colors hover:border-white hover:text-red disabled:opacity-40"
          >
            <Heart size={19} strokeWidth={1.75} />
          </button>
        )}
      </div>

      {variant && (
        <p className="mt-3 font-sans text-[12px] text-ink-dim">
          {describeSelection(variant, dimensions)} · SKU {variant.sku}
        </p>
      )}

      {/* No delivery estimate and no returns window: neither a courier nor a
          returns service is integrated, so the store makes no claim. */}
    </div>
  );
}
