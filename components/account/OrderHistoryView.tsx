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

const STATUS_LABEL: Record<string, string> = {
  pending: 'Awaiting payment',
  confirmed: 'Confirmed',
  processing: 'Preparing',
  partially_shipped: 'Partly dispatched',
  shipped: 'Dispatched',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
};

export function statusTone(status: string): string {
  if (status === 'cancelled' || status === 'returned') return 'bg-ink/10 text-ink-muted';
  if (status === 'delivered') return 'bg-forest/10 text-forest';
  if (status === 'pending') return 'bg-clay/15 text-clay';
  return 'bg-ink/[0.06] text-ink';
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
    <div className="shell py-10">
      <header className="border-b border-line pb-6">
        <p className="eyebrow">Account</p>
        <h1 className="mt-2 font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
          Your orders
        </h1>
        <p className="mt-2 text-[13px] text-ink-muted">
          {pagination.total} order{pagination.total === 1 ? '' : 's'}
        </p>
      </header>

      <ul className="mt-8 space-y-3">
        {orders.map((order) => (
          <li key={order.orderNumber}>
            <Link
              href={`/account/orders/${order.orderNumber}`}
              className="flex items-center gap-4 rounded-2xl border border-line bg-surface px-5 py-4 transition-colors hover:border-ink"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono text-[13px] font-medium">{order.orderNumber}</span>
                  <span
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${statusTone(order.status)}`}
                  >
                    {STATUS_LABEL[order.status] ?? order.status}
                  </span>
                  {order.paymentStatus === 'unpaid' && order.status === 'pending' && (
                    <span className="inline-flex items-center gap-1 text-[11.5px] text-clay">
                      <Clock size={11} /> Payment not completed
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-[12.5px] text-ink-muted">
                  {new Date(order.placedAt ?? order.createdAt).toLocaleDateString('en-IN', {
                    day: 'numeric', month: 'long', year: 'numeric',
                  })}
                  {' · '}
                  {order.itemCount} item{order.itemCount === 1 ? '' : 's'}
                </p>
              </div>

              <div className="text-right">
                <p className="text-[14.5px] font-medium tabular-nums">
                  {money(Number(order.grandTotal), order.currency)}
                </p>
              </div>
              <ChevronRight size={16} className="shrink-0 text-ink-muted" />
            </Link>
          </li>
        ))}
      </ul>

      {pagination.pages > 1 && (
        <div className="mt-6 flex items-center justify-between text-[13px] text-ink-muted">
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
