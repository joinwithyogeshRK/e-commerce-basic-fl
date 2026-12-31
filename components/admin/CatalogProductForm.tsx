'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { Plus, Trash2 } from 'lucide-react';
import { useMisc } from '@/lib/toast';
import StagedImages, { type StagedImage } from '@/components/admin/StagedImages';

/**
 * Product create / edit form.
 *
 * Validation here is for ergonomics only. Every field is validated again by
 * the Zod schema at the API boundary and constrained again by the database,
 * because a form is trivially bypassed — anyone can POST to the endpoint
 * directly. Nothing in this file is a security control.
 *
 * On edit, `version` is submitted with the change. If another administrator
 * saved first the server returns 409 and the message below tells the user to
 * reload rather than silently discarding their colleague's work.
 */

import type { CategoryOption, CollectionOption } from '@/modules/catalog/admin-form-data';
export type { CategoryOption, CollectionOption };

export type VariantDraft = {
  id?: string;
  sku: string;
  price: string;
  compareAtPrice: string;
  color: string;
  colorHex: string;
  size: string;
  version?: number;
};

export type DefaultVariantDraft = {
  price: string;
  compareAtPrice: string;
  sku: string;
};

export type ProductDraft = {
  id?: string;
  version?: number;
  title: string;
  slug: string;
  shortDescription: string;
  description: string;
  productType: 'apparel' | 'footwear' | 'accessory' | 'other';
  currency: string;
  seoTitle: string;
  seoDescription: string;
  categoryIds: string[];
  primaryCategoryId: string;
  collectionIds: string[];
  variants: VariantDraft[];
  status?: string;
  /** Live variant count; drives the default-variant panel on edit. */
  variantCount?: number;
};

const EMPTY_VARIANT: VariantDraft = {
  sku: '',
  price: '',
  compareAtPrice: '',
  color: '',
  colorHex: '',
  size: '',
};

