'use client';

import { useCallback, useMemo, useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { SlidersHorizontal, X } from 'lucide-react';
import ProductCard, { type ProductCardData } from '@/components/shop/ProductCard';
import LoadMore from '@/components/shop/LoadMore';
import type { FilterNode } from '@/modules/catalog/page-data';

export type ShopViewProps = {
  title: string;
  eyebrow?: string;
  description?: string | null;
  products: ProductCardData[];
  categories: FilterNode[];
  collections: { slug: string; title: string; productCount: number }[];
  total?: number;
  /** Keyset cursor for the next page, when there is one. */
  nextCursor?: string | null;
  /** Omitted on pages whose category/collection is fixed by the route. */
  lockedFilter?: 'category' | 'collection';
};

const SORTS = [
  { value: 'newest', label: 'Newest' },
  { value: 'price_asc', label: 'Price: low to high' },
  { value: 'price_desc', label: 'Price: high to low' },
] as const;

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
  description,
  products,
  categories,
  collections,
  total,
  nextCursor,
  lockedFilter,
}: ShopViewProps) {
  const router = useRouter();
  const params = useSearchParams();
  const [panel, setPanel] = useState(false);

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

  const activeCount =
    (current.category && lockedFilter !== 'category' ? 1 : 0) +
    (current.collection && lockedFilter !== 'collection' ? 1 : 0) +
    (current.onSale ? 1 : 0);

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

  const filters = (
    <div className="space-y-8">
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
      <header className="border-b border-line bg-black">
        <div className="shell py-12 lg:py-16">
          {eyebrow && <p className="eyebrow mb-3">{eyebrow}</p>}
          <h1 className="font-display text-d-sm font-bold uppercase text-ink-bright sm:text-d-lg">
            {title}
          </h1>
          {description && (
            <p className="mt-4 max-w-xl font-sans text-[14.5px] leading-relaxed text-ink-dim">
              {description}
            </p>
          )}
        </div>
      </header>

      <div className="shell py-8 lg:py-10">
        {/* Control row: filter toggle left, count and sort right. */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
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
            className={`font-display text-[15px] font-bold uppercase tracking-[0.04em] text-ink-dim transition-opacity ${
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
            {products.length === 1 ? 'piece' : 'pieces'}
          </p>

          <label className="ml-auto flex items-center gap-2.5">
            <span className="font-sans text-[11px] uppercase tracking-label text-ink-dim">
              Sort
            </span>
            <select
              value={current.sort}
              onChange={(e) => setParam('sort', e.target.value)}
              className="border border-line bg-surface px-3 py-2 font-display text-[13px] font-bold uppercase tracking-[0.04em] text-ink-bright outline-none focus:border-line-bright"
            >
              {SORTS.map((s) => (
                <option key={s.value} value={s.value} className="bg-surface">
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* The rail is folded away by default.
            It used to be permanently open on any wide screen, which made the
            listing page read as though it had a navigation sidebar and left
            "Show filters" doing nothing at all above it — the button only
            ever opened the small-screen sheet. Now the rail is what the
            button controls, and the grid takes the full width without it. */}
        <div className={panel ? 'lg:grid lg:grid-cols-[230px_1fr] lg:gap-10' : ''}>
          <aside id="shop-filters" className={panel ? 'hidden lg:block' : 'hidden'}>
            <div className="sticky top-28">{filters}</div>
          </aside>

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
                    <ProductCard key={p.id} product={p} priority={i < 4} />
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
                  />
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Mobile filter sheet */}
      {panel && (
        <div className="fixed inset-0 z-[75] lg:hidden">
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
      <h3 className="mb-3 font-sans text-[11px] font-semibold uppercase tracking-label text-ink-dim">
        {title}
      </h3>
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
