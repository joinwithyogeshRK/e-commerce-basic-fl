'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import ProductCard, { type ProductCardData } from '@/components/shop/ProductCard';
import type { BundleTier } from '@/modules/platform/bundle-offer-math';

/**
 * The rest of the grid, fetched as the reader reaches the bottom.
 *
 * ── Why a button exists at all ─────────────────────────────────────────────
 * Because an observer is an optimisation, not the mechanism. The button is
 * the real control: it works without JavaScript having run, it is reachable
 * from the keyboard, and it is what a screen reader announces. The observer
 * simply presses it early when the reader is clearly heading that way.
 *
 * Infinite scroll with no button is a trap — there is no way to reach the
 * footer, and nothing to focus.
 *
 * ── Why the cursor is held here, not in the URL ────────────────────────────
 * Filters live in the URL so a filtered grid can be shared and reloaded. A
 * scroll position is not that: sharing "page 4" of a keyset cursor gives the
 * recipient a page with no beginning. So appended pages are component state,
 * and changing any filter remounts this and starts again — which is correct,
 * since page 4 of the old filter means nothing under the new one.
 */
/** What `/catalog/products` actually sends. */
type ApiCard = {
  id: string;
  slug: string;
  title: string;
  shortDescription: string | null;
  productType: string;
  price: {
    from: string | null;
    to: string | null;
    compareAt: string | null;
    currency: string;
    onSale: boolean;
  };
  image: { url: string; alt: string | null } | null;
  hoverImage: string | null;
  inStock: boolean;
  swatches: string[];
  variants: {
    id: string;
    sku: string;
    price: string;
    compareAt: string | null;
    currency: string;
    options: Record<string, string>;
    isActive: boolean;
  }[];
};

/**
 * The API's card shape is not the card component's shape, and the difference
 * is not cosmetic.
 *
 * `serializeProductCard` sends money as a decimal string in major units —
 * "1199.00" — because a price must not cross the wire as a float. The card
 * takes minor units and divides by a hundred at the point of display. Passing
 * one straight into the other renders ₹11.99 for a ₹1,199 scarf, which is the
 * exact failure the card's own comment warns about.
 *
 * So the conversion is explicit and in one place. Rounding, not truncation:
 * `Number("1199.00") * 100` is not reliably an integer in binary floating
 * point, and a price must land on one.
 */
const toMinor = (value: string | null): number | null =>
  value === null ? null : Math.round(Number(value) * 100);

function fromApi(c: ApiCard): ProductCardData {
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    shortDescription: c.shortDescription,
    productType: c.productType,
    minPrice: toMinor(c.price.from),
    maxPrice: toMinor(c.price.to),
    compareAtPrice: toMinor(c.price.compareAt),
    currency: c.price.currency,
    onSale: c.price.onSale,
    primaryImageUrl: c.image?.url ?? null,
    primaryImageAlt: c.image?.alt ?? null,
    secondaryImageUrl: c.hoverImage,
    inStock: c.inStock,
    swatchHexes: c.swatches ?? [],
    variants: (c.variants ?? []).map((v) => ({
      id: v.id,
      sku: v.sku,
      price: toMinor(v.price) ?? 0,
      compareAtPrice: toMinor(v.compareAt),
      currency: v.currency,
      options: v.options ?? {},
      isActive: v.isActive,
    })),
    // Ratings are the one thing the endpoint still does not carry, and the
    // card renders nothing rather than inventing an average.
    rating: null,
  };
}

export default function LoadMore({
  initialCursor,
  query,
  total,
  shown,
  gridClassName,
  bundleTier,
}: {
  initialCursor: string | null;
  /** The listing query as a query string, without any cursor. */
  query: string;
  total?: number;
  shown: number;
  /** The listing's own column classes, so appended rows line up with it. */
  gridClassName: string;
  /** The offer's top tier, so appended cards carry the badge too. */
  bundleTier?: BundleTier | null;
}) {
  const [cursor, setCursor] = useState(initialCursor);
  const [items, setItems] = useState<ProductCardData[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);

  const loadNext = useCallback(async () => {
    if (!cursor || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const qs = new URLSearchParams(query);
      qs.set('cursor', cursor);
      // The cursor lives under `pagination`, not at the top level. Reading
      // `page.nextCursor` silently yielded undefined, which stopped paging
      // after the very first fetch and hid the button — a shape mismatch
      // that types alone did not catch, since the response was cast.
      const page = await api.get<{
        items: ApiCard[];
        pagination: { nextCursor: string | null; hasMore: boolean };
      }>(`/catalog/products?${qs.toString()}`);
      setItems((prev) => [...prev, ...page.items.map(fromApi)]);
      setCursor(page.pagination?.nextCursor ?? null);
    } catch {
      // A failed page is not a failed grid. Everything already loaded stays,
      // and the button offers the retry rather than the page silently ending.
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [cursor, loading, query]);

  useEffect(() => {
    const node = sentinel.current;
    // Nothing to watch once the cursor is exhausted, and no auto-advance
    // after a failure — retrying on scroll would hammer a broken endpoint.
    if (!node || !cursor || failed) return;

    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadNext();
      },
      // Start fetching before the reader actually arrives, so the next rows
      // are usually there by the time they would have noticed the end.
      { rootMargin: '600px 0px' }
    );

    io.observe(node);
    return () => io.disconnect();
  }, [cursor, failed, loadNext]);

  const loaded = shown + items.length;

  return (
    <>
      {items.length > 0 && (
        <div className={`reveal-grid mt-7 ${gridClassName}`}>
          {items.map((p) => (
            <ProductCard key={p.id} product={p} bundleTier={bundleTier} />
          ))}
        </div>
      )}

      {/* Announced politely so a screen-reader user hears the grid grow
          rather than silently gaining rows beneath them. */}
      <p aria-live="polite" className="sr-only">
        {loading
          ? 'Loading more products'
          : `Showing ${loaded}${total ? ` of ${total}` : ''} products`}
      </p>

      <div ref={sentinel} aria-hidden className="h-px w-full" />

      {cursor && (
        <div className="mt-12 flex flex-col items-center gap-3">
          {failed && (
            <p className="font-sans text-[13px] text-red">
              Could not load more. Everything above is still here.
            </p>
          )}
          <button
            type="button"
            onClick={() => void loadNext()}
            disabled={loading}
            className="btn-ghost disabled:opacity-50"
          >
            {loading ? 'Loading…' : failed ? 'Try again' : 'Load more'}
          </button>
          {typeof total === 'number' && total > loaded && (
            <p className="font-sans text-[12.5px] text-ink-faint">
              {loaded} of {total}
            </p>
          )}
        </div>
      )}
    </>
  );
}
