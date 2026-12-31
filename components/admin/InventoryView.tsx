'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useTransition } from 'react';
import {
  AlertTriangle,
  History,
  ImageOff,
  PackagePlus,
  Search,
  SlidersHorizontal,
  SlidersVertical,
  Warehouse as WarehouseIcon,
  Wrench,
} from 'lucide-react';
import type { WarehouseStatus } from '@/modules/inventory/availability';
import { useMisc } from '@/lib/toast';
import StockActionForm, { type StockAction } from './StockActionForm';
import ThresholdForm from './ThresholdForm';

/**
 * Inventory operations screen.
 *
 * Filters and paging live in the URL and are resolved by the server, so the
 * numbers on screen always come from a fresh query rather than client state
 * that can drift from the database.
 */

export type InventoryItem = {
  variantId: string;
  productId: string;
  productTitle: string;
  /** The photograph for this colour, when the catalogue has one. */
  imageUrl: string | null;
  sku: string;
  options: Record<string, string>;
  onHand: number;
  reserved: number;
  safetyStock: number;
  available: number;
  reorderPoint: number;
  isLowStock: boolean;
  warehouseCode: string | null;
  updatedAt: string | null;
};

export type InventorySummary = {
  trackedVariants: number;
  onHand: number;
  reserved: number;
  available: number;
  lowStock: number;
  outOfStock: number;
  untrackedVariants: number;
};

const SORTS = [
  { key: 'product', label: 'Sort: by product' },
  { key: 'sku', label: 'Sort: by code' },
  { key: 'available_asc', label: 'Sort: least left first' },
  { key: 'available_desc', label: 'Sort: most left first' },
];

