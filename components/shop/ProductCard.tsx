'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { api } from '@/lib/api';
import { discountPercent, money, priceRange } from '@/lib/format';
import { useCart } from '@/components/cart/CartProvider';
import { features } from '@/lib/site';
import Stars from '@/components/shop/Stars';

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
};

type Variant = {
  id: string;
  title: string;
  sku: string;
  price: string;
  isActive: boolean;
  options: Record<string, string>;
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
}: {
  product: ProductCardData;
  priority?: boolean;
}) {
  const [quickAdd, setQuickAdd] = useState(false);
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
  const [variants, setVariants] = useState<Variant[] | null>(null);
  const [loading, setLoading] = useState(false);
  const { add, busy } = useCart();

  const min = major(product.minPrice);
  const max = major(product.maxPrice);
  const compareAt = major(product.compareAtPrice);
  const off = min !== null ? discountPercent(min, compareAt) : null;

  /**
   * Quick-add needs a variant id, and the listing payload carries none —
   * deliberately, so the grid stays small. One request on intent is cheaper
   * than shipping every variant of every card on every listing.
   */
  async function openQuickAdd(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    setQuickAdd(true);
    if (variants) return;
    setLoading(true);
    try {
      const data = await api.get<{ product: { variants: Variant[] } }>(
        `/catalog/products/${product.slug}`
      );
      setVariants(data.product.variants.filter((v) => v.isActive));
    } catch {
      setVariants([]);
    } finally {
      setLoading(false);
    }
  }

  async function addVariant(v: Variant) {
    const ok = await add(v.id, 1, product.title);
    if (ok) setQuickAdd(false);
  }

  /** A variant's human label: its option values, or its own title. */
  const labelOf = (v: Variant) => Object.values(v.options)[0] ?? v.title ?? v.sku;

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
                  className={`object-cover transition-all duration-700 ease-silk group-hover:scale-[1.04] ${
                    product.secondaryImageUrl
                      ? frame === 1
                        ? 'opacity-0'
                        : 'group-hover:opacity-0'
                      : ''
                  }`}
                />
                {/* The second photograph, cross-faded in underneath. Loaded
                    lazily and decorative — the first image already carries
                    the alt text, so announcing it twice adds nothing. */}
                {product.secondaryImageUrl && (
                  <Image
                    src={product.secondaryImageUrl}
                    alt=""
                    aria-hidden
                    fill
                    loading="lazy"
                    sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
                    className={`object-cover transition-all duration-700 ease-silk group-hover:scale-[1.04] ${
                      frame === 1 ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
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

        {off !== null && (
          <span className="flag absolute left-3 top-3 rounded-sm">{off}% off</span>
        )}

        {/* Frame dots. Buttons rather than decoration, so the second image is
            reachable without a pointer — hover alone leaves it unavailable
            on a touch screen and to anyone using a keyboard. */}
        {product.secondaryImageUrl && (
          <div className="absolute inset-x-0 bottom-3 z-20 flex justify-center gap-1.5">
            {[0, 1].map((i) => (
              <button
                key={i}
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setFrame(i);
                }}
                aria-label={`Show image ${i + 1} of 2`}
                aria-current={frame === i}
                className={`h-1.5 rounded-pill transition-all duration-300 ease-silk ${
                  frame === i ? 'w-5 bg-white' : 'w-1.5 bg-white/45 hover:bg-white/75'
                }`}
              />
            ))}
          </div>
        )}

        {/* Quick add. Sits over the image corner so the grid stays dense. */}
        <button
          type="button"
          onClick={openQuickAdd}
          aria-label={`Add ${product.title} to bag`}
          className="absolute bottom-3 right-3 z-20 flex h-10 w-10 items-center justify-center rounded-full bg-white text-black opacity-0 shadow-pop transition-all duration-300 ease-silk hover:bg-red hover:text-white focus-visible:opacity-100 group-hover:opacity-100 max-lg:opacity-100"
        >
          <Plus size={18} strokeWidth={2.5} />
        </button>

        {/* Size sheet, revealed over the lower image on intent. */}
        {quickAdd && (
          <div className="absolute inset-x-0 bottom-0 z-20 border-t border-line-bright bg-black/92 p-4 backdrop-blur-sm animate-fade-up">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="font-sans text-[11px] uppercase tracking-label text-ink-dim">
                {loading ? 'Loading…' : variants?.length ? 'Choose' : 'Unavailable'}
              </span>
              <button
                type="button"
                onClick={() => setQuickAdd(false)}
                aria-label="Close"
                className="p-0.5 text-ink-dim hover:text-ink-bright"
              >
                <X size={14} />
              </button>
            </div>

            {loading ? (
              <div className="flex gap-1.5">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="h-9 w-12 animate-pulse bg-surface-3" />
                ))}
              </div>
            ) : variants && variants.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {variants.slice(0, 8).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    disabled={busy}
                    onClick={() => addVariant(v)}
                    className="min-w-[2.75rem] border border-line-bright px-2.5 py-2 font-display text-[13px] font-bold uppercase text-ink-bright transition-colors hover:border-white hover:bg-white hover:text-black disabled:opacity-40"
                  >
                    {labelOf(v)}
                  </button>
                ))}
              </div>
            ) : (
              <Link href={`/product/${product.slug}`} className="btn-ghost btn-sm w-full">
                View product
              </Link>
            )}
          </div>
        )}
      </div>

      <div className="pt-3">
        <h3 className="card-title">
          <Link href={`/product/${product.slug}`} className="transition-colors hover:text-red">
            {/* Stretched link: the whole card is clickable, but only this is
                the accessible name.

                It covers the media too, which is why every control sitting
                over the image carries `z-20`. Without it this span — later
                in the DOM, same stacking level — paints on top and silently
                swallows the clicks: the dots and the quick-add button stay
                visible, and pressing one navigates to the product instead. */}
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
