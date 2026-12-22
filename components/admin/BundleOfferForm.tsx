'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { BundleOffer } from '@/modules/platform/bundle-offer-math';

/**
 * The quantity-break offer, editable.
 *
 * ── Why percentages are the default here ───────────────────────────────────
 * A flat price per unit only reads as an offer when every item it covers
 * costs about the same. This catalogue spans ₹299 to ₹6,999, so a flat
 * ₹999 would be a discount on most of it and a non-event on the rest —
 * the engine clamps so it can never overcharge, but a tier that saves
 * nothing on a sock is still a tier that lies on the card.
 *
 * ── Why saving requires both numbers ───────────────────────────────────────
 * A tier with a quantity and no discount is not a tier, and one with a
 * discount and no quantity cannot be reached. The form refuses rather than
 * saving something the storefront would silently ignore.
 */

type Draft = {
  enabled: boolean;
  label: string;
  blurb: string;
  endsAt: string;
  tiers: { quantity: string; percentOff: string }[];
};

function toDraft(offer: BundleOffer | null): Draft {
  if (!offer) {
    return {
      enabled: false,
      label: 'Bundle offer',
      blurb: '',
      endsAt: '',
      tiers: [{ quantity: '2', percentOff: '' }],
    };
  }
  return {
    enabled: offer.enabled,
    label: offer.label,
    blurb: offer.blurb ?? '',
    endsAt: offer.endsAt ? offer.endsAt.slice(0, 10) : '',
    tiers: offer.tiers.map((t) => ({
      quantity: String(t.quantity),
      percentOff:
        t.percentOffBps !== undefined ? String(t.percentOffBps / 100) : '',
    })),
  };
}

export default function BundleOfferForm({ initial }: { initial: BundleOffer | null }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(initial));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const setTier = (i: number, patch: Partial<Draft['tiers'][number]>) =>
    setDraft((d) => ({
      ...d,
      tiers: d.tiers.map((t, j) => (j === i ? { ...t, ...patch } : t)),
    }));

  async function save() {
    setMessage(null);

    const tiers = draft.tiers.map((t) => ({
      quantity: Number(t.quantity),
      percentOff: Number(t.percentOff),
    }));

    if (tiers.some((t) => !Number.isInteger(t.quantity) || t.quantity < 1)) {
      setMessage({ tone: 'bad', text: 'Every tier needs a whole quantity of 1 or more.' });
      return;
    }
    if (tiers.some((t) => !(t.percentOff > 0 && t.percentOff < 90))) {
      setMessage({ tone: 'bad', text: 'Every tier needs a discount above 0% and below 90%.' });
      return;
    }
    // A later tier that saves less than an earlier one makes buying more
    // worse, which is the one thing a quantity break must never do.
    const sorted = [...tiers].sort((a, b) => a.quantity - b.quantity);
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i].percentOff < sorted[i - 1].percentOff) {
        setMessage({
          tone: 'bad',
          text: `Buying ${sorted[i].quantity} saves less than buying ${sorted[i - 1].quantity}. A larger bag must never be a worse deal.`,
        });
        return;
      }
    }

    setSaving(true);
    try {
      await api.put('/admin/settings/bundle', {
        enabled: draft.enabled,
        label: draft.label.trim(),
        blurb: draft.blurb.trim() || undefined,
        endsAt: draft.endsAt ? new Date(`${draft.endsAt}T23:59:59Z`).toISOString() : null,
        tiers: sorted.map((t) => ({
          quantity: t.quantity,
          percentOffBps: Math.round(t.percentOff * 100),
        })),
      });
      setMessage({
        tone: 'ok',
        text: draft.enabled
          ? 'Saved. The offer is live and applies in the bag automatically.'
          : 'Saved. The offer is switched off, so nobody is being discounted.',
      });
    } catch (e) {
      setMessage({ tone: 'bad', text: e instanceof Error ? e.message : 'Could not save.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-panel border border-line bg-surface p-6">
      <h2 className="font-display text-[17px] font-semibold tracking-tight">Bundle offer</h2>
      <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-muted">
        A quantity break — buy more, pay less per item. It applies in the bag automatically,
        with no code, and stacks with any coupon. Every change is recorded in the audit log
        with your name against it.
      </p>

      <label className="mt-6 flex items-center gap-3">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
          className="h-4 w-4"
        />
        <span className="text-[13.5px]">Offer is running</span>
      </label>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="label">Banner label</span>
          <input
            value={draft.label}
            onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
            className="field mt-1.5"
          />
        </label>
        <label className="block">
          <span className="label">Ends on (optional)</span>
          <input
            type="date"
            value={draft.endsAt}
            onChange={(e) => setDraft((d) => ({ ...d, endsAt: e.target.value }))}
            className="field mt-1.5"
          />
        </label>
      </div>

      <label className="mt-4 block">
        <span className="label">Supporting line</span>
        <input
          value={draft.blurb}
          onChange={(e) => setDraft((d) => ({ ...d, blurb: e.target.value }))}
          placeholder="Mix any styles, colours and sizes."
          className="field mt-1.5"
        />
      </label>

      <div className="mt-7">
        <p className="label">Tiers</p>
        <div className="mt-2 space-y-2.5">
          {draft.tiers.map((t, i) => (
            <div key={i} className="flex items-end gap-3">
              <label className="block">
                <span className="text-[11px] text-ink-muted">Buy at least</span>
                <input
                  type="number"
                  min={1}
                  value={t.quantity}
                  onChange={(e) => setTier(i, { quantity: e.target.value })}
                  className="field mt-1 w-24"
                />
              </label>
              <label className="block">
                <span className="text-[11px] text-ink-muted">Save each (%)</span>
                <input
                  type="number"
                  min={1}
                  max={89}
                  value={t.percentOff}
                  onChange={(e) => setTier(i, { percentOff: e.target.value })}
                  className="field mt-1 w-28"
                />
              </label>
              {draft.tiers.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setDraft((d) => ({ ...d, tiers: d.tiers.filter((_, j) => j !== i) }))
                  }
                  aria-label={`Remove tier ${i + 1}`}
                  className="mb-2 p-2 text-ink-muted hover:text-clay"
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          ))}
        </div>

        {draft.tiers.length < 5 && (
          <button
            type="button"
            onClick={() =>
              setDraft((d) => ({ ...d, tiers: [...d.tiers, { quantity: '', percentOff: '' }] }))
            }
            className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] text-ink-muted hover:text-ink"
          >
            <Plus size={14} /> Add a tier
          </button>
        )}
      </div>

      <div className="mt-7 flex items-center gap-4">
        <button type="button" onClick={save} disabled={saving} className="btn-primary btn-sm">
          {saving ? 'Saving…' : 'Save offer'}
        </button>
        {message && (
          <p
            role="status"
            className={`text-[12.5px] ${message.tone === 'ok' ? 'text-forest' : 'text-clay'}`}
          >
            {message.text}
          </p>
        )}
      </div>
    </section>
  );
}
