'use client';

import { useState } from 'react';
import { api } from '@/lib/api';
import {
  HOME_SECTION_CONFIG,
  type HomeSection,
} from '@/modules/platform/home-sections-meta';
import type { PickerOptions } from '@/components/admin/HomeSectionsView';
import ProductPicker from '@/components/admin/ProductPicker';

/**
 * The editor for one section.
 *
 * ── Why the fields are derived from the schema ─────────────────────────────
 * Eleven kinds, each with its own fields, is eleven bespoke forms to write
 * and keep in step with eleven zod schemas. Instead the schema is the
 * source: its shape decides which inputs appear, so adding a field to a
 * config adds it to this form, and the two cannot drift.
 *
 * It is deliberately not a general-purpose schema renderer — it handles the
 * shapes these configs actually use (string, number, boolean, enum, and an
 * array of small objects) and nothing else.
 *
 * ── Why some string fields are not text boxes ──────────────────────────────
 * A field called `categorySlug` is a reference, not free text. Typed by
 * hand it is a silent 404 waiting to happen: the section saves, the page
 * renders, and the tile links nowhere. So fields whose names end in
 * `categorySlug`, `collectionSlug`, `productSlug` or `productSlugs` are
 * drawn as pickers over what actually exists. The schema still only knows
 * it is a string — the picker is a presentation choice, which is why it
 * lives here and not in the schema.
 *
 * ── Why it validates before sending ────────────────────────────────────────
 * The server validates too, and that is the boundary that matters. Doing it
 * here as well means a typo is a message beside the field rather than a
 * round trip and a generic failure.
 */

type FieldKind =
  | { t: 'string'; multiline?: boolean; optional: boolean }
  | { t: 'number'; optional: boolean }
  | { t: 'boolean'; optional: boolean }
  | { t: 'enum'; values: string[]; optional: boolean }
  | { t: 'stringArray'; optional: boolean }
  | { t: 'objectArray'; fields: [string, FieldKind][]; optional: boolean };

/** Reads a zod type down to something this form knows how to draw. */
function describe(schema: unknown): FieldKind | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let s = schema as any;
  let optional = false;

  // Unwrap optional/default/nullable wrappers until a concrete type appears.
  for (let i = 0; i < 6; i += 1) {
    const name = s?._def?.typeName ?? s?.def?.type;
    if (name === 'ZodOptional' || name === 'optional') {
      optional = true;
      s = s._def?.innerType ?? s.def?.innerType;
    } else if (name === 'ZodDefault' || name === 'default') {
      optional = true;
      s = s._def?.innerType ?? s.def?.innerType;
    } else if (name === 'ZodNullable' || name === 'nullable') {
      optional = true;
      s = s._def?.innerType ?? s.def?.innerType;
    } else if (name === 'ZodEffects' || name === 'pipe' || name === 'ZodPipeline') {
      s = s._def?.schema ?? s.def?.in ?? s;
      if (!s) return null;
    } else break;
  }

  const name = s?._def?.typeName ?? s?.def?.type;

  if (name === 'ZodString' || name === 'string') {
    const max = (s.def?.checks ?? s._def?.checks ?? []).find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (c: any) => c?.kind === 'max' || c?._zod?.def?.check === 'max_length'
    );
    const maxValue = max?.value ?? max?._zod?.def?.maximum ?? 0;
    return { t: 'string', multiline: Number(maxValue) > 200, optional };
  }
  if (name === 'ZodNumber' || name === 'number') return { t: 'number', optional };
  if (name === 'ZodBoolean' || name === 'boolean') return { t: 'boolean', optional };
  if (name === 'ZodEnum' || name === 'enum') {
    const values = s.options ?? Object.keys(s.def?.entries ?? s._def?.entries ?? {});
    return { t: 'enum', values: values as string[], optional };
  }
  if (name === 'ZodArray' || name === 'array') {
    const inner = s.element ?? s.def?.element ?? s._def?.type;
    const innerName = inner?._def?.typeName ?? inner?.def?.type;
    if (innerName === 'ZodObject' || innerName === 'object') {
      const shape = inner.shape ?? inner.def?.shape ?? {};
      const fields = Object.entries(shape)
        .map(([k, v]) => [k, describe(v)] as [string, FieldKind | null])
        .filter((e): e is [string, FieldKind] => e[1] !== null);
      return { t: 'objectArray', fields, optional };
    }
    return { t: 'stringArray', optional };
  }
  return null;
}

const label = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());

export default function HomeSectionForm({
  section,
  onSaved,
  options,
}: {
  section: HomeSection;
  onSaved: (section: HomeSection) => void;
  options: PickerOptions;
}) {
  const schema = HOME_SECTION_CONFIG[section.kind];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const shape: Record<string, unknown> = (schema as any).shape ?? {};
  const fields = Object.entries(shape)
    .map(([k, v]) => [k, describe(v)] as [string, FieldKind | null])
    .filter((e): e is [string, FieldKind] => e[1] !== null);

  const [draft, setDraft] = useState<Record<string, unknown>>(
    () => ({ ...(section.config as Record<string, unknown>) })
  );
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const set = (key: string, value: unknown) => setDraft((d) => ({ ...d, [key]: value }));

  async function save() {
    setProblem(null);
    const parsed = schema.safeParse(draft);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      setProblem(`${label(String(first.path[0] ?? ''))}: ${first.message}`);
      return;
    }
    setSaving(true);
    try {
      const r = await api.put<{ section: HomeSection }>(`/admin/home-sections/${section.id}`, {
        config: parsed.data,
      });
      onSaved(r.section);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map(([key, kind]) => (
          <Field
            key={key}
            name={key}
            kind={kind}
            value={draft[key]}
            options={options}
            onChange={(v) => set(key, v)}
          />
        ))}
      </div>

      <div className="flex items-center gap-4 border-t border-line pt-4">
        <button type="button" onClick={save} disabled={saving} className="btn-primary btn-sm">
          {saving ? 'Saving…' : 'Save section'}
        </button>
        {problem && (
          <p role="alert" className="text-[12.5px] text-clay">
            {problem}
          </p>
        )}
      </div>
    </div>
  );
}

