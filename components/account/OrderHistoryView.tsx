'use client';

import Image from 'next/image';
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

export type PreviewItem = {
  title: string;
  imageUrl: string | null;
  quantity: number;
  /** Null when the product is no longer sold — then the title is not a link. */
  slug: string | null;
};

export type OrderSummary = {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  grandTotal: string;
  itemCount: number;
  preview: PreviewItem[];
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
        {orders.map((order) => {
          const more = order.itemCount - order.preview.reduce((n, i) => n + i.quantity, 0);
          return (
            <li
              key={order.orderNumber}
              /* Not one big <a>. The row has to carry links to each product
                 as well as to the order, and an anchor cannot contain
                 anchors — the browser drops the inner ones, so the product
                 titles would have rendered as links and navigated to the
                 order instead. */
              className="group rounded-panel border border-line bg-surface p-5 transition-colors duration-300 ease-silk hover:border-line-bright lg:p-6"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span
                  aria-hidden
                  className={`h-4 w-[3px] shrink-0 rounded-pill ${
                    order.status === 'delivered'
                      ? 'bg-white'
                      : order.status === 'cancelled' || order.status === 'returned'
                        ? 'bg-line-bright'
                        : order.status === 'pending'
                          ? 'bg-amber'
                          : 'bg-ink-dim'
                  }`}
                />
                <span
                  className={`rounded-pill px-2.5 py-1 font-display text-[11px] font-bold uppercase tracking-label ${statusTone(order.status)}`}
                >
                  {STATUS_LABEL[order.status] ?? order.status}
                </span>
                <span className="font-sans text-[12.5px] text-ink-dim">
                  {new Date(order.placedAt ?? order.createdAt).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
                </span>
                {/* The order number is reference data, not the headline. It
                    moved off the first line because what a customer scans
                    for is the garment, not an eight-character code. */}
                <Link
                  href={`/account/orders/${order.orderNumber}`}
                  className="font-sans text-[12.5px] text-ink-faint underline-offset-4 transition-colors hover:text-ink-bright hover:underline"
                >
                  {order.orderNumber}
                </Link>
                <span className="ml-auto font-display text-[18px] font-bold tabular-nums text-ink-bright">
                  {money(Number(order.grandTotal), order.currency)}
                </span>
              </div>

              {/* What was actually bought. */}
              <ul className="mt-4 flex flex-wrap gap-x-5 gap-y-3">
                {order.preview.map((item, i) => {
                  const art = (
                    <span className="relative block h-[68px] w-[54px] shrink-0 overflow-hidden rounded-card bg-surface-2">
                      {item.imageUrl && (
                        <Image
                          src={item.imageUrl}
                          alt=""
                          aria-hidden
                          fill
                          sizes="54px"
                          className="object-cover transition-transform duration-500 ease-silk group-hover:scale-[1.04]"
                        />
                      )}
                    </span>
                  );
                  return (
                    <li key={`${item.title}-${i}`} className="flex items-center gap-3">
                      {item.slug ? (
                        <Link
                          href={`/product/${item.slug}`}
                          className="flex items-center gap-3"
                          aria-label={`View ${item.title}`}
                        >
                          {art}
                          <span className="font-display text-[13.5px] font-bold uppercase tracking-tight text-ink transition-colors hover:text-red">
                            {item.title}
                            {item.quantity > 1 && (
                              <span className="ml-1.5 font-sans text-[12px] font-normal text-ink-faint">
                                ×{item.quantity}
                              </span>
                            )}
                          </span>
                        </Link>
                      ) : (
                        <>
                          {art}
                          <span className="font-display text-[13.5px] font-bold uppercase tracking-tight text-ink-dim">
                            {item.title}
                            <span className="mt-0.5 block font-sans text-[11px] font-normal normal-case tracking-normal text-ink-faint">
                              No longer sold
                            </span>
                          </span>
                        </>
                      )}
                    </li>
                  );
                })}

                {more > 0 && (
                  <li className="flex items-center font-sans text-[12.5px] text-ink-faint">
                    +{more} more
                  </li>
                )}
              </ul>

              <div className="mt-4 flex items-center gap-4 border-t border-line-soft pt-4">
                {order.paymentStatus === 'unpaid' && order.status === 'pending' && (
                  <p className="inline-flex items-center gap-1.5 font-sans text-[12px] text-amber">
                    <Clock size={12} aria-hidden /> Payment not completed
                  </p>
                )}
                <Link
                  href={`/account/orders/${order.orderNumber}`}
                  className="ml-auto inline-flex items-center gap-1 font-display text-[12.5px] font-bold uppercase tracking-label text-ink-dim transition-colors hover:text-ink-bright"
                >
                  {order.paymentStatus === 'unpaid' && order.status === 'pending'
                    ? 'Complete payment'
                    : 'View order'}
                  <ChevronRight size={14} aria-hidden />
                </Link>
              </div>
            </li>
          );
        })}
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
