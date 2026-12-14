'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useTransition } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import ProductCard from '@/components/shop/ProductCard';
import { money } from '@/lib/format';
import type { Product } from '@/lib/types';

/**
 * The shop grid and its filters.
 *
 * Client-side for interaction only. Filtering, sorting and pagination all
 * happen in Postgres: every control writes to the URL and the server
 * component re-queries. The previous implementation loaded the whole
 * catalogue into the browser and filtered it in `useMemo`, which cannot
 * survive a catalogue larger than a page of memory and shipped every unsold
 * draft's data to the client.
 */

export type FilterNode = { slug: string; name: string; productCount: number; children?: FilterNode[] };

export type ShopViewProps = {
  products: Product[];
  categories: FilterNode[];
  collections: { slug: string; title: string; productCount: number }[];
  heading: string;
  eyebrow: string;
  /** Count of the current page, not of the whole result set. */
  shown: number;
  nextCursor: string | null;
  /** Hides the category rail on pages that are already scoped to one. */
  lockedFilter?: 'category' | 'collection' | null;
  currency: string;
  emptyMessage?: string;
};

const SORTS = [
  { key: 'newest', label: 'Newest' },
  { key: 'price_asc', label: 'Price: low to high' },
  { key: 'price_desc', label: 'Price: high to low' },
  { key: 'relevance', label: 'Most relevant' },
];

const PRICE_BANDS = [100, 150, 250, 400];

