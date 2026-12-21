'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Loader2, RotateCcw } from 'lucide-react';
import { api, ApiError } from '@/lib/api';

/**
 * Shipping and tax, editable without a deploy.
 *
 * ── Why a form, when this page used to refuse one ──────────────────────────
 * The original objection was sound: letting one person change a tax rate with
 * nothing but a database row to show for it is worse than making them ship a
 * commit. What makes this acceptable is the record, not the convenience —
 * every save writes an audit entry with the actor and the before and after
 * values, so "who set 12% and when" is answerable.
 *
 * The forcing case is GST. A seller under the threshold must charge nothing;
 * the morning they register, they must charge. Both are correct, days apart,
 * and neither should wait on an engineer.
 *
 * ── The rate is a percentage here and basis points everywhere else ─────────
 * Operators think in "5%", the schema stores 500. The conversion happens once,
 * on the way in, and rounds — `5.5` becomes 550, never 549.99999. Nothing
 * downstream ever sees a fraction.
 */

type Override = {
  shippingMode?: 'unconfigured' | 'free' | 'flat' | 'courier';
  shippingFlatMinor?: number;
  taxMode?: 'unconfigured' | 'none' | 'inclusive' | 'exclusive';
  taxBps?: number;
};

type Props = {
  initial: Override | null;
  /** True when the live policy is coming from the deployment, not this form. */
  fromEnvironment: boolean;
  currency: string;
};

const TAX_MODES = [
  { value: 'none', label: 'No tax', hint: 'Correct below the GST threshold — you cannot charge tax you are not registered for.' },
  { value: 'inclusive', label: 'Included in prices', hint: 'The Indian norm. The listed price is what they pay.' },
  { value: 'exclusive', label: 'Added at checkout', hint: 'Tax is shown as a separate line and added to the total.' },
] as const;

const SHIPPING_MODES = [
  { value: 'free', label: 'Free' },
  { value: 'flat', label: 'Flat rate' },
  { value: 'courier', label: 'Quoted by courier' },
] as const;

/** Basis points to a percentage string, without trailing noise. */
const bpsToPercent = (bps?: number) => (bps === undefined ? '' : String(bps / 100));

