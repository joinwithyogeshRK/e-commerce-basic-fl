'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import type { InventoryItem } from './InventoryView';

/**
 * Safety stock and reorder point.
 *
 * These are settings, not stock. The form says so explicitly, and shows the
 * effect on sellable availability before saving — raising safety stock takes
 * units off sale without a single unit moving, which is surprising unless the
 * screen makes it obvious.
 *
 * No Idempotency-Key: this sets absolute values, so submitting twice leaves
 * the same state. Unlike a receipt, there is nothing to double-count.
 */
export default function ThresholdForm({
  item,
  onClose,
  onDone,
}: {
  item: InventoryItem;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [safetyStock, setSafetyStock] = useState(String(item.safetyStock));
  const [reorderPoint, setReorderPoint] = useState(String(item.reorderPoint));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const safety = Number(safetyStock || 0);
  const reorder = Number(reorderPoint || 0);

  // Mirrors availableSql exactly: on_hand − reserved − safety_stock, floored.
  const projectedAvailable = Math.max(0, item.onHand - item.reserved - safety);
  const projectedLowStock = reorder > 0 && projectedAvailable <= reorder;

  async function submit() {
    setErrors([]);

    if (!Number.isInteger(safety) || safety < 0 || !Number.isInteger(reorder) || reorder < 0) {
      setErrors(['Both values must be whole numbers of zero or more.']);
      return;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/v1/admin/inventory/thresholds', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          variantId: item.variantId,
          safetyStock: safety,
          reorderPoint: reorder,
        }),
      });
      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        const detail = payload?.error?.details;
        setErrors(
          Array.isArray(detail?.issues)
            ? detail.issues.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`)
            : [payload?.error?.message ?? `Request failed (${res.status})`]
        );
        return;
      }

      const data = payload?.data;
      onDone(
        `${item.sku}: safety ${data?.safetyStock}, reorder at ${data?.reorderPoint}, available ${data?.available}`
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

      <div className="relative w-full max-w-[480px] rounded-2xl border border-line bg-paper p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-[20px] font-semibold">Stock thresholds</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-muted">
              Configuration only. Physical stock is not changed and no stock movement is recorded —
              the change is written to the audit log.
            </p>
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

        <div className="mt-5 rounded-xl border border-line bg-surface px-3.5 py-2.5">
          <p className="text-[13.5px]">{item.productTitle}</p>
          <p className="mt-0.5 font-mono text-[12px] text-ink-muted">{item.sku}</p>
          <p className="mt-1.5 text-[12px] text-ink-muted">
            {item.onHand} on hand · {item.reserved} reserved
          </p>
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="label">Safety stock</span>
            <input
              inputMode="numeric"
              value={safetyStock}
              onChange={(e) => setSafetyStock(e.target.value.replace(/[^0-9]/g, ''))}
              className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] tabular-nums outline-none focus:border-forest"
            />
            <span className="mt-1 block text-[12px] text-ink-muted">
              Units held back from sale.
            </span>
          </label>

          <label className="block">
            <span className="label">Reorder point</span>
            <input
              inputMode="numeric"
              value={reorderPoint}
              onChange={(e) => setReorderPoint(e.target.value.replace(/[^0-9]/g, ''))}
              className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] tabular-nums outline-none focus:border-forest"
            />
            <span className="mt-1 block text-[12px] text-ink-muted">
              Flags low stock at or below this. Zero disables the flag.
            </span>
          </label>
        </div>

        <div className="mt-5 rounded-xl border border-line px-3.5 py-3 text-[13px]">
          <p className="flex items-center justify-between">
            <span className="text-ink-muted">Available to sell after this change</span>
            <span className="font-medium tabular-nums">{projectedAvailable}</span>
          </p>
          {projectedLowStock && (
            <p className="mt-1.5 text-[12.5px] text-sale">
              This variant will be flagged as low stock.
            </p>
          )}
          {safety > item.onHand - item.reserved && (
            <p className="mt-1.5 text-[12.5px] text-ink-muted">
              Safety stock exceeds the unreserved units, so nothing is sellable until more arrives.
            </p>
          )}
        </div>

        <div className="mt-6 flex items-center gap-3 border-t border-line pt-5">
          <button onClick={submit} disabled={busy} className="btn-primary">
            {busy ? 'Saving…' : 'Save thresholds'}
          </button>
          <button onClick={onClose} className="btn-secondary">Cancel</button>
        </div>
      </div>
    </div>
  );
}
