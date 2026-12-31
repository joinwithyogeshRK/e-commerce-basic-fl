'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Pencil, RotateCcw, Search, Trash2 } from 'lucide-react';
import { money } from '@/lib/format';
import { useMisc } from '@/lib/toast';

export type AdminProductRow = {
  id: string;
  slug: string;
  title: string;
  status: string;
  productType: string;
  minPrice: string | null;
  maxPrice: string | null;
  currency: string;
  onSale: boolean;
  version: number;
  variantCount: number;
  primaryImageUrl: string | null;
  /** Set when the product has been deleted. Soft, and reversible. */
  deletedAt: string | null;
  updatedAt: string;
};

/**
 * The status filter.
 *
 * `deleted` is not a product status — deletion is a timestamp, not a value in
 * the enum — but it is what an operator looking for a product they removed
 * would reach for. It maps to `includeDeleted` on the query rather than to
 * `status`, which is why it is handled separately in `setParam`.
 */
const STATUSES = ['', 'draft', 'active', 'archived', 'deleted'];

/**
 * The product table.
 *
 * Every mutation goes through the permission-gated API and then refreshes
 * from the server. Nothing is updated optimistically: a publish can be
 * refused (missing description, no active variant) or rejected as a version
 * conflict, and showing it as succeeded before the server agrees would leave
 * the administrator looking at a state that does not exist.
 */
