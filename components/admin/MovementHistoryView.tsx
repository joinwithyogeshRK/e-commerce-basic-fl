'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useTransition } from 'react';
import { ChevronLeft, Search } from 'lucide-react';

/**
 * Inventory movement history.
 *
 * Append-only: this view renders the ledger and offers no mutation. The
 * running balance comes from the server, computed over the whole partition,
 * so it stays correct under filtering and paging.
 */

export type Movement = {
  id: string;
  variantId: string;
  sku: string;
  productTitle: string;
  options: Record<string, string>;
  reason: string;
  onHandDelta: number;
  reservedDelta: number;
  balanceAfter: number;
  referenceType: string | null;
  note: string | null;
  actorLabel: string | null;
  createdAt: string;
};

const REASONS = [
  '',
  'receipt',
  'manual_adjustment',
  'shrinkage',
  'reservation_hold',
  'reservation_release',
  'reservation_expiry',
  'order_commit',
  'order_cancel',
  'return_restock',
];

const LABELS: Record<string, string> = {
  receipt: 'Receipt',
  manual_adjustment: 'Adjustment',
  shrinkage: 'Damaged / written off',
  reservation_hold: 'Reservation held',
  reservation_release: 'Reservation released',
  reservation_expiry: 'Reservation expired',
  order_commit: 'Order committed',
  order_cancel: 'Order cancelled',
  return_restock: 'Return restocked',
};

export default function MovementHistoryView({
  items,
  pagination,
  filters,
}: {
  items: Movement[];
  pagination: { page: number; pages: number; total: number };
  filters: { sku: string; reason: string; from: string; to: string; variantId: string };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [sku, setSku] = useState(filters.sku);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.delete('page');
    startTransition(() => router.push(`/admin/inventory/movements?${next.toString()}`));
  };

  const asDate = (iso: string) => (iso ? iso.slice(0, 10) : '');

  return (
    <>
      <Link
        href="/admin/inventory"
        className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink"
      >
        <ChevronLeft size={15} /> Inventory
      </Link>

      <h1 className="mt-4 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
        Movement history
      </h1>
      <p className="mt-2 text-[13px] text-ink-muted">
        {pagination.total} movement{pagination.total === 1 ? '' : 's'} · append-only. Corrections are
        recorded as new entries, never by editing a past one.
      </p>

      <div className="mt-7 flex flex-wrap items-center gap-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam('sku', sku || null);
          }}
          className="relative"
        >
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted" />
          <input
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            placeholder="SKU"
            className="w-[200px] rounded-full border border-line bg-surface py-2.5 pl-10 pr-4 text-[13px] outline-none focus:border-forest"
          />
        </form>

        <select
          aria-label="Movement type"
          value={filters.reason}
          onChange={(e) => setParam('reason', e.target.value || null)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          {REASONS.map((r) => (
            <option key={r || 'all'} value={r}>{r === '' ? 'All types' : LABELS[r] ?? r}</option>
          ))}
        </select>

        <label className="flex items-center gap-2 text-[12.5px] text-ink-muted">
          From
          <input
            type="date"
            value={asDate(filters.from)}
            onChange={(e) =>
              setParam('from', e.target.value ? `${e.target.value}T00:00:00.000Z` : null)
            }
            className="rounded-full border border-line bg-surface px-3 py-2 text-[13px] outline-none focus:border-forest"
          />
        </label>
        <label className="flex items-center gap-2 text-[12.5px] text-ink-muted">
          To
          <input
            type="date"
            value={asDate(filters.to)}
            onChange={(e) =>
              setParam('to', e.target.value ? `${e.target.value}T23:59:59.999Z` : null)
            }
            className="rounded-full border border-line bg-surface px-3 py-2 text-[13px] outline-none focus:border-forest"
          />
        </label>

        {(filters.sku || filters.reason || filters.from || filters.to || filters.variantId) && (
          <button
            onClick={() => startTransition(() => router.push('/admin/inventory/movements'))}
            className="text-[12px] text-ink-muted underline underline-offset-2 hover:text-ink"
          >
            Clear filters
          </button>
        )}
      </div>

      <div className={`mt-6 overflow-x-auto rounded-2xl border border-line ${pending ? 'opacity-60' : ''}`}>
        <table className="w-full min-w-[900px] text-[13px]">
          <thead className="bg-surface text-left text-[11px] uppercase tracking-wide2 text-ink-muted">
            <tr>
              <th className="px-4 py-3 font-medium">When</th>
              <th className="px-4 py-3 font-medium">Product / variant</th>
              <th className="px-4 py-3 font-medium">SKU</th>
              <th className="px-4 py-3 font-medium">Type</th>
              <th className="px-4 py-3 text-right font-medium">Change</th>
              <th className="px-4 py-3 text-right font-medium">Balance after</th>
              <th className="px-4 py-3 font-medium">Note</th>
              <th className="px-4 py-3 font-medium">By</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-16 text-center text-ink-muted">
                  No movements match those filters.
                </td>
              </tr>
            )}
            {items.map((m) => {
              const delta = m.onHandDelta !== 0 ? m.onHandDelta : m.reservedDelta;
              const isReserved = m.onHandDelta === 0 && m.reservedDelta !== 0;
              return (
                <tr key={m.id} className="border-t border-line align-top">
                  <td className="whitespace-nowrap px-4 py-3 text-ink-muted">
                    {new Date(m.createdAt).toLocaleString('en-GB', {
                      day: '2-digit', month: 'short', year: 'numeric',
                      hour: '2-digit', minute: '2-digit',
                    })}
                  </td>
                  <td className="px-4 py-3">
                    <p>{m.productTitle}</p>
                    <p className="text-[12px] text-ink-muted">
                      {Object.entries(m.options)
                        .filter(([k]) => k !== 'colorHex' && k !== 'colourHex')
                        .map(([, v]) => v)
                        .join(' · ')}
                    </p>
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px] text-ink-muted">{m.sku}</td>
                  <td className="px-4 py-3">{LABELS[m.reason] ?? m.reason}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    <span className={delta < 0 ? 'text-sale' : delta > 0 ? 'text-forest' : ''}>
                      {delta > 0 ? `+${delta}` : delta}
                    </span>
                    {isReserved && <span className="ml-1 text-[11px] text-ink-muted">res.</span>}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{m.balanceAfter}</td>
                  <td className="max-w-[260px] px-4 py-3 text-[12.5px] text-ink-muted">
                    {m.note ?? '—'}
                  </td>
                  <td className="px-4 py-3 text-[12.5px] text-ink-muted">
                    {m.actorLabel ?? 'System'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {pagination.pages > 1 && (
        <div className="mt-5 flex items-center justify-between text-[13px] text-ink-muted">
          <span>Page {pagination.page} of {pagination.pages}</span>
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
    </>
  );
}