export default function InventoryView({
  summary,
  items,
  untracked,
  pagination,
  filters,
  warehouse,
  canWrite,
}: {
  summary: InventorySummary;
  items: InventoryItem[];
  untracked: { variantId: string; sku: string; productTitle: string; options: Record<string, string> }[];
  pagination: { page: number; pages: number; total: number };
  filters: { q: string; lowStock: boolean; sort: string };
  warehouse: WarehouseStatus;
  canWrite: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useMisc();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(filters.q);
  const [action, setAction] = useState<{ kind: StockAction; item: InventoryItem | null } | null>(
    null
  );
  const [thresholdItem, setThresholdItem] = useState<InventoryItem | null>(null);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.delete('page');
    startTransition(() => router.push(`/admin/inventory?${next.toString()}`));
  };

  const onDone = (message: string) => {
    setAction(null);
    toast(message);
    startTransition(() => router.refresh());
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
            Stock
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[13px] text-ink-muted">
            <WarehouseIcon size={14} />
            {warehouse.ok ? (
              <>
                <span className="text-ink">{warehouse.warehouse.name}</span>
                <span className="font-mono text-[12px]">({warehouse.warehouse.code})</span>
                {warehouse.warehouse.city && <span>· {warehouse.warehouse.city}</span>}
              </>
            ) : (
              <span className="text-sale">Warehouse unresolved</span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          <Link href="/admin/inventory/movements" className="btn-secondary">
            <History size={15} /> Stock history
          </Link>
          {canWrite && (
            <button onClick={() => setAction({ kind: 'receive', item: null })} className="btn-primary">
              <PackagePlus size={15} /> Receive stock
            </button>
          )}
        </div>
      </div>

      {!warehouse.ok && (
        <div className="mt-6 rounded-2xl border border-sale/30 bg-sale/5 p-4">
          <p className="flex items-center gap-2 text-[13.5px] font-medium text-sale">
            <AlertTriangle size={15} /> Stock operations are unavailable
          </p>
          <p className="mt-1.5 text-[13px] text-sale">{warehouse.message}</p>
          {warehouse.candidates.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[12.5px] text-sale">
              {warehouse.candidates.map((c) => (
                <li key={c}>— {c}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* units */}
      <div className="mt-7 grid grid-cols-3 gap-3">
        <Stat label="On the shelf" value={summary.onHand} hint="Units physically here" />
        <Stat
          label="Held for orders"
          value={summary.reserved}
          hint="Already promised to a customer"
        />
        <Stat
          label="Free to sell"
          value={summary.available}
          hint="What a customer can buy right now"
        />
      </div>

      {/* variants, by state */}
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Items counted" value={summary.trackedVariants} hint="Sizes with a stock number" />
        <Stat
          label="Not counted yet"
          value={summary.untrackedVariants}
          hint="Never received — unknown, not zero"
        />
        <Stat
          label="Running low"
          value={summary.lowStock}
          hint="At or below the level you set"
          tone={summary.lowStock > 0 ? 'warn' : undefined}
        />
        <Stat
          label="Sold out"
          value={summary.outOfStock}
          hint="Counted, and nothing left to sell"
          tone={summary.outOfStock > 0 ? 'warn' : undefined}
        />
      </div>

      {/* filters */}
      <div className="mt-7 flex flex-wrap items-center gap-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam('q', search || null);
          }}
          className="relative"
        >
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search a product or code"
            className="w-[260px] rounded-full border border-line bg-surface py-2.5 pl-10 pr-4 text-[13px] outline-none focus:border-forest"
          />
        </form>

        <button
          onClick={() => setParam('lowStock', filters.lowStock ? null : 'true')}
          className={`chip ${filters.lowStock ? 'chip-active' : ''}`}
        >
          <AlertTriangle size={12} /> Only what is running low
        </button>

        <label className="sr-only" htmlFor="sort">Sort</label>
        <select
          id="sort"
          value={filters.sort}
          onChange={(e) => setParam('sort', e.target.value)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>{s.label}</option>
          ))}
        </select>
      </div>

      {/* table */}
      <div className={`mt-6 overflow-x-auto rounded-2xl border border-line ${pending ? 'opacity-60' : ''}`}>
        <table className="w-full min-w-[920px] text-[13px]">
          <thead className="bg-surface text-left text-[11px] uppercase tracking-wide2 text-ink-muted">
            <tr>
              <th className="px-4 py-3 font-medium">Item</th>
              <th className="px-4 py-3 font-medium">Code</th>
              <th className="px-4 py-3 text-right font-medium">On the shelf</th>
              <th className="px-4 py-3 text-right font-medium">Held</th>
              <th className="px-4 py-3 text-right font-medium">Kept back</th>
              <th className="px-4 py-3 text-right font-medium">Free to sell</th>
              <th className="px-4 py-3 text-right font-medium">Reorder at</th>
              {canWrite && <th className="px-4 py-3 text-right font-medium">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={canWrite ? 8 : 7} className="px-4 py-16 text-center text-ink-muted">
                  {filters.lowStock
                    ? 'Nothing is below its reorder point.'
                    : 'Nothing counted matches that search.'}
                </td>
              </tr>
            )}

            {items.map((item) => (
              <tr key={item.variantId} className="border-t border-line">
                <td className="px-4 py-3">
                  {/*
                    The picture, beside the name.
                    A stock list reads as rows of near-identical text —
                    "Anchor Jogger L·Grey Marl" four times over — and the
                    person counting the shelf is holding the garment, not the
                    SKU. The thumbnail is how you know you are adjusting the
                    right one. It prefers a photograph of this row's own
                    colour; see `stockThumbnail`.
                  */}
                  <div className="flex items-center gap-3">
                    <span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-line bg-ink/5">
                      {item.imageUrl ? (
                        // A plain <img>: these urls are arbitrary hosts and
                        // next/image would need each one allow-listed in
                        // next.config before a photograph could appear.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={item.imageUrl}
                          alt=""
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span
                          aria-hidden
                          className="flex h-full w-full items-center justify-center text-ink-faint"
                        >
                          <ImageOff size={15} strokeWidth={1.5} />
                        </span>
                      )}
                    </span>
                    <span className="min-w-0">
                      <p className="font-medium">{item.productTitle}</p>
                      <p className="text-[12px] text-ink-muted">
                        {describeOptions(item.options) || 'No options'}
                      </p>
                    </span>
                  </div>
                </td>
                <td className="px-4 py-3 font-mono text-[12px] text-ink-muted">{item.sku}</td>
                <td className="px-4 py-3 text-right tabular-nums">{item.onHand}</td>
                <td className="px-4 py-3 text-right tabular-nums">{item.reserved}</td>
                <td className="px-4 py-3 text-right tabular-nums">{item.safetyStock}</td>
                <td className="px-4 py-3 text-right tabular-nums">
                  <span className={item.isLowStock ? 'font-medium text-sale' : ''}>
                    {item.available}
                  </span>
                  {item.isLowStock && (
                    <AlertTriangle size={12} className="ml-1.5 inline text-sale" aria-label="Running low" />
                  )}
                </td>
                <td className="px-4 py-3 text-right tabular-nums text-ink-muted">
                  {item.reorderPoint || '—'}
                </td>
                {canWrite && (
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        onClick={() => setAction({ kind: 'receive', item })}
                        className="btn-secondary btn-sm"
                      >
                        Receive
                      </button>
                      <button
                        onClick={() => setAction({ kind: 'adjust', item })}
                        className="btn-secondary btn-sm"
                        title="Correct the count for this item"
                      >
                        <Wrench size={13} /> Adjust
                      </button>
                      <button
                        onClick={() => setAction({ kind: 'damage', item })}
                        className="btn-secondary btn-sm"
                        title="Record stock that was damaged, lost or stolen"
                      >
                        Damaged
                      </button>
                      <button
                        onClick={() => setThresholdItem(item)}
                        className="btn-secondary btn-sm"
                        title="Set how much to keep back, and when to reorder"
                      >
                        <SlidersVertical size={13} /> Levels
                      </button>
                      <Link
                        href={`/admin/inventory/movements?variantId=${item.variantId}`}
                        className="rounded-full p-2 text-ink-muted hover:bg-ink/5 hover:text-ink"
                        aria-label={`History for ${item.sku}`}
                      >
                        <History size={15} />
                      </Link>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pagination.pages > 1 && (
        <div className="mt-5 flex items-center justify-between text-[13px] text-ink-muted">
          <span>
            Page {pagination.page} of {pagination.pages} · {pagination.total} items
          </span>
          <div className="flex gap-2">
            <button
              disabled={pagination.page <= 1}
              onClick={() => setParam('page', String(pagination.page - 1))}
              className="btn-secondary btn-sm"
            >
              Previous
            </button>
            <button
              disabled={pagination.page >= pagination.pages}
              onClick={() => setParam('page', String(pagination.page + 1))}
              className="btn-secondary btn-sm"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* never-received variants */}
      {untracked.length > 0 && (
        <section className="mt-12">
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={15} className="text-ink-muted" />
            <h2 className="text-[15px] font-medium">Never counted</h2>
          </div>
          <p className="mt-1 text-[12.5px] text-ink-muted">
            These have never been counted, so the shop does not know how many there are —
            unknown, not zero. Receive a delivery to start counting them.
          </p>
          <div className="mt-4 overflow-hidden rounded-2xl border border-line">
            <table className="w-full text-[13px]">
              <tbody>
                {untracked.map((u) => (
                  <tr key={u.variantId} className="border-b border-line last:border-b-0">
                    <td className="px-4 py-2.5">
                      {u.productTitle}
                      <span className="ml-2 text-[12px] text-ink-muted">
                        {describeOptions(u.options)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-ink-muted">{u.sku}</td>
                    <td className="px-4 py-2.5 text-right">
                      {canWrite && (
                        <button
                          onClick={() =>
                            setAction({
                              kind: 'receive',
                              item: {
                                variantId: u.variantId,
                                productId: '',
                                productTitle: u.productTitle,
                                imageUrl: null,
                                sku: u.sku,
                                options: u.options,
                                onHand: 0,
                                reserved: 0,
                                safetyStock: 0,
                                available: 0,
                                reorderPoint: 0,
                                isLowStock: false,
                                warehouseCode: null,
                                updatedAt: null,
                              },
                            })
                          }
                          className="btn-secondary btn-sm"
                        >
                          Receive
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {action && canWrite && (
        <StockActionForm
          kind={action.kind}
          item={action.item}
          onClose={() => setAction(null)}
          onDone={onDone}
        />
      )}

      {thresholdItem && canWrite && (
        <ThresholdForm
          item={thresholdItem}
          onClose={() => setThresholdItem(null)}
          onDone={(message) => {
            setThresholdItem(null);
            toast(message);
            startTransition(() => router.refresh());
          }}
        />
      )}
    </>
  );
}

function describeOptions(options: Record<string, string>): string {
  return Object.entries(options)
    .filter(([key]) => key !== 'colorHex' && key !== 'colourHex')
    .map(([, value]) => value)
    .join(' · ');
}

/**
 * A figure with the definition that produced it.
 *
 * The hint is not decoration: "untracked" and "out of stock" are easy to
 * confuse, and confusing them means an operator reorders something that
 * already has stock, or ignores something that has none.
 */
function Stat({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: number;
  hint?: string;
  tone?: 'warn';
}) {
  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3.5">
      <p className="text-[11px] uppercase tracking-wide2 text-ink-muted">{label}</p>
      <p className={`mt-1 text-[22px] font-medium tabular-nums ${tone === 'warn' ? 'text-sale' : ''}`}>
        {value.toLocaleString()}
      </p>
      {hint && <p className="mt-1 text-[11.5px] leading-snug text-ink-muted">{hint}</p>}
    </div>
  );
}