export default function ProductTable({
  rows,
  activeStatus,
  showingDeleted,
  activeQuery,
  nextCursor,
}: {
  rows: AdminProductRow[];
  activeStatus: string;
  /** True when the list is showing deleted products. */
  showingDeleted: boolean;
  activeQuery: string;
  nextCursor: string | null;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const { toast } = useMisc();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [search, setSearch] = useState(activeQuery);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (!value) next.delete(key);
    else next.set(key, value);
    next.delete('cursor');
    startTransition(() => router.push(`/admin/products?${next.toString()}`));
  };

  async function act(row: AdminProductRow, path: string, method: 'POST' | 'DELETE') {
    setBusy(row.id);
    try {
      const res = await fetch(`/api/v1/admin/products/${row.id}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: method === 'POST' ? JSON.stringify({ version: row.version }) : undefined,
      });
      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        // Surface the server's reason verbatim — "add a description before
        // publishing" is actionable; "something went wrong" is not.
        const blockers = payload?.error?.details?.blockers as string[] | undefined;
        toast(blockers?.[0] ?? payload?.error?.message ?? `Request failed (${res.status})`);
        return;
      }
      toast('Saved');
      startTransition(() => router.refresh());
    } catch {
      toast('Network error — nothing was changed.');
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  }

  return (
    <>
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
            placeholder="Search products"
            className="w-[260px] rounded-full border border-line bg-surface py-2.5 pl-10 pr-4 text-[13px] outline-none focus:border-forest"
          />
        </form>

        <div className="flex gap-1.5">
          {STATUSES.map((s) => {
            const isDeleted = s === 'deleted';
            const active = isDeleted ? showingDeleted : !showingDeleted && activeStatus === s;
            return (
              <button
                key={s || 'all'}
                onClick={() => {
                  // "Deleted" is a different question from "what status",
                  // so choosing it clears the status rather than stacking
                  // with it — a deleted product is always archived, and
                  // asking for "active and deleted" returns nothing.
                  const next = new URLSearchParams(params.toString());
                  next.delete('cursor');
                  if (isDeleted) {
                    next.set('includeDeleted', 'true');
                    next.delete('status');
                  } else {
                    next.delete('includeDeleted');
                    if (s) next.set('status', s);
                    else next.delete('status');
                  }
                  startTransition(() => router.push(`/admin/products?${next.toString()}`));
                }}
                className={`chip ${active ? 'chip-active' : ''}`}
              >
                {s === '' ? 'All' : s}
              </button>
            );
          })}
        </div>
      </div>

      <div className={`mt-6 overflow-hidden rounded-2xl border border-line ${pending ? 'opacity-60' : ''}`}>
        <table className="w-full text-[13px]">
          <thead className="bg-surface text-left text-[11px] uppercase tracking-wide2 text-ink-muted">
            <tr>
              <th className="px-4 py-3 font-medium">Product</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Price</th>
              <th className="px-4 py-3 font-medium">Variants</th>
              <th className="px-4 py-3 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-16 text-center text-ink-muted">
                  No products match those filters.
                </td>
              </tr>
            )}
            {rows.map((row) => (
              <tr key={row.id} className="border-t border-line">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-line bg-surface">
                      {row.primaryImageUrl && (
                        <Image
                          src={row.primaryImageUrl}
                          alt=""
                          fill
                          sizes="44px"
                          className="object-contain p-1"
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate font-medium">{row.title}</p>
                      <p className="truncate text-[12px] text-ink-muted">/{row.slug}</p>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3">
                  <StatusPill status={row.status} />
                </td>
                <td className="px-4 py-3 tabular-nums">
                  {row.minPrice === null
                    ? '—'
                    : row.maxPrice && row.maxPrice !== row.minPrice
                      ? `${money(Number(row.minPrice), row.currency)}–${money(Number(row.maxPrice), row.currency)}`
                      : money(Number(row.minPrice), row.currency)}
                  {row.onSale && <span className="ml-2 text-[11px] text-sale">on sale</span>}
                </td>
                <td className="px-4 py-3 tabular-nums">{row.variantCount}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center justify-end gap-1.5">
                    {/*
                      A deleted product offers one thing: undo.
                      Publishing or archiving something that has been deleted
                      is a contradiction, and a row of controls that cannot
                      apply is worse than no row at all.
                    */}
                    {row.deletedAt ? (
                      <button
                        disabled={busy === row.id}
                        onClick={() => act(row, '/restore', 'POST')}
                        className="btn-secondary btn-sm"
                      >
                        <RotateCcw size={13} /> Restore
                      </button>
                    ) : (
                    <>
                    {row.status !== 'active' && (
                      <button
                        disabled={busy === row.id}
                        onClick={() => act(row, '/publish', 'POST')}
                        className="btn-secondary btn-sm"
                      >
                        Publish
                      </button>
                    )}
                    {row.status === 'active' && (
                      <>
                        <button
                          disabled={busy === row.id}
                          onClick={() => act(row, '/unpublish', 'POST')}
                          className="btn-secondary btn-sm"
                        >
                          Unpublish
                        </button>
                        <button
                          disabled={busy === row.id}
                          onClick={() => act(row, '/archive', 'POST')}
                          className="btn-secondary btn-sm"
                        >
                          Archive
                        </button>
                      </>
                    )}
                    <Link
                      href={`/admin/products/${row.id}`}
                      aria-label={`Edit ${row.title}`}
                      className="rounded-full p-2 text-ink-muted hover:bg-ink/5 hover:text-ink"
                    >
                      <Pencil size={15} />
                    </Link>
                    <button
                      aria-label={`Delete ${row.title}`}
                      onClick={() => setConfirm(row.id)}
                      className="rounded-full p-2 text-ink-muted hover:bg-sale/10 hover:text-sale"
                    >
                      <Trash2 size={15} />
                    </button>
                    </>
                    )}
                  </div>

                  {confirm === row.id && (
                    <div className="mt-2 rounded-xl border border-sale/30 bg-sale/5 p-3 text-left">
                      <p className="text-[12.5px]">
                        Delete <strong>{row.title}</strong>? It is removed from the storefront
                        but kept, so existing orders still resolve — and it can be restored
                        from the Deleted filter.
                      </p>
                      <div className="mt-2 flex gap-2">
                        <button
                          disabled={busy === row.id}
                          onClick={() => act(row, '', 'DELETE')}
                          className="btn-primary btn-sm"
                        >
                          Delete
                        </button>
                        <button onClick={() => setConfirm(null)} className="btn-secondary btn-sm">
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {nextCursor && (
        <div className="mt-6 flex justify-center">
          <button onClick={() => setParam('cursor', nextCursor)} className="btn-secondary">
            Load more
          </button>
        </div>
      )}
    </>
  );
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === 'active'
      ? 'bg-forest/10 text-forest'
      : status === 'archived'
        ? 'bg-ink/10 text-ink-muted'
        : 'bg-clay/15 text-clay';
  return (
    <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium capitalize ${tone}`}>
      {status}
    </span>
  );
}