export default function CatalogProductForm({
  initial,
  categories,
  collections,
  mode,
  upload = { ok: false, reason: 'Uploading is not set up yet.' },
}: {
  initial: ProductDraft;
  categories: CategoryOption[];
  collections: CollectionOption[];
  mode: 'create' | 'edit';
  /** Whether this deployment can store an uploaded file. Create mode only. */
  upload?: { ok: boolean; reason: string };
}) {
  const router = useRouter();
  const { toast } = useMisc();
  const [, startTransition] = useTransition();

  const [draft, setDraft] = useState<ProductDraft>(initial);
  const [saving, setSaving] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);

  /**
   * "Nothing to choose" products — a one-size scarf, a single-finish wallet.
   *
   * Price still lives on a variant, because the variant is what a customer
   * buys and what stock is held against. So instead of a variant matrix the
   * administrator enters one price, and the product is finished by
   * `ensureDefaultVariant`, which creates one genuine variant with a real SKU.
   * The price is typed, never derived: a scarf's price is a business fact.
   */
  /** Photographs chosen before the product exists. Create mode only. */
  const [staged, setStaged] = useState<StagedImage[]>([]);

  const [noOptions, setNoOptions] = useState(
    mode === 'edit' && (initial.variantCount ?? 0) === 0
  );
  const [defaultVariant, setDefaultVariant] = useState<DefaultVariantDraft>({
    price: '',
    compareAtPrice: '',
    sku: '',
  });

  const set = <K extends keyof ProductDraft>(key: K, value: ProductDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  const setVariant = (index: number, patch: Partial<VariantDraft>) =>
    setDraft((d) => ({
      ...d,
      variants: d.variants.map((v, i) => (i === index ? { ...v, ...patch } : v)),
    }));

  async function save() {
    setIssues([]);
    setSaving(true);

    const body: Record<string, unknown> = {
      title: draft.title.trim(),
      shortDescription: draft.shortDescription.trim() || null,
      description: draft.description.trim() || null,
      productType: draft.productType,
      currency: draft.currency,
      seoTitle: draft.seoTitle.trim() || null,
      seoDescription: draft.seoDescription.trim() || null,
      categoryIds: draft.categoryIds,
      primaryCategoryId: draft.primaryCategoryId || null,
      collectionIds: draft.collectionIds,
    };
    if (draft.slug.trim()) body.slug = draft.slug.trim();

    if (mode === 'create' && noOptions) {
      // No variant matrix at all; the default variant is created below, once
      // the product has an id.
      body.variants = [];
    } else if (mode === 'create') {
      body.variants = draft.variants
        .filter((v) => v.sku.trim() && v.price.trim())
        .map((v) => ({
          sku: v.sku.trim(),
          price: v.price.trim(),
          compareAtPrice: v.compareAtPrice.trim() || null,
          currency: draft.currency,
          options: Object.fromEntries(
            [
              ['color', v.color.trim()],
              ['colorHex', v.colorHex.trim()],
              ['size', v.size.trim()],
            ].filter(([, value]) => value)
          ),
        }));
    } else {
      body.version = draft.version;
    }

    try {
      const url =
        mode === 'create' ? '/api/v1/admin/products' : `/api/v1/admin/products/${draft.id}`;

      const res = await fetch(url, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: {
          'content-type': 'application/json',
          // Required by the create endpoint: a retried POST after a timeout
          // replays the first result instead of creating a duplicate.
          ...(mode === 'create' ? { 'idempotency-key': crypto.randomUUID() } : {}),
        },
        body: JSON.stringify(body),
      });

      const payload = await res.json().catch(() => null);

      if (!res.ok) {
        const detail = payload?.error?.details;
        const list: string[] = Array.isArray(detail?.issues)
          ? detail.issues.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`)
          : Array.isArray(detail?.blockers)
            ? detail.blockers
            : [payload?.error?.message ?? `Request failed (${res.status})`];
        setIssues(list);
        return;
      }

      // The product exists; give it its single purchasable variant.
      if (noOptions) {
        const productId = mode === 'create' ? payload?.data?.id : draft.id;
        const created = await createDefaultVariant(productId);
        if (!created) return;
      }

      const createdId = mode === 'create' ? payload?.data?.id : draft.id;

      /*
       * Now the product has an id, the staged photographs have somewhere to
       * go. Uploaded one at a time: each upload ends in a transaction that
       * may promote the first to main, and firing them together makes which
       * one wins a race rather than the order they were chosen in.
       *
       * A failure here does NOT discard the product — it exists and is
       * saved. The operator is told which photograph did not make it and
       * lands on the screen where they can try again.
       */
      let imageFailures = 0;
      if (mode === 'create' && createdId && staged.length > 0) {
        for (const image of staged) {
          const form = new FormData();
          form.append('file', image.file);
          const res = await fetch(`/api/v1/admin/products/${createdId}/images/upload`, {
            method: 'POST',
            body: form,
            credentials: 'same-origin',
          });
          if (!res.ok) imageFailures += 1;
        }
      }

      /*
       * A new product goes to its own page, not back to the list — that is
       * where its photographs, stock and variants are managed.
       */
      toast(
        mode !== 'create'
          ? 'Product updated'
          : imageFailures > 0
            ? `Saved as a draft. ${imageFailures} photograph${imageFailures === 1 ? '' : 's'} did not upload — try again below.`
            : staged.length > 0
              ? `Saved as a draft with ${staged.length} photograph${staged.length === 1 ? '' : 's'}.`
              : 'Saved as a draft. Add its photographs below.'
      );
      startTransition(() => {
        router.push(mode === 'create' && createdId ? `/admin/products/${createdId}` : '/admin/products');
        router.refresh();
      });
    } catch {
      setIssues(['Network error — nothing was saved.']);
    } finally {
      setSaving(false);
    }
  }

  /**
   * Calls the idempotent default-variant endpoint.
   *
   * Returns false and surfaces the server's message on failure, so a product
   * is never left looking finished when its variant was refused.
   */
  async function createDefaultVariant(productId: string | undefined): Promise<boolean> {
    if (!productId) {
      setIssues(['The product was saved but its id was not returned; add the variant manually.']);
      return false;
    }

    const price = defaultVariant.price.trim();
    if (!price) {
      setIssues(['Enter the selling price for this product.']);
      return false;
    }

    const res = await fetch(`/api/v1/admin/products/${productId}/default-variant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        price,
        compareAtPrice: defaultVariant.compareAtPrice.trim() || null,
        sku: defaultVariant.sku.trim() || null,
      }),
    });

    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      const detail = payload?.error?.details;
      setIssues(
        Array.isArray(detail?.issues)
          ? detail.issues.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`)
          : [payload?.error?.message ?? 'The default variant could not be created.']
      );
      return false;
    }
    return true;
  }

  const showDefaultVariantPanel =
    noOptions && (mode === 'create' || (initial.variantCount ?? 0) === 0);

  return (
    <div className="mt-8 max-w-[760px] space-y-8">
      {issues.length > 0 && (
        <div className="rounded-xl border border-sale/30 bg-sale/5 p-4">
          <p className="text-[13px] font-medium text-sale">That could not be saved:</p>
          <ul className="mt-1.5 space-y-1 text-[13px] text-sale">
            {issues.map((i) => (
              <li key={i}>— {i}</li>
            ))}
          </ul>
        </div>
      )}

      <Section title="Basics">
        <Field label="Title" required>
          <input className={inputClass} value={draft.title} onChange={(e) => set('title', e.target.value)} />
        </Field>
        <Field label="Slug" hint={mode === 'edit' ? 'Changing this breaks existing links.' : 'Derived from the title if left blank.'}>
          <input className={inputClass} value={draft.slug} onChange={(e) => set('slug', e.target.value)} />
        </Field>
        <Field label="Short description" hint="Used on cards and as the fallback meta description.">
          <input
            className={inputClass}
            value={draft.shortDescription}
            onChange={(e) => set('shortDescription', e.target.value)}
          />
        </Field>
        <Field label="Description" hint="Required before the product can be published.">
          <textarea
            rows={6}
            className={inputClass}
            value={draft.description}
            onChange={(e) => set('description', e.target.value)}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Type">
            <select
              className={inputClass}
              value={draft.productType}
              onChange={(e) => set('productType', e.target.value as ProductDraft['productType'])}
            >
              <option value="apparel">Apparel</option>
              <option value="footwear">Footwear</option>
              <option value="accessory">Accessory</option>
              <option value="other">Other</option>
            </select>
          </Field>
          <Field label="Currency">
            <select className={inputClass} value={draft.currency} onChange={(e) => set('currency', e.target.value)}>
              {['USD', 'INR', 'EUR', 'GBP'].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </Field>
        </div>
      </Section>

      <Section title="Placement">
        <Field label="Categories">
          <div className="max-h-[220px] space-y-1 overflow-y-auto rounded-xl border border-line p-3">
            {categories.map((c) => (
              <label key={c.id} className="flex items-center gap-2.5 text-[13px]">
                <input
                  type="checkbox"
                  checked={draft.categoryIds.includes(c.id)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? [...draft.categoryIds, c.id]
                      : draft.categoryIds.filter((id) => id !== c.id);
                    setDraft((d) => ({
                      ...d,
                      categoryIds: next,
                      primaryCategoryId: next.includes(d.primaryCategoryId)
                        ? d.primaryCategoryId
                        : (next[0] ?? ''),
                    }));
                  }}
                />
                <span style={{ paddingLeft: `${c.depth * 14}px` }}>{c.name}</span>
                <span className="text-[11px] text-ink-muted">{c.path}</span>
              </label>
            ))}
          </div>
        </Field>

        {draft.categoryIds.length > 0 && (
          <Field label="Primary category" hint="Drives the breadcrumb and the canonical URL.">
            <select
              className={inputClass}
              value={draft.primaryCategoryId}
              onChange={(e) => set('primaryCategoryId', e.target.value)}
            >
              {categories
                .filter((c) => draft.categoryIds.includes(c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
            </select>
          </Field>
        )}

        {collections.length > 0 && (
          <Field label="Collections">
            <div className="space-y-1 rounded-xl border border-line p-3">
              {collections.map((c) => (
                <label key={c.id} className="flex items-center gap-2.5 text-[13px]">
                  <input
                    type="checkbox"
                    checked={draft.collectionIds.includes(c.id)}
                    onChange={(e) =>
                      set(
                        'collectionIds',
                        e.target.checked
                          ? [...draft.collectionIds, c.id]
                          : draft.collectionIds.filter((id) => id !== c.id)
                      )
                    }
                  />
                  {c.title}
                </label>
              ))}
            </div>
          </Field>
        )}
      </Section>

      {/*
        Purchasable options.

        A product either has dimensions a customer chooses (size, colour,
        strap, length) or it has none. The toggle decides which, because the
        two need completely different inputs — and a product with nothing to
        choose still needs exactly one priced variant to be sellable.
      */}
      {(mode === 'create' || (initial.variantCount ?? 0) === 0) && (
        <Section title="Options and price">
          <label className="flex items-start gap-2.5 rounded-xl border border-line bg-surface p-3.5">
            <input
              type="checkbox"
              checked={noOptions}
              onChange={(e) => setNoOptions(e.target.checked)}
              className="mt-0.5"
            />
            <span className="text-[13px]">
              This product has nothing to choose
              <span className="mt-0.5 block text-[12px] text-ink-muted">
                A one-size scarf, a single-finish wallet, a standard necklace. One variant is
                created with its own SKU and price, and it receives stock like any other.
              </span>
            </span>
          </label>

          {showDefaultVariantPanel ? (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Selling price" required hint="Entered, never derived.">
                <input
                  inputMode="decimal"
                  placeholder="1499.00"
                  className={inputClass}
                  value={defaultVariant.price}
                  onChange={(e) =>
                    setDefaultVariant((d) => ({ ...d, price: e.target.value }))
                  }
                />
              </Field>
              <Field label="Compare-at price" hint="Optional. Must exceed the price.">
                <input
                  inputMode="decimal"
                  placeholder="1999.00"
                  className={inputClass}
                  value={defaultVariant.compareAtPrice}
                  onChange={(e) =>
                    setDefaultVariant((d) => ({ ...d, compareAtPrice: e.target.value }))
                  }
                />
              </Field>
              <Field label="SKU" hint="Optional. Derived from the slug if blank.">
                <input
                  placeholder="AO-SCARF-SILK"
                  className={inputClass}
                  value={defaultVariant.sku}
                  onChange={(e) => setDefaultVariant((d) => ({ ...d, sku: e.target.value }))}
                />
              </Field>
            </div>
          ) : (
            mode === 'create' && (
              <>
                <p className="text-[12.5px] text-ink-muted">
                  At least one active variant with a price is required before publishing.
                </p>
                <div className="space-y-3">
                  {draft.variants.map((v, i) => (
                    <div key={i} className="grid gap-2 rounded-xl border border-line p-3 sm:grid-cols-6">
                      <input
                        placeholder="SKU"
                        className={`${inputClass} sm:col-span-2`}
                        value={v.sku}
                        onChange={(e) => setVariant(i, { sku: e.target.value })}
                      />
                      <input
                        placeholder="Price"
                        inputMode="decimal"
                        className={inputClass}
                        value={v.price}
                        onChange={(e) => setVariant(i, { price: e.target.value })}
                      />
                      <input
                        placeholder="Compare at"
                        inputMode="decimal"
                        className={inputClass}
                        value={v.compareAtPrice}
                        onChange={(e) => setVariant(i, { compareAtPrice: e.target.value })}
                      />
                      <input
                        placeholder="Colour"
                        className={inputClass}
                        value={v.color}
                        onChange={(e) => setVariant(i, { color: e.target.value })}
                      />
                      <div className="flex gap-2">
                        <input
                          placeholder="Size"
                          className={inputClass}
                          value={v.size}
                          onChange={(e) => setVariant(i, { size: e.target.value })}
                        />
                        <button
                          aria-label="Remove variant"
                          onClick={() =>
                            set('variants', draft.variants.filter((_, idx) => idx !== i))
                          }
                          className="rounded-full p-2 text-ink-muted hover:text-sale"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <button
                  onClick={() => set('variants', [...draft.variants, { ...EMPTY_VARIANT }])}
                  className="btn-secondary btn-sm"
                >
                  <Plus size={14} /> Add variant
                </button>
              </>
            )
          )}
        </Section>
      )}

      {/* Create only: on edit the real manager renders below the form, with
          reordering, colour pinning and deletion against images that exist. */}
      {mode === 'create' && (
        <StagedImages
          staged={staged}
          onChange={setStaged}
          upload={upload}
          disabled={saving}
        />
      )}

      <Section title="Search engine listing">
        <Field label="SEO title" hint="Falls back to the product title.">
          <input className={inputClass} value={draft.seoTitle} onChange={(e) => set('seoTitle', e.target.value)} />
        </Field>
        <Field label="SEO description" hint="Falls back to the short description.">
          <textarea
            rows={3}
            className={inputClass}
            value={draft.seoDescription}
            onChange={(e) => set('seoDescription', e.target.value)}
          />
        </Field>
      </Section>

      <div className="flex items-center gap-3 border-t border-line pt-6">
        <button onClick={save} disabled={saving || !draft.title.trim()} className="btn-primary">
          {saving ? 'Saving…' : mode === 'create' ? 'Create draft' : 'Save changes'}
        </button>
        <Link href="/admin/products" className="btn-secondary">Cancel</Link>
        {mode === 'create' && (
          <p className="text-[12px] text-ink-muted">
            Created as a draft. Publish it from the list once it is ready.
          </p>
        )}
      </div>
    </div>
  );
}

const inputClass =
  'w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest';

function Section({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-[15px] font-medium">{title}</h2>
        {hint && <p className="mt-1 text-[12.5px] text-ink-muted">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  hint,
  required,
  children,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="label">
        {label}
        {required && <span className="text-sale"> *</span>}
      </span>
      <div className="mt-1.5">{children}</div>
      {hint && <p className="mt-1 text-[12px] text-ink-muted">{hint}</p>}
    </label>
  );
}
