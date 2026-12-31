'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { AlertTriangle, Lock } from 'lucide-react';
import { money } from '@/lib/format';
import { ORDER_STAGE, PAYMENT_WORDS, words } from '@/lib/admin-words';
import { useMisc } from '@/lib/toast';

/**
 * Order administration detail.
 *
 * The transition control offers fulfilment moves ONLY. There is no way to set
 * a payment status here and no "mark as paid" action, because an order
 * becomes paid through a verified payment event and nothing else. The server
 * enforces the same restriction; this just does not pretend otherwise.
 */

type Props = {
  order: {
    orderNumber: string;
    status: string;
    paymentStatus: string;
    currency: string;
    totals: {
      subtotal: string; discount: string; shipping: string; tax: string; grandTotal: string;
    };
    shippingAddress: Record<string, unknown>;
    placedAt: string | null;
    reservationExpiresAt: string | null;
    items: {
      productTitle: string;
      sku: string;
      options: Record<string, string>;
      quantity: number;
      unitPrice: string;
      lineTotal: string;
    }[];
    history: { toStatus: string; note: string | null; at: string }[];
  };
  reservation: {
    reservationGroupId: string;
    expiresAt: string | null;
    lines: { status: string; quantity: number; expiresAt: string }[];
  } | null;
  canWrite: boolean;
};

