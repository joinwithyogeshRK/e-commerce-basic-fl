'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useMisc } from '@/lib/toast';

/**
 * The colours and sizes a product is sold in, after it exists.
 *
 * ── What this replaces ─────────────────────────────────────────────────────
 * Nothing — and that was the gap. The variant rows on the New Product screen
 * were the only chance to set them: `CatalogProductForm` renders that
 * section for `mode === 'create'` or a product with no variants at all, so
 * once a product had been created with three colours it was frozen. Adding a
 * colour for next season, correcting a price, or stocking a new size all
 * meant editing the database by hand. The API to do each of those has
 * existed since the catalogue was built and no screen ever called it.
 *
 * ── Why it groups by colour ────────────────────────────────────────────────
 * Because that is how the thing is sold and how the storefront presents it:
 * a shopper picks a colour, then a size within it, and the price and the
 * photograph both belong to the colour. A flat list of fifteen SKUs is the
 * database's view of the same facts, and it is the view that makes "which
 * sizes do we have in Sand" a question you answer by reading carefully.
 *
 * ── Why each row keeps its own price ───────────────────────────────────────
 * Because a variant carries one, and shops use it: a larger size or a
 * dearer dye costs more. Prices are per row, and the colour heading shows
 * the range when they differ rather than picking one and implying the rest.
 */

export type ManagedVariant = {
  id: string;
  sku: string;
  /** Decimal string in major units, as the API sends and accepts it. */
  price: string;
  compareAtPrice: string | null;
  currency: string;
  options: Record<string, string>;
  isActive: boolean;
  version: number;
};

const colourOf = (v: ManagedVariant) => v.options.color ?? v.options.colour ?? '';
const sizeOf = (v: ManagedVariant) => v.options.size ?? '';

