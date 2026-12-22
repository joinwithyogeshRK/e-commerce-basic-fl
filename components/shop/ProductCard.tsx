'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { discountPercent, money, priceRange } from '@/lib/format';
import { useCart } from '@/components/cart/CartProvider';
import { features } from '@/lib/site';
import Stars from '@/components/shop/Stars';
import CardChooser from '@/components/shop/CardChooser';
import { unitPriceUnder, type BundleTier } from '@/modules/platform/bundle-offer-math';
import {
  initialSelection,
  resolveVariant,
  type SelectableVariant,
  type Selection,
} from '@/modules/catalog/variant-options';

/** The listing shape the catalogue returns. Mirrors `ProductCard` in
 *  `modules/catalog/repository.ts` — the DB row, not a view model. */
export type ProductCardData = {
  id: string;
  slug: string;
  title: string;
  shortDescription: string | null;
  productType: string;
  minPrice: number | string | null;
  maxPrice: number | string | null;
  compareAtPrice: number | string | null;
  currency: string;
  onSale: boolean;
  primaryImageUrl: string | null;
  primaryImageAlt: string | null;
  /** Revealed on hover. Null when the product has a single photograph. */
  secondaryImageUrl?: string | null;
  /** Distinct colours, as hex. Empty for a product that comes one way. */
  swatchHexes?: string[];
  rating?: { average: number; count: number } | null;
  /** False when every active variant has nothing available to sell. */
  inStock?: boolean;
  /**
   * Every buyable variant, so the hover chooser costs no request.
   *
   * Optional only because a few callers build a card by hand; those get a
   * plain card with no chooser rather than a chooser that cannot resolve.
   */
  variants?: SelectableVariant[];
};

/**
 * Catalogue prices are integer minor units (`core/money.ts`), so every one of
 * them is divided exactly once, here, at the point of display. Keeping the
 * conversion in a single named helper is what stops a card rendering ₹16,500
 * for a ₹165 jumper.
 */
const major = (v: number | string | null): number | null =>
  v === null || v === '' ? null : Number(v) / 100;

