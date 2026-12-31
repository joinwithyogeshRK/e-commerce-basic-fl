'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, ChevronLeft, ShieldCheck } from 'lucide-react';
import { money } from '@/lib/format';
import PayNowButton from '@/components/payments/PayNowButton';
import OrderProgress from './OrderProgress';
import { STATUS_LABEL, statusTone } from './OrderHistoryView';

/**
 * One order, rendered entirely from its own snapshots.
 *
 * Nothing here links to the live catalogue: the title, SKU, options and price
 * shown are the ones recorded at purchase, so a later rename or reprice
 * cannot change what this invoice says.
 */

type OrderDetail = {
  orderNumber: string;
  status: string;
  paymentStatus: string;
  currency: string;
  totals: {
    subtotal: string; discount: string; shipping: string; tax: string; grandTotal: string;
  };
  grandTotalMinor: number;
  shippingAddress: Record<string, unknown>;
  placedAt: string | null;
  cancelledAt: string | null;
  reservationExpiresAt: string | null;
  items: {
    productTitle: string;
    variantTitle: string | null;
    sku: string;
    options: Record<string, string>;
    imageUrl: string | null;
    quantity: number;
    unitPrice: string;
    lineTotal: string;
    /** Live catalogue slug, or null once the product is withdrawn. */
    productSlug: string | null;
  }[];
  history: { fromStatus: string | null; toStatus: string; note: string | null; at: string }[];
};

