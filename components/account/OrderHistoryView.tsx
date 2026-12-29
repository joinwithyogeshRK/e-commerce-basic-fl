'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronRight, Clock } from 'lucide-react';
import { money } from '@/lib/format';

/**
 * Order history list.
 *
 * Payment state is shown plainly. An order awaiting payment says so, with
 * the deadline by which its stock is held — a customer who sees "pending"
 * with no explanation assumes something is wrong.
 */

export type OrderSummary = {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  grandTotal: string;
  itemCount: number;
  placedAt: string | null;
  reservationExpiresAt: string | null;
  createdAt: string;
};

/** Customer-facing names for the database's status enum. Shared with the
 *  detail page so one order never reads "Dispatched" in the list and
 *  "shipped" on its own page. */
export const STATUS_LABEL: Record<string, string> = {
  pending: 'Awaiting payment',
  confirmed: 'Confirmed',
  processing: 'Preparing',
  partially_shipped: 'Partly dispatched',
  shipped: 'Dispatched',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
};

/**
 * The chip's colour.
 *
 * On-system rather than semantic-green: this palette has no green, and the
 * compatibility aliases these screens were written against map `forest` to
 * grey and `clay` to amber — so the old code was asking for a green chip and
 * silently getting a grey one. Delivered is white because white is this
 * system's "finished"; anything still owed from the customer is amber;
 * anything that stopped is dim.
 */
export function statusTone(status: string): string {
  if (status === 'cancelled' || status === 'returned')
    return 'bg-surface-3 text-ink-faint';
  if (status === 'delivered') return 'bg-white text-black';
  if (status === 'pending') return 'bg-amber/15 text-amber';
  return 'bg-surface-3 text-ink-bright';
}

export default function OrderHistoryView({
  orders,
  pagination,
}: {
  orders: OrderSummary[];
  pagination: { page: number; pages: number; total: number };
}) {
  const router = useRouter();
  const params = useSearchParams();

  const goto = (page: number) => {
    const next = new URLSearchParams(params.toString());
    next.set('page', String(page));
    router.push(`/account/orders?${next.toString()}`);
  };

  return (
    <div className="shell py-9 lg:py-12">
      <header className="border-b border-line pb-7">
        <p className="eyebrow">Account</p>
        <h1 className="mt-2.5 font-display text-[clamp(2rem,4.5vw,3rem)] font-bold uppercase leading-none tracking-tight text-ink-bright">
          Your orders
        </h1>
        <p className="mt-3 font-sans text-[13.5px] text-ink-dim">
          {pagination.total} order{pagination.total === 1 ? '' : 's'}
        </p>
      </header>

      <ul className="mt-8 space-y-3">
        {orders.map((order) => (
          <li key={order.orderNumber}>
            <Link
              href={`/account/orders/${order.orderNumber}`}
              className="group flex items-center gap-5 rounded-panel border border-line bg-surface px-5 py-5 transition-colors duration-300 ease-silk hover:border-line-bright hover:bg-surface-2 lg:px-6"
            >
              {/* A quiet rail in the status colour. It gives the row a left
                  edge to scan down, which a list of near-identical cards
                  otherwise has none of. */}
              <span
                aria-hidden
                className={`h-[46px] w-[3px] shrink-0 rounded-pill ${
                  order.status === 'delivered'
                    ? 'bg-white'
                    : order.status === 'cancelled' || order.status === 'returned'
                      ? 'bg-line-bright'
                      : order.status === 'pending'
                        ? 'bg-amber'
                        : 'bg-ink-dim'
                }`}
              />

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-display text-[15px] font-bold uppercase tracking-tight text-ink-bright">
                    {order.orderNumber}
                  </span>
                  <span
                    className={`rounded-pill px-2.5 py-1 font-display text-[11px] font-bold uppercase tracking-label ${statusTone(order.status)}`}
                  >
                    {STATUS_LABEL[order.status] ?? order.status}
                  </span>
                </div>

                <p className="mt-2 font-sans text-[13px] text-ink-dim">
                  {new Date(order.placedAt ?? order.createdAt).toLocaleDateString('en-IN', {
                    day: 'numeric', month: 'long', year: 'numeric',
                  })}
                  {' · '}
                  {order.itemCount} item{order.itemCount === 1 ? '' : 's'}
                </p>

                {/* Said once, on its own line, instead of a third chip in a
                    row that already carries two. The chip above says the
                    status; this says what the customer has to do about it. */}
                {order.paymentStatus === 'unpaid' && order.status === 'pending' && (
                  <p className="mt-2 inline-flex items-center gap-1.5 font-sans text-[12px] text-amber">
                    <Clock size={12} aria-hidden /> Payment not completed
                  </p>
                )}
              </div>

              <p className="font-display text-[17px] font-bold tabular-nums text-ink-bright">
                {money(Number(order.grandTotal), order.currency)}
              </p>
              <ChevronRight
                size={17}
                aria-hidden
                className="shrink-0 text-ink-faint transition-transform duration-300 ease-silk group-hover:translate-x-0.5 group-hover:text-ink-bright"
              />
            </Link>
          </li>
        ))}
      </ul>

      {pagination.pages > 1 && (
        <div className="mt-8 flex items-center justify-between font-sans text-[13px] text-ink-dim">
          <span>Page {pagination.page} of {pagination.pages}</span>
          <div className="flex gap-2">
            <button
              disabled={pagination.page <= 1}
              onClick={() => goto(pagination.page - 1)}
              className="btn-secondary btn-sm"
            >
              Previous
            </button>
            <button
              disabled={pagination.page >= pagination.pages}
              onClick={() => goto(pagination.page + 1)}
              className="btn-secondary btn-sm"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