export default function ProductCard({
  product,
  priority = false,
  bundleTier,
}: {
  product: ProductCardData;
  priority?: boolean;
  /**
   * The offer's top tier, when one is running.
   *
   * Passed down rather than read here so the badge is computed from this
   * product's own price — "₹959 each in any 3" is a different number on
   * every card, and a single banner figure stamped on all of them would be
   * wrong on most.
   */
  bundleTier?: BundleTier | null;
}) {
  /**
   * Which of the card's images is showing.
   *
   * The listing payload carries two at most — a primary and a hover frame —
   * because the grid deliberately does not ship every image of every
   * product. So the dots show two, not a guess at how many the product
   * really has, and a single-image product gets none at all rather than one
   * lonely dot that does nothing.
   */
  const [frame, setFrame] = useState(0);

  /**
   * Opens the chooser without a pointer.
   *
   * Hover is the desktop affordance; on a touch screen there is no hover at
   * all, and a chooser that only ever appeared under a mouse would leave the
   * sizes unreachable on a phone. `+` opens it instead, and one panel serves
   * both.
   */
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const variants = useMemo(
    () => (product.variants ?? []).filter((v) => v.isActive),
    [product.variants]
  );
  const [selection, setSelection] = useState<Selection>(() => initialSelection(variants));
  const { add, busy } = useCart();

  /** The one variant the current selection identifies, if it identifies one. */
  const chosen = useMemo(() => resolveVariant(variants, selection), [variants, selection]);

  /**
   * Price follows the selection.
   *
   * A variant may be priced differently from its siblings, so once a shopper
   * has narrowed the card to one, the card shows that variant's own price
   * rather than the product's range. Until then it shows the range, because
   * a range is the honest answer to "what does this cost".
   *
   * Every size of a given product is currently priced the same in this
   * catalogue, so this usually changes nothing on screen. It changes the
   * moment an administrator prices one differently, which is the point.
   */
  const min = chosen ? chosen.price / 100 : major(product.minPrice);
  const max = chosen ? chosen.price / 100 : major(product.maxPrice);
  const compareAt = chosen ? major(chosen.compareAtPrice) : major(product.compareAtPrice);
  const off = min !== null ? discountPercent(min, compareAt) : null;

  const frames = product.secondaryImageUrl ? 2 : 1;

  async function quickAdd(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (product.inStock === false) return;
    if (!chosen) {
      // Nothing to add yet. Open the chooser rather than fail silently.
      setOpen(true);
      setNote(variants.length > 0 ? 'Choose an option first' : null);
      return;
    }
    const ok = await add(chosen.id, 1, product.title);
    if (ok) {
      setOpen(false);
      setNote(null);
    }
  }

  function pick(key: string, value: string) {
    setSelection((prev) => ({ ...prev, [key]: value }));
    setNote(null);
  }

  return (
    <article className="group relative">
      <div className="relative overflow-hidden rounded-2xl bg-surface-2">
        <Link href={`/product/${product.slug}`} className="block" tabIndex={-1} aria-hidden>
          <div className="ratio-product relative">
            {product.primaryImageUrl ? (
              <>
                <Image
                  src={product.primaryImageUrl}
                  alt={product.primaryImageAlt || product.title}
                  fill
                  priority={priority}
                  sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
                  className={`object-cover transition-opacity duration-700 ease-silk ${
                    frame === 1 ? 'opacity-0' : 'opacity-100'
                  }`}
                />
                {/* The second photograph. Decorative — the first image
                    already carries the alt text, so announcing it twice
                    adds nothing. */}
                {product.secondaryImageUrl && (
                  <Image
                    src={product.secondaryImageUrl}
                    alt=""
                    aria-hidden
                    fill
                    loading="lazy"
                    sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
                    className={`object-cover transition-opacity duration-700 ease-silk ${
                      frame === 1 ? 'opacity-100' : 'opacity-0'
                    }`}
                  />
                )}
              </>
            ) : (
              <div className="flex h-full items-center justify-center">
                <span className="font-display text-[13px] uppercase tracking-label text-ink-faint">
                  No image
                </span>
              </div>
            )}
          </div>
        </Link>

        {/* A sold-out product shows that instead of a discount. Stamping
            "60% OFF" on something nobody can buy is the kind of detail that
            reads as a bug, and the reference does the same thing. */}
        {product.inStock === false ? (
          <span className="absolute left-3 top-3 z-20 rounded-sm bg-black/85 px-2.5 py-1 font-display text-[11px] font-bold uppercase tracking-label text-ink-dim backdrop-blur-sm">
            Sold out
          </span>
        ) : (
          off !== null && (
            <span className="flag absolute left-3 top-3 z-20 rounded-sm">{off}% off</span>
          )
        )}

        {/* ── The chooser ──────────────────────────────────────────────
            Rises over the lower part of the image on hover, on keyboard
            focus, or when `+` opens it. Translated out of view rather than
            unmounted so it slides, and inert while hidden so it cannot
            swallow a click meant for the card beneath. */}
        {variants.length > 0 && (
          <div
            className={[
              'absolute inset-x-0 bottom-0 z-20 bg-black/80 px-4 pb-10 pt-4 backdrop-blur-md',
              'transition-[transform,opacity] duration-300 ease-silk',
              open
                ? 'translate-y-0 opacity-100'
                : 'pointer-events-none translate-y-full opacity-0 group-hover:pointer-events-auto group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:translate-y-0 group-focus-within:opacity-100',
            ].join(' ')}
          >
            <CardChooser variants={variants} selection={selection} onPick={pick} />
            {note && (
              <p role="status" className="mt-2.5 font-sans text-[12px] text-amber">
                {note}
              </p>
            )}
          </div>
        )}

        {/* Advance the photograph. Above the chooser, and only present when
            there is a second frame to advance to. */}
        {frames > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setFrame((f) => (f + 1) % frames);
            }}
            aria-label={`Next image, ${((frame + 1) % frames) + 1} of ${frames}`}
            className="absolute right-3 top-1/2 z-30 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white opacity-0 backdrop-blur-sm transition-opacity duration-300 ease-silk hover:bg-black/80 focus-visible:opacity-100 group-hover:opacity-100"
          >
            <ChevronRight size={18} strokeWidth={2.5} />
          </button>
        )}

        {/* Frame dots. Buttons rather than decoration, so the second image is
            reachable without a pointer — hover alone leaves it unavailable
            on a touch screen and to anyone using a keyboard. */}
        {frames > 1 && (
          <div className="absolute inset-x-0 bottom-3 z-30 flex justify-center gap-1.5">
            {Array.from({ length: frames }, (_, i) => (
              <button
                key={i}
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setFrame(i);
                }}
                aria-label={`Show image ${i + 1} of ${frames}`}
                aria-current={frame === i}
                className={`h-1.5 rounded-pill transition-all duration-300 ease-silk ${
                  frame === i ? 'w-5 bg-white' : 'w-1.5 bg-white/45 hover:bg-white/75'
                }`}
              />
            ))}
          </div>
        )}

        {/* Add. Sits over the image corner so the grid stays dense. */}
        <button
          type="button"
          onClick={quickAdd}
          disabled={busy || product.inStock === false}
          aria-label={
            product.inStock === false
              ? `${product.title} is sold out`
              : chosen
                ? `Add ${product.title} to bag`
                : `Choose options for ${product.title}`
          }
          className="absolute bottom-3 right-3 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-white text-black shadow-pop transition-all duration-300 ease-silk hover:bg-red hover:text-white disabled:opacity-50 max-lg:opacity-100 lg:opacity-0 lg:focus-visible:opacity-100 lg:group-hover:opacity-100"
        >
          <Plus size={18} strokeWidth={2.5} />
        </button>
      </div>

      <div className="pt-3">
        <h3 className="card-title">
          <Link href={`/product/${product.slug}`} className="transition-colors hover:text-red">
            {/* Stretched link: the whole card is clickable, but only this is
                the accessible name.

                It covers the media too, which is why every control sitting
                over the image carries a z-index. Without one this span —
                later in the DOM, same stacking level — paints on top and
                silently swallows the clicks: the controls stay visible, and
                pressing one navigates to the product instead. */}
            <span className="absolute inset-0 z-0" aria-hidden />
            {product.title}
          </Link>
        </h3>

        <div className="mt-1.5 flex items-baseline gap-2">
          <span className="card-price">
            {min !== null && max !== null && max !== min
              ? priceRange(min, max, product.currency)
              : money(min ?? 0, product.currency)}
          </span>
          {off !== null && compareAt !== null && (
            <span className="font-sans text-[13px] text-ink-faint line-through">
              {money(compareAt, product.currency)}
            </span>
          )}
        </div>

        {/* The colours it comes in. Shown only when there is a choice to
            make — a single dot beside a product that comes one way is
            decoration pretending to be information. */}
        {/* What this specific product costs under the offer. Only shown
            when the offer actually reduces it — a tier with a flat price
            above this item's price is clamped to no saving, and a badge
            announcing a saving of zero would be worse than none. */}
        {bundleTier &&
          product.inStock !== false &&
          min !== null &&
          (() => {
            const list = Math.round(min * 100);
            const each = unitPriceUnder(bundleTier, list);
            if (each >= list) return null;
            return (
              <p className="mt-2.5 inline-flex items-center gap-1.5 rounded-sm border border-line-bright px-2 py-1">
                <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-red" />
                <span className="font-display text-[11.5px] font-bold text-ink-bright">
                  {money(each / 100, product.currency)} each in any {bundleTier.quantity}
                </span>
              </p>
            );
          })()}

        {(product.swatchHexes?.length ?? 0) > 1 && (
          <ul className="mt-2.5 flex items-center gap-1.5" aria-label="Available colours">
            {product.swatchHexes!.slice(0, 5).map((hex) => (
              <li
                key={hex}
                className="h-2.5 w-2.5 rounded-full border border-line-bright"
                style={{ backgroundColor: hex }}
              />
            ))}
            {product.swatchHexes!.length > 5 && (
              <li className="font-sans text-[11px] text-ink-faint">
                +{product.swatchHexes!.length - 5}
              </li>
            )}
          </ul>
        )}

        {/* Ratings render only when the catalogue actually has them. With the
            reviews module unbuilt the API returns null, and this stays empty
            rather than inventing an average. */}
        {features.reviews && product.rating && product.rating.count > 0 && (
          <div className="mt-1.5">
            <Stars value={product.rating.average} count={product.rating.count} />
          </div>
        )}
      </div>
    </article>
  );
}