export default function OrderDetailView({
  order,
  paymentsConfigured,
}: {
  order: OrderDetail;
  paymentsConfigured: boolean;
}) {
  const price = (v: string) => money(Number(v), order.currency);
  const address = order.shippingAddress as Record<string, string | null>;
  const awaitingPayment = order.status === 'pending' && order.paymentStatus === 'unpaid';
  const router = useRouter();
  const search = useSearchParams();
  // `?pay=1` is checkout saying "open the payment window for me". It is a
  // hint, not state: refreshing without it simply shows the button.
  const [autoOpen] = useState(() => search.get('pay') === '1');
  const canPay = awaitingPayment && paymentsConfigured;

  // Drop `pay=1` once it has been read, so a reload does not reopen Razorpay
  // and the back button does not land on a half-finished payment.
  useEffect(() => {
    if (!autoOpen) return;
    const next = new URLSearchParams(search.toString());
    next.delete('pay');
    const query = next.toString();
    router.replace(`/account/orders/${order.orderNumber}${query ? `?${query}` : ''}`, {
      scroll: false,
    });
  }, [autoOpen, order.orderNumber, router, search]);

  return (
    <div className="shell py-9 lg:py-12">
      <Link
        href="/account/orders"
        className="inline-flex items-center gap-1.5 font-sans text-[13px] text-ink-dim transition-colors hover:text-ink-bright"
      >
        <ChevronLeft size={15} /> Your orders
      </Link>

      <header className="mt-5 flex flex-wrap items-start justify-between gap-5 border-b border-line pb-7">
        <div>
          <p className="eyebrow">Order</p>
          {/* The number is the thing a customer quotes down a phone line, so
              it is set in the tabular display face rather than the body one
              — digits that line up and cannot be misread for each other. */}
          <h1 className="mt-2.5 font-display text-[clamp(1.8rem,4vw,2.6rem)] font-bold uppercase leading-none tracking-tight text-ink-bright">
            {order.orderNumber}
          </h1>
          <p className="mt-3 font-sans text-[13.5px] text-ink-dim">
            Placed{' '}
            {order.placedAt
              ? new Date(order.placedAt).toLocaleString('en-IN', {
                  day: 'numeric', month: 'long', year: 'numeric',
                  hour: '2-digit', minute: '2-digit',
                })
              : '—'}
          </p>
        </div>
        <span
          className={`rounded-pill px-3.5 py-1.5 font-display text-[12px] font-bold uppercase tracking-label ${statusTone(order.status)}`}
        >
          {STATUS_LABEL[order.status] ?? order.status}
        </span>
      </header>

      {/* Where it has got to. Above the payment prompt, because a customer
          opening this page wants that answer before anything else. */}
      <div className="mt-7">
        <OrderProgress
          status={order.status}
          paymentStatus={order.paymentStatus}
          history={order.history}
        />
      </div>

      {awaitingPayment && (
        <div className="mt-6 flex items-start gap-3 rounded-panel border border-amber/35 bg-amber/[0.06] px-5 py-4">
          <AlertTriangle size={17} className="mt-0.5 shrink-0 text-amber" />
          <div>
            <p className="font-display text-[15px] font-bold uppercase tracking-tight text-ink-bright">
              Payment has not been completed
            </p>
            <p className="mt-1.5 font-sans text-[13.5px] leading-relaxed text-ink-dim">
              Stock is held for this order
              {order.reservationExpiresAt && (
                <>
                  {' '}until{' '}
                  {new Date(order.reservationExpiresAt).toLocaleString('en-IN', {
                    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                  })}
                </>
              )}
              .{' '}
              {paymentsConfigured
                ? 'Complete the payment to confirm it.'
                : 'Online payment is not available yet — we will be in touch to arrange it.'}
            </p>
          </div>
        </div>
      )}

      {canPay && (
        <div className="mt-5 max-w-sm">
          <PayNowButton
            orderNumber={order.orderNumber}
            amountMinor={order.grandTotalMinor}
            currency={order.currency}
            prefill={{ name: address.fullName, phone: address.phone }}
            autoOpen={autoOpen}
            // The webhook has landed and the order is paid; re-render from
            // the server rather than patching a status in place.
            onConfirmed={() => router.refresh()}
          />
        </div>
      )}

      <div className="mt-10 flex flex-col gap-10 lg:flex-row lg:gap-12">
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[19px] font-bold uppercase tracking-tight text-ink-bright">
            {order.items.length} item{order.items.length === 1 ? '' : 's'}
          </h2>
          <ul className="mt-5 divide-y divide-line-soft border-y border-line">
            {order.items.map((item) => (
              <li key={item.sku} className="flex gap-5 py-6">
                {/* The photograph fills its frame rather than sitting inside
                    padding — a garment shot letterboxed in a bordered box is
                    what made this list read as a spreadsheet. */}
                {(() => {
                  const art = (
                    <span className="relative block h-[104px] w-[80px] shrink-0 overflow-hidden rounded-card bg-surface-2">
                      {item.imageUrl && (
                        <Image
                          src={item.imageUrl}
                          alt={item.productTitle}
                          fill
                          sizes="80px"
                          className="object-cover transition-transform duration-500 ease-silk hover:scale-[1.05]"
                        />
                      )}
                    </span>
                  );
                  return item.productSlug ? (
                    <Link href={`/product/${item.productSlug}`} aria-label={`View ${item.productTitle}`}>
                      {art}
                    </Link>
                  ) : (
                    art
                  );
                })()}

                <div className="min-w-0 flex-1">
                  {/* Linked to the product as it is now, not to the snapshot.
                      A withdrawn product has no slug and stays plain text —
                      a link that 404s is worse than no link. */}
                  {item.productSlug ? (
                    <Link
                      href={`/product/${item.productSlug}`}
                      className="font-display text-[15.5px] font-bold uppercase tracking-tight text-ink-bright transition-colors hover:text-red"
                    >
                      {item.productTitle}
                    </Link>
                  ) : (
                    <p className="font-display text-[15.5px] font-bold uppercase tracking-tight text-ink-bright">
                      {item.productTitle}
                    </p>
                  )}
                  {Object.keys(item.options).length > 0 && (
                    <p className="mt-1.5 font-sans text-[13px] text-ink-dim">
                      {Object.entries(item.options)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(' · ')}
                    </p>
                  )}
                  <p className="mt-2.5 font-sans text-[12.5px] text-ink-faint">
                    {item.quantity} × {price(item.unitPrice)}
                  </p>
                  <p className="mt-1 font-sans text-[11px] uppercase tracking-label text-ink-faint">
                    {item.sku}
                  </p>
                </div>

                <p className="font-display text-[16px] font-bold tabular-nums text-ink-bright">
                  {price(item.lineTotal)}
                </p>
              </li>
            ))}
          </ul>

          {/* The full log, under the tracker rather than instead of it. The
              tracker answers "where is it"; this answers "what happened and
              when", which is the question you ask when something is wrong.

              Oldest at the top, newest at the bottom — `getOrderDetail`
              orders by `created_at` ascending, and a log you read downwards
              is a log you read forwards in time. The marker therefore belongs
              on the LAST row, not the first. */}
          <h2 className="mt-12 font-display text-[19px] font-bold uppercase tracking-tight text-ink-bright">
            Activity
          </h2>
          <ol className="mt-5 border-l border-line-bright pl-5">
            {order.history.map((h, i) => {
              /*
               * The amber dot marks where the order is NOW.
               *
               * It used to sit on `i === 0`, which assumed this list arrived
               * newest-first. It does not. On a paid order that read
               * "Awaiting payment" in amber with "Confirmed — payment
               * captured" greyed out underneath, directly contradicting the
               * tracker above it and the "paid" line in the summary beside
               * it. A customer who had just been charged was being told,
               * twice over, that their money had not arrived.
               */
              const isCurrent = i === order.history.length - 1;
              return (
              <li key={i} className="relative pb-6 last:pb-0">
                <span
                  aria-hidden
                  className={`absolute -left-[25px] top-[5px] h-2.5 w-2.5 rounded-full ring-4 ring-base ${
                    isCurrent ? 'bg-amber' : 'bg-line-bright'
                  }`}
                />
                <p className="font-display text-[14px] font-bold uppercase tracking-[0.04em] text-ink-bright">
                  {STATUS_LABEL[h.toStatus] ?? h.toStatus.replace(/_/g, ' ')}
                </p>
                {h.note && (
                  <p className="mt-1 font-sans text-[13px] leading-relaxed text-ink-dim">{h.note}</p>
                )}
                <p className="mt-1 font-sans text-[11.5px] text-ink-faint">
                  {new Date(h.at).toLocaleString('en-IN', {
                    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                  })}
                </p>
              </li>
              );
            })}
          </ol>
        </div>

        <aside className="w-full shrink-0 lg:w-[340px]">
          <div className="panel p-6">
            <h2 className="font-display text-[15px] font-bold uppercase tracking-label text-ink-dim">
              Delivery address
            </h2>
            <address className="mt-3.5 space-y-0.5 font-sans text-[13.5px] not-italic leading-relaxed text-ink-dim">
              <p className="font-display text-[15px] font-bold uppercase tracking-tight text-ink-bright">
                {address.fullName}
              </p>
              <p>{address.line1}</p>
              {address.line2 && <p>{address.line2}</p>}
              {address.landmark && <p>{address.landmark}</p>}
              <p>
                {address.city}, {address.state} {address.postalCode}
              </p>
              <p>{address.phone}</p>
            </address>
          </div>

          <div className="panel mt-4 p-6">
            <h2 className="font-display text-[15px] font-bold uppercase tracking-label text-ink-dim">
              Summary
            </h2>
            <dl className="mt-4 space-y-3 font-sans text-[13.5px]">
              <div className="flex justify-between">
                <dt className="text-ink-dim">Subtotal</dt>
                <dd className="tabular-nums text-ink">{price(order.totals.subtotal)}</dd>
              </div>

              {/* The saving. This row did not exist, so an order that earned
                  a bundle discount showed a subtotal and a smaller total
                  with nothing between them to explain the gap — which reads
                  as an arithmetic error rather than as a discount. */}
              {Number(order.totals.discount) > 0 && (
                <div className="flex justify-between">
                  <dt className="text-amber">You saved</dt>
                  <dd className="tabular-nums text-amber">
                    −{price(order.totals.discount)}
                  </dd>
                </div>
              )}

              {Number(order.totals.shipping) > 0 && (
                <div className="flex justify-between">
                  <dt className="text-ink-dim">Delivery</dt>
                  <dd className="tabular-nums text-ink">{price(order.totals.shipping)}</dd>
                </div>
              )}
              {Number(order.totals.tax) > 0 && (
                <div className="flex justify-between">
                  <dt className="text-ink-dim">Tax</dt>
                  <dd className="tabular-nums text-ink">{price(order.totals.tax)}</dd>
                </div>
              )}
              <div className="flex items-baseline justify-between border-t border-line pt-4">
                <dt className="font-display text-[16px] font-bold uppercase tracking-tight text-ink-bright">
                  Total
                </dt>
                <dd className="font-display text-[22px] font-bold tabular-nums text-ink-bright">
                  {price(order.totals.grandTotal)}
                </dd>
              </div>
            </dl>

            <p className="mt-5 flex items-center gap-2 border-t border-line-soft pt-4 font-sans text-[12.5px] text-ink-dim">
              <ShieldCheck size={14} className="shrink-0 text-ink-faint" aria-hidden />
              Payment{' '}
              <span
                className={
                  order.paymentStatus === 'paid' ? 'text-ink-bright' : 'text-amber'
                }
              >
                {order.paymentStatus}
              </span>
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