export default function CheckoutPolicyForm({ initial, fromEnvironment, currency }: Props) {
  const router = useRouter();
  const [taxMode, setTaxMode] = useState<string>(initial?.taxMode ?? '');
  const [taxPercent, setTaxPercent] = useState<string>(bpsToPercent(initial?.taxBps));
  const [shippingMode, setShippingMode] = useState<string>(initial?.shippingMode ?? '');
  const [flatMajor, setFlatMajor] = useState<string>(
    initial?.shippingFlatMinor === undefined ? '' : String(initial.shippingFlatMinor / 100)
  );
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const chargesTax = taxMode === 'inclusive' || taxMode === 'exclusive';

  async function save() {
    setError(null);
    setSaved(false);

    const body: Override = {};
    if (taxMode) body.taxMode = taxMode as Override['taxMode'];
    if (chargesTax) {
      const pct = Number(taxPercent);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        setError('Enter a tax rate between 0 and 100.');
        return;
      }
      // Percent in, basis points out. Rounded so 5.5 is 550 exactly.
      body.taxBps = Math.round(pct * 100);
    }
    if (shippingMode) body.shippingMode = shippingMode as Override['shippingMode'];
    if (shippingMode === 'flat') {
      const amt = Number(flatMajor);
      if (!Number.isFinite(amt) || amt < 0) {
        setError('Enter a delivery charge of zero or more.');
        return;
      }
      body.shippingFlatMinor = Math.round(amt * 100);
    }

    setBusy('save');
    try {
      await api.put('/admin/settings/checkout', body);
      setSaved(true);
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save that. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  async function revert() {
    setError(null);
    setSaved(false);
    setBusy('clear');
    try {
      await api.del('/admin/settings/checkout');
      setTaxMode('');
      setTaxPercent('');
      setShippingMode('');
      setFlatMajor('');
      router.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not revert that. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="border border-line bg-surface">
      <div className="border-b border-line px-5 py-4">
        <h2 className="font-display text-[15px] font-bold uppercase tracking-[0.04em] text-ink-bright">
          Tax and delivery
        </h2>
        <p className="mt-1 font-sans text-[13px] text-ink-dim">
          Changes apply to the next order. Every save is recorded in the audit log with
          your name and the previous values.
        </p>
        <p className="mt-2 font-sans text-[12px] text-ink-dim">
          Currently taken from{' '}
          <span className="font-medium text-ink">
            {fromEnvironment ? 'the deployment’s environment variables' : 'this screen'}
          </span>
          .
        </p>
      </div>

      <div className="space-y-7 px-5 py-6">
        <fieldset>
          <legend className="font-display text-[13px] font-bold uppercase tracking-[0.1em] text-ink-dim">
            Tax
          </legend>
          <div className="mt-3 space-y-2">
            {TAX_MODES.map((m) => (
              <label
                key={m.value}
                className="flex cursor-pointer items-start gap-3 rounded border border-line-soft p-3 hover:border-line"
              >
                <input
                  type="radio"
                  name="taxMode"
                  value={m.value}
                  checked={taxMode === m.value}
                  onChange={(e) => setTaxMode(e.target.value)}
                  className="mt-1"
                />
                <span className="min-w-0">
                  <span className="block font-sans text-[14px] text-ink-bright">{m.label}</span>
                  <span className="block font-sans text-[12.5px] text-ink-dim">{m.hint}</span>
                </span>
              </label>
            ))}
          </div>

          {chargesTax && (
            <label className="mt-3 block">
              <span className="block font-sans text-[12.5px] text-ink-dim">Rate</span>
              <span className="mt-1 flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.01"
                  value={taxPercent}
                  onChange={(e) => setTaxPercent(e.target.value)}
                  className="w-28 border border-line bg-surface-2 px-3 py-2 font-display text-[15px] tabular-nums text-ink-bright"
                  placeholder="5"
                />
                <span className="font-sans text-[14px] text-ink-dim">%</span>
              </span>
              <span className="mt-1 block font-sans text-[12px] text-ink-dim">
                Indian apparel GST is 5% under ₹1,000 and 12% at or above it.
              </span>
            </label>
          )}
        </fieldset>

        <fieldset>
          <legend className="font-display text-[13px] font-bold uppercase tracking-[0.1em] text-ink-dim">
            Delivery
          </legend>
          <div className="mt-3 flex flex-wrap gap-2">
            {SHIPPING_MODES.map((m) => (
              <label
                key={m.value}
                className={`cursor-pointer rounded border px-3 py-2 font-sans text-[13.5px] ${
                  shippingMode === m.value
                    ? 'border-ink bg-surface-2 text-ink-bright'
                    : 'border-line-soft text-ink-dim hover:border-line'
                }`}
              >
                <input
                  type="radio"
                  name="shippingMode"
                  value={m.value}
                  checked={shippingMode === m.value}
                  onChange={(e) => setShippingMode(e.target.value)}
                  className="sr-only"
                />
                {m.label}
              </label>
            ))}
          </div>

          {shippingMode === 'flat' && (
            <label className="mt-3 block">
              <span className="block font-sans text-[12.5px] text-ink-dim">
                Charge per order ({currency})
              </span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={flatMajor}
                onChange={(e) => setFlatMajor(e.target.value)}
                className="mt-1 w-36 border border-line bg-surface-2 px-3 py-2 font-display text-[15px] tabular-nums text-ink-bright"
                placeholder="99"
              />
            </label>
          )}
        </fieldset>

        {error && (
          <p role="alert" className="font-sans text-[13px] text-red">
            {error}
          </p>
        )}
        {saved && !error && (
          <p className="flex items-center gap-1.5 font-sans text-[13px] text-ink-bright">
            <Check size={15} /> Saved. New orders use these from now on.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={save}
            disabled={busy !== null}
            className="btn-primary disabled:opacity-60"
          >
            {busy === 'save' ? <Loader2 size={15} className="animate-spin" /> : null}
            Save
          </button>
          {!fromEnvironment && (
            <button
              type="button"
              onClick={revert}
              disabled={busy !== null}
              className="btn-ghost disabled:opacity-60"
            >
              {busy === 'clear' ? (
                <Loader2 size={15} className="animate-spin" />
              ) : (
                <RotateCcw size={14} />
              )}
              Use the deployed settings
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
