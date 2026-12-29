'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, ClipboardCopy, Package, Truck } from 'lucide-react';
import { api } from '@/lib/api';

/**
 * Manual Shiprocket fulfilment, from the admin's side.
 *
 * The workflow this supports, in order:
 *   1. a paid order arrives here
 *   2. the admin copies everything Shiprocket's form asks for
 *   3. they create the shipment in Shiprocket's own dashboard
 *   4. they bring the airway bill and courier back and save them
 *   5. they move the status along as the parcel moves
 *
 * ── Why the copy block is one textarea and not twelve buttons ──────────────
 * Because Shiprocket's form is filled top to bottom, and a block that can be
 * read down beside it beats twelve separate clipboard round trips. Individual
 * fields still have their own copy control for the two that get pasted on
 * their own — the PIN code and the phone number.
 *
 * ── Why weight and dimensions are asked for, never defaulted ───────────────
 * Shiprocket bills on the greater of actual and volumetric weight. A guessed
 * figure is not a harmless placeholder, it is a wrong invoice — and the
 * previous implementation shipped one: a flat "per item kg" constant applied
 * to every parcel regardless of what was in it.
 */

type Shipment = {
  providerOrderId: string | null;
  awbCode: string | null;
  courierName: string | null;
  trackingUrl: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  weightGrams: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  notes: string | null;
} | null;

export type FulfillmentData = {
  status: string | null;
  shipment: Shipment;
  nextStatuses: readonly string[];
  events: { fromStatus: string | null; toStatus: string; note: string | null; at: string }[];
};

export type ShipmentFacts = {
  orderNumber: string;
  customerName: string;
  phone: string;
  email: string;
  line1: string;
  line2: string;
  landmark: string;
  city: string;
  state: string;
  postalCode: string;
  orderValue: string;
  items: { title: string; sku: string; quantity: number }[];
};

const LABEL: Record<string, string> = {
  paid: 'Paid',
  processing: 'Processing',
  ready_to_ship: 'Ready to ship',
  shipped: 'Shipped',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  rto: 'RTO',
  returned: 'Returned',
};

function Copy({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      title={`Copy ${label}`}
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setDone(true);
        window.setTimeout(() => setDone(false), 1400);
      }}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-card border border-line text-ink-muted transition-colors hover:border-ink hover:text-ink"
    >
      {done ? <Check size={12} /> : <ClipboardCopy size={12} />}
    </button>
  );
}

