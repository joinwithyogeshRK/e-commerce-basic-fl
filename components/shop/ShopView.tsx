'use client';

import { useCallback, useEffect, useMemo, useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { SlidersHorizontal, X } from 'lucide-react';
import ProductCard, { type ProductCardData } from '@/components/shop/ProductCard';
import LoadMore from '@/components/shop/LoadMore';
import PriceRange from '@/components/shop/PriceRange';
import BundleBanner from '@/components/shop/BundleBanner';
import type { BundleOffer } from '@/modules/platform/bundle-offer-math';
import type { FilterNode } from '@/modules/catalog/page-data';

export type ShopViewProps = {
  title: string;
  eyebrow?: string;
  products: ProductCardData[];
  categories: FilterNode[];
  collections: { slug: string; title: string; productCount: number }[];
  total?: number;
  /** Counts behind the availability boxes. */
  stock?: { inStock: number; outOfStock: number };
  /** Catalogue price bounds in minor units, for the slider's track. */
  priceBounds?: { floor: number; ceiling: number };
  /** The live quantity-break offer, if one is configured and in window. */
  bundle?: { offer: BundleOffer; referencePrice: number } | null;
  /** Keyset cursor for the next page, when there is one. */
  nextCursor?: string | null;
  /** Omitted on pages whose category/collection is fixed by the route. */
  lockedFilter?: 'category' | 'collection';
  /** Set only by the search page, so the results can name what was asked. */
  searchTerm?: string;
};

/**
 * The sort options, in the reference's order.
 *
 * `note` appears beneath an option whose behaviour is not what its label
 * alone implies — "Most relevant" has no relevance signal without a search
 * term, and saying so is better than silently returning the newest and
 * letting a shopper conclude the sort is broken.
 */
const SORTS = [
  { value: 'relevance', label: 'Most relevant', note: 'Needs a search term' },
  { value: 'best_selling', label: 'Best selling' },
  { value: 'title_asc', label: 'Alphabetically, A–Z' },
  { value: 'title_desc', label: 'Alphabetically, Z–A' },
  { value: 'price_asc', label: 'Price, low to high' },
  { value: 'price_desc', label: 'Price, high to low' },
  { value: 'oldest', label: 'Date, old to new' },
  { value: 'newest', label: 'Date, new to old' },
] as const;

/**
 * Which presentation of the filters is mounted.
 *
 * ── Why this is state and not a CSS breakpoint ─────────────────────────────
 * The rail and the sheet show the SAME controls. Mounting both and hiding
 * one with `lg:hidden` puts two of every input in the document: two radios
 * named "sort" (which the browser merges into one group, so the hidden copy
 * fights the visible one), two checkboxes with the same accessible name, and
 * two price sliders. A screen reader reads all of them; `getByLabel` finds
 * two of each; and the duplicate ids are invalid HTML.
 *
 * So exactly one is rendered. It starts as the rail — matching what the
 * server rendered — and corrects itself on mount, which keeps hydration
 * quiet on a narrow screen rather than swapping markup mid-stream.
 */
function useWideScreen() {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  return wide;
}

/**
 * Product listing.
 *
 * Filter state lives in the URL, not in component state — so a filtered view
 * is shareable, survives a reload, and lets the server do the filtering. Each
 * control writes a search param and lets the server component re-render.
 */
export default function ShopView({
  title,
  eyebrow,
  products,
  categories,
  collections,
  total,
  stock,
  priceBounds,
  bundle,
  nextCursor,
  lockedFilter,
  searchTerm,
}: ShopViewProps) {
  const router = useRouter();
  const params = useSearchParams();
  const [panel, setPanel] = useState(false);
  const wide = useWideScreen();

  /**
   * Whether a filter change is still in flight.
   *
   * The rail reads its selected state from the URL, which `router.push`
   * updates immediately, while the grid is server-rendered and arrives later.
   * Without this the two disagree for the whole round trip: the rail shows
   * Women selected above a grid of men's products, and switching quickly
   * makes it look like the wrong category loaded. The results are correct —
   * they are just the previous ones — so this marks them as stale rather
   * than letting them read as the answer.
   */
  const [pending, startTransition] = useTransition();

  const current = useMemo(
    () => ({
      category: params.get('category') ?? '',
      collection: params.get('collection') ?? '',
      sort: params.get('sort') ?? 'newest',
      onSale: params.get('onSale') === '1',
      availability: (params.get('availability') ?? '').split(',').filter(Boolean),
      minPrice: params.get('minPrice') ? Number(params.get('minPrice')) : null,
      maxPrice: params.get('maxPrice') ? Number(params.get('maxPrice')) : null,
    }),
    [params]
  );

  /** Writing a filter always drops the keyset cursor: page 3 of the old
   *  filter is meaningless under the new one. */
  const setParam = useCallback(
    (key: string, value: string | null) => {
      const next = new URLSearchParams(params.toString());
      if (value === null || value === '') next.delete(key);
      else next.set(key, value);
      next.delete('cursor');
      startTransition(() => router.push(`?${next.toString()}`, { scroll: false }));
    },
    [params, router]
  );

  /**
   * Ticking a stock box toggles it within the comma-separated param.
   *
   * ── Why there is a local copy ──────────────────────────────────────────
   * The checked state is derived from the URL, and the URL only changes once
   * `router.push` has been applied. Two clicks in quick succession — untick
   * "Out of stock", tick "In stock" — both read the same pre-push value, so
   * the second computes its next state from a list that still contains what
   * the first removed and writes `out_of_stock,in_stock`. Both ticked means
   * no filter, so the grid silently went back to the whole catalogue.
   *
   * The optimistic copy is written synchronously and is what the next click
   * reads from; it is dropped once the URL agrees, so the URL stays the
   * single source of truth for a reload or a shared link.
   */
  const [pendingAvailability, setPendingAvailability] = useState<string[] | null>(null);
  const availability = pendingAvailability ?? current.availability;

  useEffect(() => {
    setPendingAvailability((p) =>
      p !== null && p.join(',') === current.availability.join(',') ? null : p
    );
  }, [current.availability]);

  const activeCount =
    (current.category && lockedFilter !== 'category' ? 1 : 0) +
    (current.collection && lockedFilter !== 'collection' ? 1 : 0) +
    (current.onSale ? 1 : 0) +
    // Both boxes ticked is the same as neither, so it is not a filter.
    (availability.length === 1 ? 1 : 0) +
    (current.minPrice !== null || current.maxPrice !== null ? 1 : 0);

  const toggleAvailability = (value: string) => {
    const next = availability.includes(value)
      ? availability.filter((v) => v !== value)
      : [...availability, value];
    setPendingAvailability(next);
    setParam('availability', next.join(','));
  };

  /** Both price bounds move together, so they are written in one push —
   *  two separate pushes would fire two server round trips per drag. */
  const setPrice = (from: number | null, to: number | null) => {
    const next = new URLSearchParams(params.toString());
    if (from === null) next.delete('minPrice');
    else next.set('minPrice', String(from));
    if (to === null) next.delete('maxPrice');
    else next.set('maxPrice', String(to));
    next.delete('cursor');
    startTransition(() => router.push(`?${next.toString()}`, { scroll: false }));
  };

  const clearAll = () => {
    const next = new URLSearchParams();
    const sort = params.get('sort');
    if (sort) next.set('sort', sort);
    startTransition(() =>
      router.push(next.toString() ? `?${next.toString()}` : '?', { scroll: false })
    );
  };

  /** Shared by the server-rendered grid and the pages appended to it, so a
   *  row that arrives on scroll lines up with the rows above it. */
  const gridClass = `grid grid-cols-2 gap-x-3 gap-y-9 sm:grid-cols-3 lg:gap-x-5 ${
    panel ? 'xl:grid-cols-4' : 'lg:grid-cols-4 xl:grid-cols-5'
  }`;

  /** The best tier on offer, which is what a card advertises. */
  const topTier = bundle ? (bundle.offer.tiers[bundle.offer.tiers.length - 1] ?? null) : null;

  const filters = (
    <div className="space-y-9">
      {/* Sort moved into the rail, where the reference keeps it. It used to
          be a <select> in the control row; a radio list makes every option
          readable at a glance and is what the design shows. */}
      <FilterGroup title="Sort by">
        <fieldset className="space-y-2.5">
          <legend className="sr-only">Sort products by</legend>
          {SORTS.map((o) => (
            <Radio
              key={o.value}
              name="sort"
              label={o.label}
              note={'note' in o ? o.note : undefined}
              checked={current.sort === o.value}
              onChange={() => setParam('sort', o.value)}
            />
          ))}
        </fieldset>
      </FilterGroup>

      <FilterGroup title="Availability">
        <div className="space-y-2.5">
          <Check
            label="In stock"
            count={stock?.inStock}
            checked={availability.includes('in_stock')}
            onChange={() => toggleAvailability('in_stock')}
          />
          <Check
            label="Out of stock"
            count={stock?.outOfStock}
            checked={availability.includes('out_of_stock')}
            onChange={() => toggleAvailability('out_of_stock')}
          />
        </div>
      </FilterGroup>

      {priceBounds && (
        <FilterGroup title="Price">
          <PriceRange
            floor={priceBounds.floor}
            ceiling={priceBounds.ceiling}
            from={current.minPrice}
            to={current.maxPrice}
            onCommit={setPrice}
          />
        </FilterGroup>
      )}

      {lockedFilter !== 'category' && categories.length > 0 && (
        <FilterGroup title="Category">
          <FilterRow
            label="Everything"
            active={!current.category}
            onClick={() => setParam('category', null)}
          />
          {categories.map((c) => (
            <FilterRow
              key={c.slug}
              label={c.name}
              count={c.productCount}
              active={current.category === c.slug}
              onClick={() => setParam('category', current.category === c.slug ? null : c.slug)}
            />
          ))}
        </FilterGroup>
      )}

      {lockedFilter !== 'collection' && collections.length > 0 && (
        <FilterGroup title="Collection">
          <FilterRow
            label="All collections"
            active={!current.collection}
            onClick={() => setParam('collection', null)}
          />
          {collections.map((c) => (
            <FilterRow
              key={c.slug}
              label={c.title}
              count={c.productCount}
              active={current.collection === c.slug}
              onClick={() =>
                setParam('collection', current.collection === c.slug ? null : c.slug)
              }
            />
          ))}
        </FilterGroup>
      )}

      <FilterGroup title="Offers">
        <FilterRow
          label="On sale only"
          active={current.onSale}
          onClick={() => setParam('onSale', current.onSale ? null : '1')}
        />
      </FilterGroup>

      {activeCount > 0 && (
        <button
          type="button"
          onClick={clearAll}
          className="font-display text-[13px] font-bold uppercase tracking-[0.06em] text-red hover:text-red-glow"
        >
          Clear all filters
        </button>
      )}
    </div>
  );

  return (
    <>
      {/* ── Why the page title is not drawn ──────────────────────────────
          A listing used to open with a tall band carrying the collection
          name and its blurb. On a page whose whole job is to show products
          it pushed the first row below the fold and left a screen of empty
          black above the offer — which is the specific thing this removes.

          The heading still exists, because a page without an h1 is a page a
          screen reader cannot orient in and a search engine cannot title.
          It is simply not painted. The description goes entirely: it was
          the part with nothing to say on most collections.

          The name is not lost visually either — it is in the browser tab,
          in the breadcrumb the nav provides, and on the filter the rail
          shows as selected. */}
      <h1 className="sr-only">
        {eyebrow ? `${eyebrow}: ${title}` : title}
      </h1>

      {/* The offer sits between the page title and the grid, where the
          design puts it: after the customer knows what they are looking at,
          before they start choosing. Absent entirely when no offer is
          configured — there is no placeholder. */}
      {bundle && (
        <BundleBanner
          offer={bundle.offer}
          referencePrice={bundle.referencePrice}
          currency={products[0]?.currency ?? 'INR'}
        />
      )}

      <div className="shell py-8 lg:py-10">
        {/* Control row: filter toggle left, count and sort right. */}
        <div className="mb-8 flex flex-wrap items-center gap-4">
          {/* One button, two behaviours, because the rail and the sheet are
              two presentations of the same thing. On a wide screen it folds
              the rail in and out beside the grid; on a narrow one there is
              no room beside the grid, so it opens the sheet instead. Both
              read from `panel`, so the label is never wrong. */}
          <button
            type="button"
            onClick={() => setPanel((v) => !v)}
            aria-expanded={panel}
            aria-controls="shop-filters"
            className="pill"
          >
            <SlidersHorizontal size={15} strokeWidth={2} />
            {panel ? 'Hide filters' : 'Show filters'}
            {activeCount > 0 && (
              <span className="ml-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red px-1 text-[11px] text-white">
                {activeCount}
              </span>
            )}
          </button>

          {/* Dimmed with the grid: this counts the results on screen, and
              during a filter change those are still the previous ones. */}
          <p
            aria-busy={pending}
            className={`ml-auto font-display text-[17px] font-bold text-ink-dim transition-opacity ${
              pending ? 'opacity-40' : ''
            }`}
          >
            {/* "12/70" only when there is genuinely more behind the page.
                When everything matching is on screen the slash is noise, and
                "12/12" reads like a bug. */}
            <span className="text-ink-bright">{products.length}</span>
            {typeof total === 'number' && total > products.length && (
              <span className="text-ink-dim">/{total}</span>
            )}{' '}
            <span className="text-[14px] font-semibold text-ink-dim">
              {products.length === 1 ? 'Product' : 'Products'}
            </span>
            {/* Removing the title band took the search term off the page with
                it, and a results page that does not say what was searched
                for is a results page you cannot trust. It moves here, where
                it costs no vertical space. */}
            {searchTerm && (
              <span className="text-[14px] font-semibold text-ink-dim"> for “{searchTerm}”</span>
            )}
          </p>

        </div>

        {/* The rail is folded away by default.
            It used to be permanently open on any wide screen, which made the
            listing page read as though it had a navigation sidebar and left
            "Show filters" doing nothing at all above it — the button only
            ever opened the small-screen sheet. Now the rail is what the
            button controls, and the grid takes the full width without it. */}
        <div className={panel ? 'lg:grid lg:grid-cols-[230px_1fr] lg:gap-10' : ''}>
          {wide && panel && (
            <aside id="shop-filters">
              <div className="sticky top-28">{filters}</div>
            </aside>
          )}

          <div
            aria-busy={pending}
            className={pending ? 'pointer-events-none opacity-40 transition-opacity' : 'transition-opacity'}
          >
            {/* While a filter is in flight these are the PREVIOUS results.
                Dimmed and inert so they cannot be read as the answer to the
                filter the rail is already showing as selected. */}
            {products.length === 0 && !pending ? (
              <div className="border border-line bg-surface px-6 py-20 text-center">
                <p className="font-display text-[22px] font-bold uppercase text-ink-bright">
                  Nothing matches
                </p>
                <p className="mx-auto mt-3 max-w-sm font-sans text-[13.5px] text-ink-dim">
                  Try removing a filter, or browse everything in the store.
                </p>
                {activeCount > 0 && (
                  <button type="button" onClick={clearAll} className="btn-ghost btn-sm mt-7">
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className={`reveal-grid ${gridClass}`}>
                  {products.map((p, i) => (
                    <ProductCard
                      key={p.id}
                      product={p}
                      priority={i < 4}
                      bundleTier={topTier}
                    />
                  ))}
                </div>

                {nextCursor && (
                  <LoadMore
                    // Keyed on the filters so changing one throws away the
                    // appended pages. Page 4 of the old filter is not page 4
                    // of the new one.
                    key={params.toString()}
                    initialCursor={nextCursor}
                    query={params.toString()}
                    total={total}
                    shown={products.length}
                    gridClassName={gridClass}
                    bundleTier={topTier}
                  />
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Narrow-screen sheet — the same controls, where there is no room
          for a rail beside the grid. Never mounted at the same time as the
          rail; see `useWideScreen`. */}
      {!wide && panel && (
        <div className="fixed inset-0 z-[75]">
          <button
            type="button"
            aria-label="Close filters"
            onClick={() => setPanel(false)}
            className="absolute inset-0 bg-black/75 backdrop-blur-sm"
          />
          <div className="absolute inset-y-0 left-0 flex w-[86%] max-w-xs flex-col border-r border-line bg-base animate-slide-in-right">
            <div className="flex h-16 items-center justify-between border-b border-line px-5">
              <h2 className="font-display text-[18px] font-bold uppercase text-ink-bright">
                Filters
              </h2>
              <button
                type="button"
                onClick={() => setPanel(false)}
                aria-label="Close filters"
                className="p-2 text-ink-dim"
              >
                <X size={20} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5">{filters}</div>
            <div className="border-t border-line p-5">
              <button type="button" onClick={() => setPanel(false)} className="btn-primary w-full">
                Show results
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function FilterGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      {/* The reference sets these as bold sentence-case headings in the
          body face — "Sort by", not "SORT BY" — which is why this is no
          longer the uppercase, letter-spaced label used elsewhere in the
          chrome. The rail is a form, and a form's headings read as words. */}
      <h3 className="mb-4 font-display text-[17px] font-bold text-ink-bright">{title}</h3>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function FilterRow({
  label,
  count,
  active,
  onClick,
}: {
  label: string;
  count?: number;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={[
        'flex w-full items-center justify-between py-1.5 text-left font-sans text-[13.5px] transition-colors',
        active ? 'text-red' : 'text-ink-dim hover:text-ink-bright',
      ].join(' ')}
    >
      <span className="flex items-center gap-2">
        {active && <span className="h-1.5 w-1.5 rounded-full bg-red" aria-hidden />}
        {label}
      </span>
      {count !== undefined && <span className="text-[12px] text-ink-faint">{count}</span>}
    </button>
  );
}

/**
 * A sort option.
 *
 * A real `<input type="radio">` underneath, visually hidden rather than
 * removed: the browser gives arrow-key navigation within the group, the
 * announced role, and the one-of-many semantics for free. A div with
 * `role="radio"` has to reimplement all three.
 */
function Radio({
  name,
  label,
  note,
  checked,
  onChange,
}: {
  name: string;
  label: string;
  note?: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="group flex cursor-pointer items-start gap-3">
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className="mt-[2px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full border border-line-bright transition-colors group-hover:border-white peer-focus-visible:ring-2 peer-focus-visible:ring-red peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-base"
      >
        <span
          className={`h-[9px] w-[9px] rounded-full bg-white transition-transform duration-200 ease-silk ${
            checked ? 'scale-100' : 'scale-0'
          }`}
        />
      </span>
      <span>
        <span
          className={`block font-sans text-[14.5px] leading-snug transition-colors ${
            checked ? 'text-ink-bright' : 'text-ink group-hover:text-ink-bright'
          }`}
        >
          {label}
        </span>
        {note && (
          <span className="mt-0.5 block font-sans text-[11.5px] text-ink-faint">{note}</span>
        )}
      </span>
    </label>
  );
}

/**
 * An availability box.
 *
 * The count is the drill-down number — what ticking this box would actually
 * return given everything else selected — so a box reading 0 is telling the
 * truth about an empty result rather than hiding it until after the click.
 */
function Check({
  label,
  count,
  checked,
  onChange,
}: {
  label: string;
  count?: number;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="group flex cursor-pointer items-center gap-3">
      <input type="checkbox" checked={checked} onChange={onChange} className="peer sr-only" />
      <span
        aria-hidden
        className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[4px] border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-red peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-base ${
          checked ? 'border-white bg-white' : 'border-line-bright group-hover:border-white'
        }`}
      >
        <svg width="11" height="9" viewBox="0 0 11 9" fill="none" aria-hidden>
          <path
            d="M1 4.5L4 7.5L10 1.5"
            stroke="#000"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`transition-opacity duration-150 ${checked ? 'opacity-100' : 'opacity-0'}`}
          />
        </svg>
      </span>
      <span
        className={`font-sans text-[14.5px] transition-colors ${
          checked ? 'text-ink-bright' : 'text-ink group-hover:text-ink-bright'
        }`}
      >
        {label}
      </span>
      {typeof count === 'number' && (
        <span className="ml-auto font-sans text-[12.5px] tabular-nums text-ink-faint">{count}</span>
      )}
    </label>
  );
}