/** Which reference, if any, this field name denotes. */
function referenceKind(name: string): 'category' | 'collection' | 'product' | 'products' | null {
  if (/categorySlug$/i.test(name)) return 'category';
  if (/collectionSlug$/i.test(name)) return 'collection';
  if (/productSlugs$/i.test(name)) return 'products';
  if (/productSlug$/i.test(name)) return 'product';
  return null;
}

function Field({
  name,
  kind,
  value,
  options,
  onChange,
}: {
  name: string;
  kind: FieldKind;
  value: unknown;
  options: PickerOptions;
  onChange: (v: unknown) => void;
}) {
  const wide = kind.t === 'objectArray' || kind.t === 'stringArray' || kind.t === 'string';
  const ref = referenceKind(name);

  /* A reference to something in the catalogue: pick it, do not type it. */
  if (ref === 'category' || ref === 'collection') {
    const list =
      ref === 'category'
        ? options.categories.map((c) => ({ value: c.slug, label: c.name }))
        : options.collections.map((c) => ({ value: c.slug, label: c.title }));
    return (
      <label className="block">
        <span className="label">{label(name)}</span>
        <select
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value || undefined)}
          className="field mt-1.5"
        >
          <option value="">
            {kind.optional ? 'None — choose automatically' : 'Choose…'}
          </option>
          {list.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (ref === 'product' || ref === 'products') {
    return (
      <div className={ref === 'products' ? 'sm:col-span-2' : ''}>
        <p className="label">{label(name)}</p>
        <ProductPicker
          multiple={ref === 'products'}
          value={value as string | string[] | undefined}
          onChange={onChange}
        />
      </div>
    );
  }

  if (kind.t === 'boolean') {
    return (
      <label className="flex items-center gap-2.5">
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(e) => onChange(e.target.checked)}
          className="h-4 w-4"
        />
        <span className="text-[13px]">{label(name)}</span>
      </label>
    );
  }

  if (kind.t === 'enum') {
    return (
      <label className="block">
        <span className="label">{label(name)}</span>
        <select
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
          className="field mt-1.5"
        >
          {kind.values.map((v) => (
            <option key={v} value={v}>
              {v.replace(/_/g, ' ')}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (kind.t === 'number') {
    return (
      <label className="block">
        <span className="label">{label(name)}</span>
        <input
          type="number"
          value={value === undefined || value === null ? '' : String(value)}
          onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
          className="field mt-1.5"
        />
      </label>
    );
  }

  if (kind.t === 'stringArray') {
    const list = Array.isArray(value) ? (value as string[]) : [];
    return (
      <label className={wide ? 'block sm:col-span-2' : 'block'}>
        <span className="label">{label(name)}</span>
        <span className="mb-1.5 block text-[11.5px] text-ink-muted">One per line.</span>
        <textarea
          rows={4}
          value={list.join('\n')}
          onChange={(e) =>
            onChange(e.target.value.split('\n').map((l) => l.trim()).filter(Boolean))
          }
          className="field"
        />
      </label>
    );
  }

  if (kind.t === 'objectArray') {
    const rows = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
    return (
      <div className="sm:col-span-2">
        <p className="label">{label(name)}</p>
        <div className="mt-2 space-y-2">
          {rows.map((row, i) => (
            <div key={i} className="flex flex-wrap items-end gap-2 rounded-card border border-line p-3">
              {kind.fields.map(([k, f]) => {
                const write = (v: unknown) => {
                  const next = [...rows];
                  next[i] = { ...row, [k]: v };
                  onChange(next);
                };
                return (
                  <Field
                    key={k}
                    name={k}
                    kind={f}
                    value={row[k]}
                    options={options}
                    onChange={write}
                  />
                );
              })}
              <button
                type="button"
                onClick={() => onChange(rows.filter((_, j) => j !== i))}
                className="btn-secondary btn-sm mb-0.5"
              >
                Remove
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => onChange([...rows, {}])}
            className="btn-secondary btn-sm"
          >
            Add row
          </button>
          {rows.length === 0 && (
            <p className="text-[12px] text-ink-muted">
              Empty means the storefront chooses automatically.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <label className={wide && kind.multiline ? 'block sm:col-span-2' : 'block'}>
      <span className="label">{label(name)}</span>
      {kind.multiline ? (
        <textarea
          rows={3}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value || undefined)}
          className="field mt-1.5"
        />
      ) : (
        <input
          type="text"
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value || undefined)}
          className="field mt-1.5"
        />
      )}
    </label>
  );
}