export default function FulfillmentPanel({
  orderNumber,
  paymentStatus,
  orderStatus,
  initial,
  facts,
  canWrite,
}: {
  orderNumber: string;
  paymentStatus: string;
  orderStatus: string;
  initial: FulfillmentData;
  facts: ShipmentFacts;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);

  const s = data.shipment;
  const [form, setForm] = useState({
    providerOrderId: s?.providerOrderId ?? '',
    awbCode: s?.awbCode ?? '',
    courierName: s?.courierName ?? '',
    trackingUrl: s?.trackingUrl ?? '',
    shippedAt: s?.shippedAt ? s.shippedAt.slice(0, 10) : '',
    weightGrams: s?.weightGrams?.toString() ?? '',
    lengthCm: s?.lengthCm?.toString() ?? '',
    widthCm: s?.widthCm?.toString() ?? '',
    heightCm: s?.heightCm?.toString() ?? '',
    notes: s?.notes ?? '',
  });
  const [toStatus, setToStatus] = useState('');
  const [note, setNote] = useState('');

  /* An unpaid order is not in this workflow at all. */
  if (paymentStatus !== 'paid') {
    return (
      <section className="mt-8 rounded-panel border border-line bg-surface p-6">
        <h2 className="flex items-center gap-2 text-[15px] font-medium">
          <Package size={16} className="text-ink-muted" /> Fulfilment
        </h2>
        <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-ink-muted">
          This order has not been paid, so it is not in the shipping workflow. It will
          appear here the moment the payment webhook confirms it.
        </p>
      </section>
    );
  }

  const shipmentBlock = [
    `Order: ${facts.orderNumber}`,
    `Name: ${facts.customerName}`,
    `Phone: ${facts.phone}`,
    `Email: ${facts.email}`,
    `Address: ${[facts.line1, facts.line2, facts.landmark].filter(Boolean).join(', ')}`,
    `City: ${facts.city}`,
    `State: ${facts.state}`,
    `Pincode: ${facts.postalCode}`,
    `Order value: ${facts.orderValue}`,
    '',
    'Items:',
    ...facts.items.map((i) => `  ${i.title} | SKU ${i.sku} | qty ${i.quantity}`),
    '',
    `Weight: ${form.weightGrams ? `${form.weightGrams} g` : 'NOT MEASURED'}`,
    `Dimensions: ${
      form.lengthCm && form.widthCm && form.heightCm
        ? `${form.lengthCm} x ${form.widthCm} x ${form.heightCm} cm`
        : 'NOT MEASURED'
    }`,
  ].join('\n');

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const saveDetails = () =>
    run(async () => {
      const num = (v: string) => (v.trim() === '' ? null : Number(v));
      const r = await api.put<FulfillmentData>(
        `/admin/orders/${orderNumber}/fulfillment`,
        {
          providerOrderId: form.providerOrderId.trim() || null,
          awbCode: form.awbCode.trim() || null,
          courierName: form.courierName.trim() || null,
          trackingUrl: form.trackingUrl.trim() || null,
          shippedAt: form.shippedAt ? new Date(`${form.shippedAt}T12:00:00Z`).toISOString() : null,
          weightGrams: num(form.weightGrams),
          lengthCm: num(form.lengthCm),
          widthCm: num(form.widthCm),
          heightCm: num(form.heightCm),
          notes: form.notes.trim() || null,
        }
      );
      setData(r);
    });

  const changeStatus = () =>
    run(async () => {
      await api.post(`/admin/orders/${orderNumber}/fulfillment`, { toStatus, note: note.trim() });
      const next = await api.get<FulfillmentData>(`/admin/orders/${orderNumber}/fulfillment`);
      setData(next);
      setToStatus('');
      setNote('');
    });

  const measured = Boolean(form.weightGrams && form.lengthCm && form.widthCm && form.heightCm);

  return (
    <section className="mt-8 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 text-[15px] font-medium">
          <Package size={16} className="text-ink-muted" /> Fulfilment
        </h2>
        <span className="rounded-full bg-ink/[0.06] px-3 py-1 text-[12px] font-medium">
          {data.status ? (LABEL[data.status] ?? data.status) : 'Not started'}
        </span>
        {orderStatus === 'cancelled' && (
          <span className="rounded-full bg-clay/15 px-3 py-1 text-[12px] text-clay">
            Order cancelled — cannot be shipped
          </span>
        )}
      </div>

      {error && (
        <p role="alert" className="rounded-card border border-clay/40 bg-clay/5 px-4 py-3 text-[13px] text-clay">
          {error}
        </p>
      )}

      {/* ── 1. what to paste into Shiprocket ───────────────────────── */}
      <div className="rounded-panel border border-line bg-surface p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-medium">Details for Shiprocket</h3>
            <p className="mt-1 max-w-xl text-[12.5px] leading-relaxed text-ink-muted">
              Everything their booking form asks for. Create the shipment in the Shiprocket
              dashboard, then bring the AWB back below.
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(shipmentBlock);
              setCopiedAll(true);
              window.setTimeout(() => setCopiedAll(false), 1600);
            }}
            className="btn-secondary btn-sm inline-flex items-center gap-1.5"
          >
            {copiedAll ? <Check size={14} /> : <ClipboardCopy size={14} />}
            {copiedAll ? 'Copied' : 'Copy all details'}
          </button>
        </div>

        {!measured && (
          <p className="mt-4 rounded-card border border-clay/40 bg-clay/5 px-3.5 py-2.5 text-[12.5px] text-clay">
            Weight and dimensions are not recorded. Shiprocket needs both, and this
            application will not guess them — measure the parcel and enter them below.
          </p>
        )}

        <dl className="mt-4 grid gap-x-8 gap-y-2.5 sm:grid-cols-2">
          {[
            ['Name', facts.customerName],
            ['Phone', facts.phone],
            ['Email', facts.email],
            ['Pincode', facts.postalCode],
            ['City', `${facts.city}, ${facts.state}`],
            ['Order value', facts.orderValue],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center gap-2">
              <dt className="w-24 shrink-0 text-[12px] text-ink-muted">{k}</dt>
              <dd className="min-w-0 flex-1 truncate text-[13px]">{v || '—'}</dd>
              {v && <Copy value={v} label={k} />}
            </div>
          ))}
        </dl>

        <p className="mt-4 text-[12px] text-ink-muted">Address</p>
        <p className="mt-1 flex items-start gap-2 text-[13px]">
          <span className="flex-1">
            {[facts.line1, facts.line2, facts.landmark].filter(Boolean).join(', ')}
          </span>
          <Copy
            value={[facts.line1, facts.line2, facts.landmark].filter(Boolean).join(', ')}
            label="address"
          />
        </p>

        <table className="mt-4 w-full">
          <thead>
            <tr className="border-b border-line text-left">
              <th className="py-2 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Product</th>
              <th className="py-2 text-[11px] font-medium uppercase tracking-wide text-ink-muted">SKU</th>
              <th className="py-2 text-right text-[11px] font-medium uppercase tracking-wide text-ink-muted">Qty</th>
            </tr>
          </thead>
          <tbody>
            {facts.items.map((i) => (
              <tr key={i.sku} className="border-b border-line last:border-0">
                <td className="py-2 text-[13px]">{i.title}</td>
                <td className="py-2 font-mono text-[12px] text-ink-muted">{i.sku}</td>
                <td className="py-2 text-right text-[13px] tabular-nums">{i.quantity}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ── 2. what Shiprocket gave back ───────────────────────────── */}
      <div className="rounded-panel border border-line bg-surface p-6">
        <h3 className="flex items-center gap-2 text-[14px] font-medium">
          <Truck size={15} className="text-ink-muted" /> Shipment record
        </h3>

        {s?.awbCode && (
          <p className="mt-3 flex flex-wrap items-center gap-2 text-[13px]">
            <span className="rounded-card bg-ink/[0.06] px-2.5 py-1 font-mono">{s.awbCode}</span>
            <span className="text-ink-muted">via</span>
            <span className="font-medium">{s.courierName}</span>
            {s.trackingUrl && (
              <a
                href={s.trackingUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="text-[12.5px] underline underline-offset-4 hover:text-ink"
              >
                Track
              </a>
            )}
            <Copy value={s.awbCode} label="AWB" />
          </p>
        )}

        <fieldset disabled={!canWrite || busy} className="mt-4 grid gap-4 sm:grid-cols-3">
          <Input label="AWB number" value={form.awbCode} onChange={(v) => setForm({ ...form, awbCode: v })} />
          <Input label="Courier" value={form.courierName} onChange={(v) => setForm({ ...form, courierName: v })} />
          <Input label="Shiprocket order ID" value={form.providerOrderId} onChange={(v) => setForm({ ...form, providerOrderId: v })} optional />
          <Input label="Tracking URL" value={form.trackingUrl} onChange={(v) => setForm({ ...form, trackingUrl: v })} optional />
          <Input label="Shipment date" type="date" value={form.shippedAt} onChange={(v) => setForm({ ...form, shippedAt: v })} optional />
          <Input label="Weight (g)" type="number" value={form.weightGrams} onChange={(v) => setForm({ ...form, weightGrams: v })} />
          <Input label="Length (cm)" type="number" value={form.lengthCm} onChange={(v) => setForm({ ...form, lengthCm: v })} />
          <Input label="Width (cm)" type="number" value={form.widthCm} onChange={(v) => setForm({ ...form, widthCm: v })} />
          <Input label="Height (cm)" type="number" value={form.heightCm} onChange={(v) => setForm({ ...form, heightCm: v })} />
        </fieldset>

        {canWrite && (
          <button type="button" onClick={saveDetails} disabled={busy} className="btn-primary btn-sm mt-5">
            {busy ? 'Saving…' : 'Save shipment details'}
          </button>
        )}
      </div>

      {/* ── 3. move it along ───────────────────────────────────────── */}
      {canWrite && data.nextStatuses.length > 0 && (
        <div className="rounded-panel border border-line bg-surface p-6">
          <h3 className="text-[14px] font-medium">Update fulfilment status</h3>
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <label className="block">
              <span className="label">New status</span>
              <select
                aria-label="New fulfilment status"
                value={toStatus}
                onChange={(e) => setToStatus(e.target.value)}
                className="field mt-1.5 w-52"
              >
                <option value="">Choose…</option>
                {data.nextStatuses.map((v) => (
                  <option key={v} value={v}>
                    {LABEL[v] ?? v}
                  </option>
                ))}
              </select>
            </label>
            <label className="block flex-1">
              <span className="label">Why</span>
              <input
                aria-label="Reason for the status change"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Handed to Delhivery at the Andheri hub"
                className="field mt-1.5 w-full"
              />
            </label>
            <button
              type="button"
              onClick={changeStatus}
              disabled={busy || !toStatus || note.trim().length < 3}
              className="btn-primary btn-sm"
            >
              {/* Not "Apply". The order-status panel above has one of those,
                  and two identical buttons on one page is a question nobody
                  should have to stop and answer. */}
              Update fulfilment
            </button>
          </div>
        </div>
      )}

      {/* ── 4. the history ─────────────────────────────────────────── */}
      {data.events.length > 0 && (
        <div className="rounded-panel border border-line bg-surface p-6">
          <h3 className="text-[14px] font-medium">Fulfilment history</h3>
          <ol className="mt-4 space-y-3">
            {data.events.map((e, i) => (
              <li key={i} className="flex gap-3 text-[13px]">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-ink-muted" />
                <div>
                  <p>
                    {e.fromStatus ? `${LABEL[e.fromStatus] ?? e.fromStatus} → ` : ''}
                    <span className="font-medium">{LABEL[e.toStatus] ?? e.toStatus}</span>
                  </p>
                  {e.note && <p className="text-[12.5px] text-ink-muted">{e.note}</p>}
                  <p className="text-[11.5px] text-ink-muted">
                    {new Date(e.at).toLocaleString('en-IN', {
                      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                    })}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function Input({
  label,
  value,
  onChange,
  type = 'text',
  optional,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  optional?: boolean;
}) {
  return (
    <label className="block">
      <span className="label">
        {label}
        {optional && <span className="ml-1 font-normal text-ink-muted">(optional)</span>}
      </span>
      <input
        type={type}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
        className="field mt-1.5 w-full"
      />
    </label>
  );
}
