'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { InventoryItem } from './InventoryView';

/**
 * The one form for stock-changing operations.
 *
 * Three things it does deliberately:
 *
 *  - Generates ONE Idempotency-Key when it opens and reuses it for every
 *    submit attempt. A key minted per click would make a double-click two
 *    distinct receipts, which is precisely the double-count idempotency is
 *    meant to prevent.
 *  - Disables submit while a request is in flight, and treats that as a
 *    courtesy rather than a control — the server enforces correctness.
 *  - Shows the server's own refusal text. "Only 2 unit(s) are unreserved"
 *    tells an operator what to do; a generic failure does not.
 */

export type StockAction = 'receive' | 'adjust' | 'damage';

type VariantHit = {
  variantId: string;
  sku: string;
  productTitle: string;
  options: Record<string, string>;
  onHand: number;
  tracked: boolean;
};

const COPY: Record<StockAction, { title: string; verb: string; endpoint: string; blurb: string }> = {
  receive: {
    title: 'Receive stock',
    verb: 'Record receipt',
    endpoint: 'receipts',
    blurb: 'Adds units Atlas & Oak now physically holds.',
  },
  adjust: {
    title: 'Adjust stock',
    verb: 'Apply adjustment',
    endpoint: 'adjustments',
    blurb:
      'Corrects a balance after a count or a mistake. The original movement is kept; this is recorded as its own entry.',
  },
  damage: {
    title: 'Write off damaged stock',
    verb: 'Write off',
    endpoint: 'damages',
    blurb:
      'Removes unsellable units. Stock already reserved for a customer cannot be written off — cancel those orders first.',
  },
};

const ADJUSTMENT_REASONS = [
  { value: 'stock_count', label: 'Physical stock count' },
  { value: 'data_entry_error', label: 'Previous entry was wrong' },
  { value: 'found_stock', label: 'Additional units found' },
  { value: 'other', label: 'Other' },
];

