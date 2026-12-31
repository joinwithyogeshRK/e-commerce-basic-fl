'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Search } from 'lucide-react';
import { money } from '@/lib/format';
import { DELIVERY_WORDS, ORDER_STAGE, PAYMENT_WORDS, words } from '@/lib/admin-words';

export type AdminOrderRow = {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  fulfillmentStatus: string | null;
  currency: string;
  grandTotal: string;
  itemCount: number;
  customerName: string | null;
  phone: string | null;
  createdAt: string;
};

/** Order administration. Read for support; writes need `ORDER_WRITE_ANY`. */

/**
 * The filter dropdowns.
 *
 * The empty string is "no filter" and needs its own wording; every other
 * option is the shop's word for that enum value, from `lib/admin-words`.
 * The lists are explicit rather than derived from the enum because a filter
 * offers the states an operator actually searches by — `partially_shipped`
 * has never occurred and would be a dead option.
 */
const ORDER_STATUSES = ['', 'pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];
const PAYMENT_STATUSES = ['', 'unpaid', 'authorized', 'paid', 'refunded', 'failed'];

const stageOption = (s: string) => (s === '' ? 'Any stage' : words(ORDER_STAGE, s));
const paymentOption = (s: string) => (s === '' ? 'Paid or not' : words(PAYMENT_WORDS, s));

export default function AdminOrdersView({
  orders,
  pagination,
  filters,
  canWrite,
}: {
  orders: AdminOrderRow[];
  pagination: { page: number; pages: number; total: number };
  filters: { q: string; status: string; paymentStatus: string };
  canWrite: boolean;
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(filters.q);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.delete('page');
    startTransition(() => router.push(`/admin/orders?${next.toString()}`));
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
            Orders
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {pagination.total} order{pagination.total === 1 ? '' : 's'}
            {!canWrite && ' · read only'}
          </p>
        </div>
      </div>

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
            placeholder="Order number, phone or email"
            className="w-[250px] rounded-full border border-line bg-surface py-2.5 pl-10 pr-4 text-[13px] outline-none focus:border-forest"
          />
        </form>

        <select
          aria-label="Filter by stage"
          value={filters.status}
          onChange={(e) => setParam('status', e.target.value || null)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          {ORDER_STATUSES.map((s) => (
            <option key={s || 'all'} value={s}>{stageOption(s)}</option>
          ))}
        </select>

        <select
          aria-label="Filter by payment"
          value={filters.paymentStatus}
          onChange={(e) => setParam('paymentStatus', e.target.value || null)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          {PAYMENT_STATUSES.map((s) => (
            <option key={s || 'all'} value={s}>{paymentOption(s)}</option>
          ))}
        </select>
      </div>

      <div className={`mt-6 overflow-x-auto rounded-2xl border border-line ${pending ? 'opacity-60' : ''}`}>
        <table className="w-full min-w-[820px] text-[13px]">
          <thead className="bg-surface text-left text-[11px] uppercase tracking-wide2 text-ink-muted">
            <tr>
              <th className="px-4 py-3 font-medium">Order</th>
              <th className="px-4 py-3 font-medium">Placed</th>
              <th className="px-4 py-3 font-medium">Customer</th>
              <th className="px-4 py-3 font-medium">Stage</th>
              <th className="px-4 py-3 font-medium">Payment</th>
              <th className="px-4 py-3 font-medium">Delivery</th>
              <th className="px-4 py-3 text-right font-medium">Items</th>
              <th className="px-4 py-3 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.length === 0 && (
              <tr>
                <td colSpan={8} className="px-4 py-16 text-center text-ink-muted">
                  No orders match that search.
                </td>
              </tr>
            )}
            {orders.map((o) => (
              <tr key={o.orderNumber} className="border-t border-line hover:bg-ink/[0.02]">
                <td className="px-4 py-3">
                  <Link
                    href={`/admin/orders/${o.orderNumber}`}
                    className="font-mono text-[12.5px] font-medium hover:underline"
                  >
                    {o.orderNumber}
                  </Link>
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-ink-muted">
                  {new Date(o.createdAt).toLocaleDateString('en-IN', {
                    day: '2-digit', month: 'short', year: 'numeric',
                  })}
                </td>
                <td className="px-4 py-3">
                  {o.customerName ?? '—'}
                  {o.phone && <span className="ml-2 text-[12px] text-ink-muted">{o.phone}</span>}
                </td>
                <td className="px-4 py-3">
                  {words(ORDER_STAGE, o.status)}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${
                      o.paymentStatus === 'paid'
                        ? 'bg-forest/10 text-forest'
                        : o.paymentStatus === 'failed'
                          ? 'bg-sale/10 text-sale'
                          : 'bg-clay/15 text-clay'
                    }`}
                  >
                    {words(PAYMENT_WORDS, o.paymentStatus)}
                  </span>
                </td>
                {/* Separate column, deliberately. Payment and fulfilment
                    answer different questions and move independently — an
                    order can be paid and unpacked for a week. */}
                <td className="px-4 py-3">
                  {o.fulfillmentStatus ? (
                    <span
                      className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium ${
                        o.fulfillmentStatus === 'delivered'
                          ? 'bg-forest/10 text-forest'
                          : o.fulfillmentStatus === 'cancelled' ||
                              o.fulfillmentStatus === 'rto' ||
                              o.fulfillmentStatus === 'returned'
                            ? 'bg-sale/10 text-sale'
                            : 'bg-ink/[0.06] text-ink'
                      }`}
                    >
                      {words(DELIVERY_WORDS, o.fulfillmentStatus)}
                    </span>
                  ) : (
                    // Deliberately not "none": a delivery only begins once the
                    // money has arrived, and saying so is the explanation.
                    <span className="text-[12px] text-ink-muted">Starts once paid</span>
                  )}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">{o.itemCount}</td>
                <td className="px-4 py-3 text-right tabular-nums">
                  {money(Number(o.grandTotal), o.currency)}
                </td>
              </tr>
            ))}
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