export default function ProductVariantsManager({
  productId,
  variants,
  currency,
  canWrite,
}: {
  productId: string;
  variants: ManagedVariant[];
  currency: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const { toast } = useMisc();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ colour: '', colourHex: '', size: '', price: '', compareAtPrice: '', sku: '' });

  const refresh = () => startTransition(() => router.refresh());

  async function run(what: string, work: () => Promise<unknown>) {
    setBusy(true);
    try {
      await work();
      refresh();
      return true;
    } catch (error) {
      toast(error instanceof ApiError ? error.message : `Could not ${what}.`);
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Colours in first-seen order, each with the sizes sold in it. */
  const groups: { colour: string; hex: string | null; rows: ManagedVariant[] }[] = [];
  for (const v of variants) {
    const colour = colourOf(v) || '—';
    let group = groups.find((g) => g.colour === colour);
    if (!group) {
      group = { colour, hex: v.options.colorHex ?? v.options.colourHex ?? null, rows: [] };
      groups.push(group);
    }
    group.rows.push(v);
  }

  const money = (value: string) =>
    new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(Number(value));

  const priceLabel = (rows: ManagedVariant[]) => {
    const prices = rows.map((r) => Number(r.price));
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    return low === high ? money(String(low)) : `${money(String(low))} – ${money(String(high))}`;
  };

  async function savePrice(v: ManagedVariant, price: string, compareAtPrice: string) {
    const trimmed = price.trim();
    if (!trimmed || Number.isNaN(Number(trimmed))) {
      toast('That price is not a number.');
      return;
    }
    await run('save that price', () =>
      api.patch(`/admin/products/${productId}/variants/${v.id}`, {
        price: trimmed,
        // Empty means "no compare-at", which is different from unchanged.
        compareAtPrice: compareAtPrice.trim() === '' ? null : compareAtPrice.trim(),
        version: v.version,
      })
    );
  }

  async function setActive(v: ManagedVariant, isActive: boolean) {
    await run('change that', () =>
      api.patch(`/admin/products/${productId}/variants/${v.id}`, {
        isActive,
        version: v.version,
      })
    );
  }

  async function remove(v: ManagedVariant) {
    const label = [colourOf(v), sizeOf(v)].filter(Boolean).join(' · ') || v.sku;
    if (!window.confirm(`Remove ${label}? Customers will no longer be able to buy it.`)) return;
    await run('remove that', () => api.del(`/admin/products/${productId}/variants/${v.id}`));
  }

  async function addVariant() {
    const { colour, colourHex, size, price, compareAtPrice, sku } = draft;
    if (!price.trim()) {
      toast('A price is needed.');
      return;
    }
    const options: Record<string, string> = {};
    if (colour.trim()) options.color = colour.trim();
    if (colourHex.trim()) options.colorHex = colourHex.trim();
    if (size.trim()) options.size = size.trim();

    const ok = await run('add that', () =>
      api.post(`/admin/products/${productId}/variants`, {
        // Generated from what was typed when left blank — a SKU is a label
        // for the shop, and asking for one before anything can be saved is
        // a step that stops people adding a colour at all.
        sku:
          sku.trim() ||
          ['V', colour.trim(), size.trim(), Date.now().toString(36)]
            .filter(Boolean)
            .join('-')
            .toUpperCase()
            .replace(/[^A-Z0-9._/-]+/g, '-'),
        price: price.trim(),
        compareAtPrice: compareAtPrice.trim() || null,
        currency,
        options,
      })
    );
    if (ok) {
      // Colour is kept: adding five sizes in one colour is the common case.
      setDraft({ colour, colourHex, size: '', price: '', compareAtPrice: '', sku: '' });
      toast('Added.');
    }
  }

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-medium">Colours and sizes</h2>
          <p className="mt-1 max-w-[62ch] text-[12.5px] text-ink-muted">
            Each row is something a customer can buy, with its own price. Add a size to a
            colour you already sell, or start a new colour.
          </p>
        </div>
        {canWrite && !adding && (
          <button onClick={() => setAdding(true)} className="btn-secondary btn-sm">
            <Plus size={13} /> Add a colour or size
          </button>
        )}
      </div>

      {groups.length === 0 && (
        <p className="mt-4 rounded-2xl border border-line bg-surface p-6 text-center text-[13px] text-ink-muted">
          Nothing is sellable yet — add a colour and size, or a single price if this product
          comes one way.
        </p>
      )}

      <div className="mt-4 space-y-4">
        {groups.map((group) => (
          <div key={group.colour} className="overflow-hidden rounded-2xl border border-line">
            <div className="flex flex-wrap items-center gap-2.5 border-b border-line bg-surface px-4 py-3">
              {group.hex && (
                <span
                  aria-hidden
                  style={{ background: group.hex }}
                  className="h-5 w-5 shrink-0 rounded-full border border-line-bright"
                />
              )}
              <span className="font-display text-[14px] font-bold uppercase tracking-tight text-ink-bright">
                {group.colour}
              </span>
              <span className="text-[12.5px] text-ink-muted">
                {group.rows.length} size{group.rows.length === 1 ? '' : 's'} · {priceLabel(group.rows)}
              </span>
            </div>

            <ul className="divide-y divide-line-soft">
              {group.rows.map((v) => (
                <VariantRow
                  key={v.id}
                  variant={v}
                  currency={currency}
                  canWrite={canWrite}
                  busy={busy}
                  onSavePrice={savePrice}
                  onSetActive={setActive}
                  onRemove={remove}
                />
              ))}
            </ul>
          </div>
        ))}
      </div>

      {canWrite && adding && (
        <div className="mt-4 rounded-2xl border border-line bg-surface p-5">
          <p className="text-[13px] font-medium">Add a colour or size</p>
          <p className="mt-1 text-[12.5px] text-ink-muted">
            Leave the colour blank for a product that comes one way. Reuse a colour you
            already sell to add another size to it.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Box label="Colour" value={draft.colour} onChange={(v) => setDraft({ ...draft, colour: v })} placeholder="Sand" list="existing-colours" />
            <datalist id="existing-colours">
              {groups.map((g) => (
                <option key={g.colour} value={g.colour} />
              ))}
            </datalist>
            <Box label="Colour swatch" value={draft.colourHex} onChange={(v) => setDraft({ ...draft, colourHex: v })} placeholder="#d9c7a6" />
            <Box label="Size" value={draft.size} onChange={(v) => setDraft({ ...draft, size: v })} placeholder="M" />
            <Box label={`Price (${currency})`} value={draft.price} onChange={(v) => setDraft({ ...draft, price: v })} placeholder="1499.00" />
            <Box label="Was (optional)" value={draft.compareAtPrice} onChange={(v) => setDraft({ ...draft, compareAtPrice: v })} placeholder="2199.00" />
            <Box label="Code (optional)" value={draft.sku} onChange={(v) => setDraft({ ...draft, sku: v })} placeholder="Generated if blank" />
          </div>
          <div className="mt-4 flex gap-2.5">
            <button onClick={addVariant} disabled={busy} className="btn-primary btn-sm">
              {busy ? 'Adding…' : 'Add'}
            </button>
            <button onClick={() => setAdding(false)} disabled={busy} className="btn-secondary btn-sm">
              Done
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function VariantRow({
  variant,
  currency,
  canWrite,
  busy,
  onSavePrice,
  onSetActive,
  onRemove,
}: {
  variant: ManagedVariant;
  currency: string;
  canWrite: boolean;
  busy: boolean;
  onSavePrice: (v: ManagedVariant, price: string, compareAt: string) => void;
  onSetActive: (v: ManagedVariant, active: boolean) => void;
  onRemove: (v: ManagedVariant) => void;
}) {
  const [price, setPrice] = useState(variant.price);
  const [compareAt, setCompareAt] = useState(variant.compareAtPrice ?? '');
  const dirty = price !== variant.price || compareAt !== (variant.compareAtPrice ?? '');

  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <span className="min-w-[3.5rem] font-display text-[14px] font-bold uppercase text-ink-bright">
        {sizeOf(variant) || 'One size'}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink-muted" title={variant.sku}>
        {variant.sku}
      </span>

      <label className="flex items-center gap-1.5">
        <span className="text-[11px] uppercase tracking-label text-ink-faint">{currency}</span>
        <input
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          disabled={!canWrite || busy}
          aria-label={`Price for ${variant.sku}`}
          className="w-24 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-right text-[13px] tabular-nums outline-none focus:border-forest disabled:opacity-50"
        />
      </label>
      <label className="flex items-center gap-1.5">
        <span className="text-[11px] uppercase tracking-label text-ink-faint">was</span>
        <input
          value={compareAt}
          onChange={(e) => setCompareAt(e.target.value)}
          disabled={!canWrite || busy}
          aria-label={`Was-price for ${variant.sku}`}
          placeholder="—"
          className="w-24 rounded-lg border border-line bg-paper px-2.5 py-1.5 text-right text-[13px] tabular-nums outline-none focus:border-forest disabled:opacity-50"
        />
      </label>

      {canWrite && (
        <>
          <button
            onClick={() => onSavePrice(variant, price, compareAt)}
            disabled={busy || !dirty}
            className="btn-secondary btn-sm disabled:opacity-30"
          >
            Save
          </button>
          <label className="flex items-center gap-1.5 text-[12px] text-ink-muted">
            <input
              type="checkbox"
              checked={variant.isActive}
              disabled={busy}
              onChange={(e) => onSetActive(variant, e.target.checked)}
            />
            On sale
          </label>
          <button
            onClick={() => onRemove(variant)}
            disabled={busy}
            aria-label={`Remove ${variant.sku}`}
            className="rounded-full p-1.5 text-ink-muted hover:bg-sale/10 hover:text-sale disabled:opacity-30"
          >
            <Trash2 size={14} />
          </button>
        </>
      )}
    </li>
  );
}

function Box({
  label,
  value,
  onChange,
  placeholder,
  list,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  list?: string;
}) {
  return (
    <label className="block">
      <span className="text-[12px] uppercase tracking-label text-ink-faint">{label}</span>
      <input
        value={value}
        list={list}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="mt-1.5 w-full rounded-xl border border-line bg-paper px-3 py-2 text-[13.5px] outline-none focus:border-forest"
      />
    </label>
  );
}