/** Mirrors `ADMIN_ORDER_TRANSITIONS` on the server. */
const NEXT_STATUSES: Record<string, string[]> = {
  pending: ['cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  partially_shipped: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
  returned: [],
};

export default function AdminOrderDetailView({ order, reservation, canWrite }: Props) {
  const router = useRouter();
  const { toast } = useMisc();
  const [, startTransition] = useTransition();
  const [toStatus, setToStatus] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const price = (v: string) => money(Number(v), order.currency);
  const address = order.shippingAddress as Record<string, string | null>;
  const options = NEXT_STATUSES[order.status] ?? [];

  async function submit() {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/admin/orders/${order.orderNumber}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ toStatus, note }),
      });
      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        setError(payload?.error?.message ?? 'That change was refused.');
        return;
      }
      toast(`Order ${order.orderNumber} is now ${toStatus}`);
      setToStatus('');
      setNote('');
      startTransition(() => router.refresh());
    } catch {
      setError('Network error — nothing was changed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="mt-4 flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <h1 className="font-mono text-[clamp(1.4rem,3vw,1.9rem)] font-semibold">
            {order.orderNumber}
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {order.placedAt
              ? new Date(order.placedAt).toLocaleString('en-IN')
              : 'Not yet placed'}
            {' · '}
            <span>{words(ORDER_STAGE, order.status)}</span>
            {' · '}
            {words(PAYMENT_WORDS, order.paymentStatus)}
          </p>
        </div>
      </header>

      <div className="mt-8 flex flex-col gap-8 lg:flex-row">
        <div className="min-w-0 flex-1 space-y-8">
          <section>
            <h2 className="text-[15px] font-medium">Items</h2>
            <div className="mt-3 overflow-hidden rounded-2xl border border-line">
              <table className="w-full text-[13px]">
                <tbody>
                  {order.items.map((i) => (
                    <tr key={i.sku} className="border-b border-line last:border-b-0">
                      <td className="px-4 py-3">
                        <p className="font-medium">{i.productTitle}</p>
                        <p className="text-[12px] text-ink-muted">
                          {Object.entries(i.options).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                        </p>
                        <p className="font-mono text-[11.5px] text-ink-muted">{i.sku}</p>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">
                        {i.quantity} × {price(i.unitPrice)}
                      </td>
                      <td className="px-4 py-3 text-right font-medium tabular-nums">
                        {price(i.lineTotal)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {reservation && (
            <section>
              <h2 className="text-[15px] font-medium">Stock reservation</h2>
              <div className="mt-3 rounded-2xl border border-line bg-surface p-4 text-[13px]">
                <p className="font-mono text-[11.5px] text-ink-muted">
                  {reservation.reservationGroupId}
                </p>
                <ul className="mt-2 space-y-1">
                  {reservation.lines.map((l, i) => (
                    <li key={i} className="flex justify-between text-ink-muted">
                      <span className="capitalize">{l.status}</span>
                      <span className="tabular-nums">{l.quantity} units</span>
                    </li>
                  ))}
                </ul>
                {reservation.expiresAt && (
                  <p className="mt-2 text-[12px] text-clay">
                    Held until {new Date(reservation.expiresAt).toLocaleString('en-IN')}
                  </p>
                )}
              </div>
            </section>
          )}

          <section>
            <h2 className="text-[15px] font-medium">History</h2>
            <ol className="mt-3 space-y-2.5">
              {order.history.map((h, i) => (
                <li key={i} className="text-[13px]">
                  <span className="capitalize">{h.toStatus.replace(/_/g, ' ')}</span>
                  {h.note && <span className="text-ink-muted"> — {h.note}</span>}
                  <span className="ml-2 text-[11.5px] text-ink-muted">
                    {new Date(h.at).toLocaleString('en-IN')}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="w-full shrink-0 space-y-4 lg:w-[320px]">
          <div className="rounded-2xl border border-line bg-surface p-5">
            <h2 className="text-[15px] font-medium">Delivery</h2>
            <address className="mt-3 space-y-0.5 text-[13px] not-italic text-ink-muted">
              <p className="text-ink">{address.fullName}</p>
              <p>{address.line1}</p>
              {address.line2 && <p>{address.line2}</p>}
              {address.landmark && <p>{address.landmark}</p>}
              <p>{address.city}, {address.state} {address.postalCode}</p>
              <p>{address.phone}</p>
            </address>
          </div>

          <div className="rounded-2xl border border-line bg-surface p-5">
            <h2 className="text-[15px] font-medium">Totals</h2>
            <dl className="mt-3 space-y-2 text-[13px]">
              <div className="flex justify-between">
                <dt className="text-ink-muted">Subtotal</dt>
                <dd className="tabular-nums">{price(order.totals.subtotal)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-muted">Delivery</dt>
                <dd className="tabular-nums">{price(order.totals.shipping)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ink-muted">Tax</dt>
                <dd className="tabular-nums">{price(order.totals.tax)}</dd>
              </div>
              <div className="flex justify-between border-t border-line pt-2 font-medium">
                <dt>Total</dt>
                <dd className="tabular-nums">{price(order.totals.grandTotal)}</dd>
              </div>
            </dl>
          </div>

          {canWrite && (
            <div className="rounded-2xl border border-line bg-surface p-5">
              <h2 className="text-[15px] font-medium">Move this order on</h2>

              {options.length === 0 ? (
                <p className="mt-2 text-[12.5px] text-ink-muted">
                  Nothing more can be changed here — this order is
                  {' '}
                  {words(ORDER_STAGE, order.status).toLowerCase()}.
                </p>
              ) : (
                <>
                  <select
                    aria-label="Move this order to"
                    value={toStatus}
                    onChange={(e) => setToStatus(e.target.value)}
                    className="mt-3 w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
                  >
                    <option value="">Choose…</option>
                    {options.map((s) => (
                      <option key={s} value={s}>{words(ORDER_STAGE, s)}</option>
                    ))}
                  </select>

                  <textarea
                    rows={3}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Why is this changing? (required)"
                    className="mt-2 w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
                  />

                  {error && <p className="mt-2 text-[12.5px] text-sale">{error}</p>}

                  <button
                    onClick={submit}
                    disabled={busy || !toStatus || note.trim().length < 3}
                    className="btn-primary btn-sm mt-3 w-full"
                  >
                    {busy ? 'Saving…' : 'Apply'}
                  </button>
                </>
              )}

              <p className="mt-4 flex items-start gap-1.5 border-t border-line pt-3 text-[11.5px] leading-relaxed text-ink-muted">
                <Lock size={12} className="mt-0.5 shrink-0" />
                Payment status cannot be changed here. An order becomes paid only through a
                verified payment event.
              </p>
            </div>
          )}

          {order.status === 'pending' && order.reservationExpiresAt && (
            <p className="flex items-start gap-1.5 text-[12px] text-clay">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              Unpaid. Stock is released automatically after{' '}
              {new Date(order.reservationExpiresAt).toLocaleString('en-IN')}.
            </p>
          )}
        </aside>
      </div>
    </>
  );
}
