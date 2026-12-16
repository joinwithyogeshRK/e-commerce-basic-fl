'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertTriangle, ChevronLeft } from 'lucide-react';
import { money } from '@/lib/format';
import PayNowButton from '@/components/payments/PayNowButton';
import { statusTone } from './OrderHistoryView';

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
    <div className="shell py-10">
      <Link
        href="/account/orders"
        className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink"
      >
        <ChevronLeft size={15} /> Your orders
      </Link>

      <header className="mt-4 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="eyebrow">Order</p>
          <h1 className="mt-2 font-mono text-[clamp(1.4rem,3vw,1.9rem)] font-semibold tracking-tight">
            {order.orderNumber}
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            Placed{' '}
            {order.placedAt
              ? new Date(order.placedAt).toLocaleString('en-IN', {
                  day: 'numeric', month: 'long', year: 'numeric',
                  hour: '2-digit', minute: '2-digit',
                })
              : '—'}
          </p>
        </div>
        <span className={`rounded-full px-3 py-1.5 text-[12px] font-medium ${statusTone(order.status)}`}>
          {order.status}
        </span>
      </header>

      {awaitingPayment && (
        <div className="mt-6 flex items-start gap-2.5 rounded-xl border border-clay/40 bg-clay/5 px-4 py-3.5">
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-clay" />
          <div className="text-[13px]">
            <p className="font-medium text-ink">Payment has not been completed.</p>
            <p className="mt-1 text-ink-muted">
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
        <div className="mt-5 max-w-md">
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

      <div className="mt-8 flex flex-col gap-10 lg:flex-row">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-medium">Items</h2>
          <ul className="mt-4 divide-y divide-line border-y border-line">
            {order.items.map((item) => (
              <li key={item.sku} className="flex gap-4 py-5">
                <div className="relative h-[92px] w-[74px] shrink-0 overflow-hidden rounded-xl border border-line bg-surface">
                  {item.imageUrl && (
                    <Image
                      src={item.imageUrl}
                      alt={item.productTitle}
                      fill
                      sizes="74px"
                      className="object-contain p-1.5"
                    />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium">{item.productTitle}</p>
                  {Object.keys(item.options).length > 0 && (
                    <p className="mt-1 text-[12.5px] text-ink-muted">
                      {Object.entries(item.options)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(' · ')}
                    </p>
                  )}
                  <p className="mt-1 font-mono text-[11.5px] text-ink-muted">{item.sku}</p>
                  <p className="mt-2 text-[12.5px] text-ink-muted">
                    {item.quantity} × {price(item.unitPrice)}
                  </p>
                </div>

                <p className="text-[14px] font-medium tabular-nums">{price(item.lineTotal)}</p>
              </li>
            ))}
          </ul>

          <h2 className="mt-10 text-[15px] font-medium">History</h2>
          <ol className="mt-4 space-y-3">
            {order.history.map((h, i) => (
              <li key={i} className="flex gap-3 text-[13px]">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted" />
                <div>
                  <p className="capitalize">{h.toStatus.replace(/_/g, ' ')}</p>
                  {h.note && <p className="text-[12.5px] text-ink-muted">{h.note}</p>}
                  <p className="text-[11.5px] text-ink-muted">
                    {new Date(h.at).toLocaleString('en-IN', {
                      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                    })}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <aside className="w-full shrink-0 lg:w-[320px]">
          <div className="rounded-2xl border border-line bg-surface p-6">
            <h2 className="text-[15px] font-medium">Delivery address</h2>
            <address className="mt-3 space-y-0.5 text-[13px] not-italic leading-relaxed text-ink-muted">
              <p className="text-ink">{address.fullName}</p>
              <p>{address.line1}</p>
              {address.line2 && <p>{address.line2}</p>}
              {address.landmark && <p>{address.landmark}</p>}
              <p>
                {address.city}, {address.state} {address.postalCode}
              </p>
              <p>{address.phone}</p>
            </address>
          </div>

          <div className="mt-4 rounded-2xl border border-line bg-surface p-6">
            <h2 className="text-[15px] font-medium">Summary</h2>
            <dl className="mt-4 space-y-2.5 text-[13.5px]">
              <div className="flex justify-between">
                <dt className="text-ink-muted">Subtotal</dt>
                <dd className="tabular-nums">{price(order.totals.subtotal)}</dd>
              </div>
              {Number(order.totals.shipping) > 0 && (
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Delivery</dt>
                  <dd className="tabular-nums">{price(order.totals.shipping)}</dd>
                </div>
              )}
              {Number(order.totals.tax) > 0 && (
                <div className="flex justify-between">
                  <dt className="text-ink-muted">Tax</dt>
                  <dd className="tabular-nums">{price(order.totals.tax)}</dd>
                </div>
              )}
              <div className="flex justify-between border-t border-line pt-3 text-[15px] font-medium">
                <dt>Total</dt>
                <dd className="tabular-nums">{price(order.totals.grandTotal)}</dd>
              </div>
            </dl>
            <p className="mt-4 text-[12px] text-ink-muted">
              Payment status: <span className="text-ink">{order.paymentStatus}</span>
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