export default function ShopView({
  products,
  categories,
  collections,
  heading,
  eyebrow,
  shown,
  nextCursor,
  lockedFilter = null,
  currency,
  emptyMessage,
}: ShopViewProps) {
  const params = useSearchParams();
  const router = useRouter();
  const [panel, setPanel] = useState(false);
  const [pending, startTransition] = useTransition();

  const category = params.get('category') ?? '';
  const collection = params.get('collection') ?? '';
  const maxPrice = Number(params.get('maxPrice') ?? 0);
  const saleOnly = params.get('onSale') === 'true';
  const query = params.get('q') ?? '';
  const sort = params.get('sort') ?? 'newest';

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (!value) next.delete(key);
    else next.set(key, value);
    // Any filter change invalidates the keyset cursor: it names a row in the
    // previous result set, which no longer exists.
    next.delete('cursor');
    startTransition(() => router.push(`?${next.toString()}`, { scroll: false }));
  };

  const activeFilters = [
    lockedFilter !== 'category' && category
      ? { key: 'category', label: findName(categories, category) ?? category }
      : null,
    lockedFilter !== 'collection' && collection
      ? { key: 'collection', label: collections.find((c) => c.slug === collection)?.title ?? collection }
      : null,
    saleOnly ? { key: 'onSale', label: 'On sale' } : null,
    maxPrice ? { key: 'maxPrice', label: `Under ${money(maxPrice, currency)}` } : null,
    query ? { key: 'q', label: `“${query}”` } : null,
  ].filter(Boolean) as { key: string; label: string }[];

  const filters = (
    <div className="space-y-7">
      {lockedFilter !== 'category' && (
        <FilterGroup title="Category">
          <Option label="Everything" active={!category} onClick={() => setParam('category', null)} />
          {categories.map((c) => (
            <div key={c.slug}>
              <Option
                label={`${c.name} (${c.productCount})`}
                active={category === c.slug}
                onClick={() => setParam('category', c.slug)}
              />
              {category === c.slug && c.children && c.children.length > 0 && (
                <div className="ml-3 mt-1.5 space-y-1.5">
                  {c.children.map((child) => (
                    <Option
                      key={child.slug}
                      label={`${child.name} (${child.productCount})`}
                      active={false}
                      onClick={() => setParam('category', child.slug)}
                    />
                  ))}
                </div>
              )}
            </div>
          ))}
        </FilterGroup>
      )}

      {lockedFilter !== 'collection' && collections.length > 0 && (
        <FilterGroup title="Collection">
          <Option label="All collections" active={!collection} onClick={() => setParam('collection', null)} />
          {collections.map((c) => (
            <Option
              key={c.slug}
              label={`${c.title} (${c.productCount})`}
              active={collection === c.slug}
              onClick={() => setParam('collection', c.slug)}
            />
          ))}
        </FilterGroup>
      )}

      <FilterGroup title="Price">
        {PRICE_BANDS.map((v) => (
          <Option
            key={v}
            label={`Under ${money(v, currency)}`}
            active={maxPrice === v}
            onClick={() => setParam('maxPrice', maxPrice === v ? null : `${v}.00`)}
          />
        ))}
      </FilterGroup>

      <FilterGroup title="Offers">
        <Option
          label="On sale only"
          active={saleOnly}
          onClick={() => setParam('onSale', saleOnly ? null : 'true')}
        />
      </FilterGroup>
    </div>
  );

  return (
    <div className="shell py-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="eyebrow">{eyebrow}</p>
          <h1 className="mt-2 font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
            {heading}
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {shown} piece{shown === 1 ? '' : 's'}
            {nextCursor ? ' shown' : ''}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button onClick={() => setPanel(true)} className="btn-secondary btn-sm lg:hidden">
            <SlidersHorizontal size={14} /> Filters
          </button>
          <label className="sr-only" htmlFor="sort">Sort</label>
          <select
            id="sort"
            value={sort}
            onChange={(e) => setParam('sort', e.target.value)}
            className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
          >
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
          </select>
        </div>
      </header>

      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 py-4">
          {activeFilters.map((f) => (
            <button key={f.key} onClick={() => setParam(f.key, null)} className="chip chip-active">
              {f.label} <X size={12} />
            </button>
          ))}
          <button
            onClick={() => startTransition(() => router.push('/shop'))}
            className="text-[12px] text-ink-muted underline underline-offset-2 hover:text-ink"
          >
            Clear all
          </button>
        </div>
      )}

      <div className="flex gap-10 pt-6">
        <aside className="hidden w-[210px] shrink-0 lg:block">{filters}</aside>

        <div className={`min-w-0 flex-1 transition-opacity ${pending ? 'opacity-50' : ''}`}>
          {products.length === 0 ? (
            <div className="card flex flex-col items-center gap-3 px-6 py-20 text-center">
              <p className="font-display text-[22px]">Nothing matches those filters</p>
              <p className="max-w-[360px] text-[13.5px] text-ink-muted">
                {emptyMessage ??
                  'Try widening the price range or clearing a filter. Ora can help too — ask for something like “hoodies under $150”.'}
              </p>
              <button
                onClick={() => startTransition(() => router.push('/shop'))}
                className="btn-primary mt-2"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-x-4 gap-y-9 md:grid-cols-3 xl:grid-cols-4">
                {products.map((p, i) => (
                  <ProductCard key={p.id} product={p} index={i} />
                ))}
              </div>

              {nextCursor && (
                <div className="mt-14 flex justify-center">
                  <button
                    onClick={() => setParam('cursor', nextCursor)}
                    className="btn-secondary"
                    disabled={pending}
                  >
                    {pending ? 'Loading…' : 'Load more'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {panel && (
        <div className="fixed inset-0 z-[75] lg:hidden">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setPanel(false)} />
          <div className="absolute inset-y-0 left-0 w-[86%] max-w-[330px] overflow-y-auto bg-paper p-5">
            <div className="mb-6 flex items-center justify-between">
              <span className="text-[15px] font-medium">Filters</span>
              <button
                aria-label="Close filters"
                onClick={() => setPanel(false)}
                className="rounded-full p-2 hover:bg-ink/5"
              >
                <X size={17} />
              </button>
            </div>
            {filters}
            <button onClick={() => setPanel(false)} className="btn-primary mt-8 w-full">
              Show {shown} results
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function findName(nodes: FilterNode[], slug: string): string | null {
  for (const n of nodes) {
    if (n.slug === slug) return n.name;
    const inChild = n.children ? findName(n.children, slug) : null;
    if (inChild) return inChild;
  }
  return null;
}

function FilterGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="eyebrow mb-3">{title}</p>
      <div className="space-y-1.5">{children}</div>
    </div>
  );
}

function Option({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={`block w-full text-left text-[13.5px] transition-colors ${
        active ? 'font-medium text-ink' : 'text-ink-muted hover:text-ink'
      }`}
    >
      {active && <span className="mr-1.5">—</span>}
      {label}
    </button>
  );
}