export default function StockActionForm({
  kind,
  item,
  onClose,
  onDone,
}: {
  kind: StockAction;
  item: InventoryItem | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const copy = COPY[kind];

  const [variant, setVariant] = useState<{ id: string; label: string; sku: string } | null>(
    item ? { id: item.variantId, label: item.productTitle, sku: item.sku } : null
  );
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<VariantHit[]>([]);
  const [quantity, setQuantity] = useState('');
  const [direction, setDirection] = useState<'increase' | 'decrease'>('decrease');
  const [reason, setReason] = useState('stock_count');
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  // One key for the lifetime of this dialog — see the note above.
  const idempotencyKey = useRef(
    `inv-${kind}-${globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36)}`
  );

  useEffect(() => {
    if (variant || term.trim().length < 2) {
      setHits([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/v1/admin/inventory/variants?q=${encodeURIComponent(term.trim())}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const payload = await res.json();
        setHits(payload.data.items ?? []);
      } catch {
        /* aborted or offline; the list simply stays empty */
      }
    }, 200);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [term, variant]);

  async function submit() {
    setErrors([]);

    if (!variant) {
      setErrors(['Choose a variant first.']);
      return;
    }

    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      setErrors(['Enter a whole number of units greater than zero.']);
      return;
    }

    const body: Record<string, unknown> = { variantId: variant.id };
    if (kind === 'receive') {
      body.quantity = qty;
      if (reference.trim()) body.reference = reference.trim();
      if (note.trim()) body.note = note.trim();
    } else if (kind === 'adjust') {
      body.delta = direction === 'increase' ? qty : -qty;
      body.reason = reason;
      body.note = note.trim();
    } else {
      body.quantity = qty;
      body.note = note.trim();
    }

    setBusy(true);
    try {
      const res = await fetch(`/api/v1/admin/inventory/${copy.endpoint}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': idempotencyKey.current,
        },
        body: JSON.stringify(body),
      });
      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        const details = payload?.error?.details;
        const issues: string[] = Array.isArray(details?.issues)
          ? details.issues.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`)
          : [payload?.error?.message ?? `Request failed (${res.status})`];
        setErrors(issues);
        return;
      }

      const data = payload?.data;
      onDone(
        `${variant.sku}: on hand ${data?.onHand ?? '?'}, available ${data?.available ?? '?'}`
      );
    } catch {
      setErrors(['Network error — nothing was changed.']);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto p-4 sm:p-8">
      <div className="absolute inset-0 bg-ink/40" onClick={onClose} />

      <div className="relative w-full max-w-[520px] rounded-2xl border border-line bg-paper p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-[20px] font-semibold">{copy.title}</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-muted">{copy.blurb}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="rounded-full p-2 text-ink-muted hover:bg-ink/5 hover:text-ink"
          >
            <X size={17} />
          </button>
        </div>

        {errors.length > 0 && (
          <div className="mt-4 rounded-xl border border-sale/30 bg-sale/5 p-3.5">
            <ul className="space-y-1 text-[13px] text-sale">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-5 space-y-4">
          {/* variant */}
          <div>
            <p className="label">Variant</p>
            {variant ? (
              <div className="mt-1.5 flex items-center justify-between rounded-xl border border-line bg-surface px-3.5 py-2.5">
                <span className="text-[13.5px]">
                  {variant.label}{' '}
                  <span className="font-mono text-[12px] text-ink-muted">{variant.sku}</span>
                </span>
                {!item && (
                  <button
                    onClick={() => setVariant(null)}
                    className="text-[12px] text-ink-muted underline hover:text-ink"
                  >
                    Change
                  </button>
                )}
              </div>
            ) : (
              <>
                <input
                  autoFocus
                  value={term}
                  onChange={(e) => setTerm(e.target.value)}
                  placeholder="Search by product or SKU"
                  className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
                />
                {hits.length > 0 && (
                  <ul className="mt-2 max-h-[200px] overflow-y-auto rounded-xl border border-line">
                    {hits.map((h) => (
                      <li key={h.variantId}>
                        <button
                          onClick={() =>
                            setVariant({ id: h.variantId, label: h.productTitle, sku: h.sku })
                          }
                          className="flex w-full items-center justify-between px-3.5 py-2 text-left text-[13px] hover:bg-ink/5"
                        >
                          <span>
                            {h.productTitle}
                            <span className="ml-2 text-ink-muted">
                              {Object.entries(h.options)
                                .filter(([k]) => k !== 'colorHex')
                                .map(([, v]) => v)
                                .join(' · ')}
                            </span>
                          </span>
                          <span className="font-mono text-[11.5px] text-ink-muted">{h.sku}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>

          {item && (
            <p className="text-[12px] text-ink-muted">
              Currently {item.onHand} on hand, {item.reserved} reserved, {item.available} available.
            </p>
          )}

          {/* direction (adjustment only) */}
          {kind === 'adjust' && (
            <div>
              <p className="label">Direction</p>
              <div className="mt-1.5 flex gap-2">
                {(['decrease', 'increase'] as const).map((d) => (
                  <button
                    key={d}
                    onClick={() => setDirection(d)}
                    className={`rounded-xl border px-4 py-2.5 text-[13px] capitalize transition-colors ${
                      direction === d ? 'border-ink bg-ink text-paper' : 'border-line hover:border-ink'
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="label">Units</p>
            <input
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="0"
              className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] tabular-nums outline-none focus:border-forest"
            />
          </div>

          {kind === 'adjust' && (
            <div>
              <p className="label">Reason</p>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
              >
                {ADJUSTMENT_REASONS.map((r) => (
                  <option key={r.value} value={r.value}>{r.label}</option>
                ))}
              </select>
            </div>
          )}

          {kind === 'receive' && (
            <div>
              <p className="label">Reference</p>
              <input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="Delivery note or invoice number (optional)"
                className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
              />
            </div>
          )}

          <div>
            <p className="label">
              {kind === 'receive' ? 'Note' : 'Explanation'}
              {kind !== 'receive' && <span className="text-sale"> *</span>}
            </p>
            <textarea
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                kind === 'receive'
                  ? 'Optional'
                  : 'Required — what happened, and how was it established?'
              }
              className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
            />
          </div>
        </div>

        <div className="mt-6 flex items-center gap-3 border-t border-line pt-5">
          <button
            onClick={submit}
            disabled={busy || !variant || !quantity}
            className="btn-primary"
          >
            {busy ? 'Saving…' : copy.verb}
          </button>
          <button onClick={onClose} className="btn-secondary">Cancel</button>
          {kind === 'damage' && (
            <p className="text-[12px] text-ink-muted">This cannot be undone without a new movement.</p>
          )}
        </div>
      </div>
    </div>
  );
}
