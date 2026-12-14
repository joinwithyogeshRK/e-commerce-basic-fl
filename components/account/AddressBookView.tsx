'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Check, MapPin, Plus, Trash2 } from 'lucide-react';
import { INDIAN_STATES } from '@/modules/identity/address-validation';

/**
 * Saved delivery addresses.
 *
 * Validation here mirrors the server for immediate feedback and is not a
 * control: every field is validated again by Zod at the API boundary, which
 * is where a malformed PIN code is actually refused.
 */

export type SavedAddress = {
  id: string;
  fullName: string;
  phone: string;
  line1: string;
  line2: string | null;
  landmark: string | null;
  city: string;
  state: string;
  postalCode: string;
  isDefault: boolean;
};

const EMPTY = {
  fullName: '', phone: '', line1: '', line2: '', landmark: '',
  city: '', state: 'Maharashtra', postalCode: '',
};

export default function AddressBookView({ addresses }: { addresses: SavedAddress[] }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [form, setForm] = useState<typeof EMPTY | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const refresh = () => startTransition(() => router.refresh());

  async function save() {
    setErrors([]);
    setBusy(true);
    try {
      const res = await fetch('/api/v1/account/addresses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...form, countryCode: 'IN', type: 'shipping' }),
      });
      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        const issues = payload?.error?.details?.issues as
          | { path: string; message: string }[]
          | undefined;
        setErrors(
          issues?.map((i) => `${i.path}: ${i.message}`) ?? [
            payload?.error?.message ?? 'That address could not be saved.',
          ]
        );
        return;
      }
      setForm(null);
      refresh();
    } catch {
      setErrors(['Network error — nothing was saved.']);
    } finally {
      setBusy(false);
    }
  }

  async function act(id: string, method: 'DELETE' | 'PATCH', body?: unknown) {
    setBusy(true);
    try {
      await fetch(`/api/v1/account/addresses/${id}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      refresh();
    } finally {
      setBusy(false);
    }
  }

  const field = (key: keyof typeof EMPTY, label: string, required = true) => (
    <label className="block">
      <span className="label">
        {label}
        {required && <span className="text-sale"> *</span>}
      </span>
      <input
        value={form?.[key] ?? ''}
        onChange={(e) => setForm((f) => (f ? { ...f, [key]: e.target.value } : f))}
        className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
      />
    </label>
  );

  return (
    <div className="shell py-10">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-6">
        <div>
          <p className="eyebrow">Account</p>
          <h1 className="mt-2 font-display text-[clamp(1.9rem,4vw,2.8rem)] font-semibold tracking-tight">
            Delivery addresses
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {addresses.length} saved
          </p>
        </div>
        {!form && (
          <button onClick={() => setForm({ ...EMPTY })} className="btn-primary">
            <Plus size={15} /> Add address
          </button>
        )}
      </header>

      {form && (
        <section className="mt-8 max-w-[680px] rounded-2xl border border-line bg-surface p-6">
          <h2 className="text-[15px] font-medium">New address</h2>

          {errors.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-xl border border-sale/30 bg-sale/5 p-3 text-[13px] text-sale">
              {errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {field('fullName', 'Full name')}
            {field('phone', 'Mobile number')}
            <div className="sm:col-span-2">{field('line1', 'House / building')}</div>
            <div className="sm:col-span-2">{field('line2', 'Street / area', false)}</div>
            <div className="sm:col-span-2">{field('landmark', 'Landmark', false)}</div>
            {field('city', 'City')}
            <label className="block">
              <span className="label">State<span className="text-sale"> *</span></span>
              <select
                value={form.state}
                onChange={(e) => setForm((f) => (f ? { ...f, state: e.target.value } : f))}
                className="mt-1.5 w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
              >
                {INDIAN_STATES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            {field('postalCode', 'PIN code')}
          </div>

          <div className="mt-6 flex gap-3 border-t border-line pt-5">
            <button onClick={save} disabled={busy} className="btn-primary">
              {busy ? 'Saving…' : 'Save address'}
            </button>
            <button onClick={() => setForm(null)} className="btn-secondary">Cancel</button>
          </div>
        </section>
      )}

      {addresses.length === 0 && !form ? (
        <div className="card mt-8 flex flex-col items-center gap-3 px-6 py-24 text-center">
          <MapPin size={22} className="text-ink-muted" />
          <p className="font-display text-[22px]">No addresses saved</p>
          <p className="max-w-[360px] text-[13.5px] text-ink-muted">
            Add one now, or when you reach checkout.
          </p>
        </div>
      ) : (
        <div className="mt-8 grid gap-4 md:grid-cols-2">
          {addresses.map((a) => (
            <article
              key={a.id}
              className={`rounded-2xl border bg-surface p-5 ${
                a.isDefault ? 'border-ink' : 'border-line'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-medium">{a.fullName}</p>
                  <address className="mt-1.5 space-y-0.5 text-[13px] not-italic text-ink-muted">
                    <p>{a.line1}</p>
                    {a.line2 && <p>{a.line2}</p>}
                    {a.landmark && <p>{a.landmark}</p>}
                    <p>{a.city}, {a.state} {a.postalCode}</p>
                    <p>{a.phone}</p>
                  </address>
                </div>
                <button
                  aria-label={`Delete address for ${a.fullName}`}
                  disabled={busy}
                  onClick={() => act(a.id, 'DELETE')}
                  className="rounded-full p-2 text-ink-muted hover:bg-sale/10 hover:text-sale"
                >
                  <Trash2 size={15} />
                </button>
              </div>

              <div className="mt-4 border-t border-line pt-3">
                {a.isDefault ? (
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-forest">
                    <Check size={13} /> Default address
                  </span>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() => act(a.id, 'PATCH', { makeDefault: true })}
                    className="text-[12px] text-ink-muted underline underline-offset-2 hover:text-ink"
                  >
                    Make default
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
