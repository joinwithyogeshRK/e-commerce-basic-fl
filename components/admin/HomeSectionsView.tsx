'use client';

import { useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import {
  HOME_SECTION_KINDS,
  HOME_SECTION_LABEL,
  type HomeSection,
  type HomeSectionKind,
} from '@/modules/platform/home-sections-meta';
import HomeSectionForm from '@/components/admin/HomeSectionForm';

/**
 * The home page, as a list an operator can rearrange.
 *
 * ── Why "take control" is an explicit step ─────────────────────────────────
 * With no rows, the storefront renders the arrangement the site shipped
 * with. That is a good default and a bad thing to edit by accident, so the
 * screen shows the defaults read-only until someone asks for them to be
 * written into the database. After that they are rows like any other.
 *
 * ── Why reordering is buttons and not drag-and-drop ────────────────────────
 * Up and down work from the keyboard, announce themselves to a screen
 * reader, and cannot half-drop a section into the wrong slot. A list of
 * twelve does not need a drag surface.
 */

export type PickerOptions = {
  categories: { slug: string; name: string }[];
  collections: { slug: string; title: string }[];
};

type Props = {
  initialSections: HomeSection[];
  initialConfigured: boolean;
} & PickerOptions;

export default function HomeSectionsView({
  initialSections,
  initialConfigured,
  categories,
  collections,
}: Props) {
  const [sections, setSections] = useState(initialSections);
  const [configured, setConfigured] = useState(initialConfigured);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState<HomeSectionKind | ''>('');
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const takeControl = () =>
    run(async () => {
      const r = await api.patch<{ sections: HomeSection[] }>('/admin/home-sections', {
        action: 'seed',
      });
      setSections(r.sections);
      setConfigured(true);
    });

  const move = (index: number, delta: number) =>
    run(async () => {
      const next = [...sections];
      const target = index + delta;
      if (target < 0 || target >= next.length) return;
      [next[index], next[target]] = [next[target], next[index]];
      const r = await api.patch<{ sections: HomeSection[] }>('/admin/home-sections', {
        action: 'reorder',
        ids: next.map((s) => s.id),
      });
      setSections(r.sections);
    });

  const toggle = (section: HomeSection) =>
    run(async () => {
      const r = await api.put<{ section: HomeSection }>(`/admin/home-sections/${section.id}`, {
        isVisible: !section.isVisible,
      });
      setSections((prev) => prev.map((s) => (s.id === r.section.id ? r.section : s)));
    });

  const remove = (section: HomeSection) =>
    run(async () => {
      await api.del(`/admin/home-sections/${section.id}`);
      setSections((prev) => prev.filter((s) => s.id !== section.id));
    });

  const add = () =>
    run(async () => {
      if (!adding) return;
      const r = await api.post<{ section: HomeSection }>('/admin/home-sections', {
        kind: adding,
        config: {},
      });
      setSections((prev) => [...prev, r.section]);
      setAdding('');
      setEditing(r.section.id);
    });

  const saved = (section: HomeSection) => {
    setSections((prev) => prev.map((s) => (s.id === section.id ? section : s)));
    setEditing(null);
  };

  return (
    <div className="space-y-6">
      <div>
        <p className="eyebrow">Storefront</p>
        <h1 className="mt-2 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
          Home page
        </h1>
        <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-muted">
          Every band on the home page, in the order it is drawn. Hide one to take it off
          the site without losing what is in it.
        </p>
      </div>

      {!configured && (
        <div className="rounded-panel border border-clay/40 bg-clay/5 p-5">
          <p className="text-[13.5px] font-medium text-ink">
            The home page is showing its built-in arrangement.
          </p>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-ink-muted">
            Nothing is stored yet, so nothing here can be edited. Copying the current
            arrangement into the database makes every band editable. The page will not
            change — it is the same twelve sections.
          </p>
          <button
            type="button"
            onClick={takeControl}
            disabled={busy}
            className="btn-primary btn-sm mt-4"
          >
            {busy ? 'Working…' : 'Make the home page editable'}
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="rounded-card border border-clay/40 bg-clay/5 px-4 py-3 text-[13px] text-clay">
          {error}
        </p>
      )}

      <ol className="space-y-2.5">
        {sections.map((section, i) => (
          <li
            key={section.id}
            className={`rounded-panel border bg-surface ${
              section.isVisible ? 'border-line' : 'border-line opacity-55'
            }`}
          >
            <div className="flex flex-wrap items-center gap-3 px-5 py-4">
              <span className="w-6 shrink-0 text-center font-mono text-[12px] text-ink-muted">
                {i + 1}
              </span>

              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium">{HOME_SECTION_LABEL[section.kind]}</p>
                <p className="mt-0.5 truncate text-[12.5px] text-ink-muted">
                  {summarise(section)}
                </p>
              </div>

              {!section.isVisible && (
                <span className="rounded-pill bg-ink/10 px-2.5 py-1 text-[11px] text-ink-muted">
                  Hidden
                </span>
              )}

              <div className="flex items-center gap-1">
                <IconButton
                  label={`Move ${HOME_SECTION_LABEL[section.kind]} up`}
                  disabled={busy || !configured || i === 0}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp size={15} />
                </IconButton>
                <IconButton
                  label={`Move ${HOME_SECTION_LABEL[section.kind]} down`}
                  disabled={busy || !configured || i === sections.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown size={15} />
                </IconButton>
                <IconButton
                  label={section.isVisible ? 'Hide this section' : 'Show this section'}
                  disabled={busy || !configured}
                  onClick={() => toggle(section)}
                >
                  {section.isVisible ? <Eye size={15} /> : <EyeOff size={15} />}
                </IconButton>
                <button
                  type="button"
                  disabled={busy || !configured}
                  onClick={() => setEditing(editing === section.id ? null : section.id)}
                  className="btn-secondary btn-sm"
                >
                  {editing === section.id ? 'Close' : 'Edit'}
                </button>
                <IconButton
                  label={`Remove ${HOME_SECTION_LABEL[section.kind]}`}
                  disabled={busy || !configured}
                  onClick={() => remove(section)}
                  tone="danger"
                >
                  <Trash2 size={15} />
                </IconButton>
              </div>
            </div>

            {editing === section.id && (
              <div className="border-t border-line px-5 py-5">
                <HomeSectionForm
                  section={section}
                  onSaved={saved}
                  options={{ categories, collections }}
                />
              </div>
            )}
          </li>
        ))}
      </ol>

      {configured && (
        <div className="flex items-center gap-3 rounded-panel border border-dashed border-line px-5 py-4">
          <label className="text-[13px] text-ink-muted" htmlFor="add-kind">
            Add a section
          </label>
          <select
            id="add-kind"
            value={adding}
            onChange={(e) => setAdding(e.target.value as HomeSectionKind | '')}
            className="field w-56"
          >
            <option value="">Choose a kind…</option>
            {HOME_SECTION_KINDS.map((k) => (
              <option key={k} value={k}>
                {HOME_SECTION_LABEL[k]}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={add}
            disabled={busy || !adding}
            className="btn-secondary btn-sm inline-flex items-center gap-1.5"
          >
            <Plus size={14} /> Add
          </button>
        </div>
      )}
    </div>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  tone,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'danger';
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex h-8 w-8 items-center justify-center rounded-card border border-line transition-colors disabled:opacity-35 ${
        tone === 'danger' ? 'text-ink-muted hover:border-clay hover:text-clay' : 'text-ink-muted hover:border-ink hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

/** A one-line description of what this section is currently showing. */
function summarise(section: HomeSection): string {
  const c = section.config as Record<string, unknown>;
  switch (section.kind) {
    case 'hero':
      return [c.headlineLead, c.headlineAccent].filter(Boolean).join(' ');
    case 'category_band': {
      const tiles = (c.tiles as unknown[]) ?? [];
      return tiles.length > 0
        ? `${tiles.length} chosen categories`
        : `Busiest ${c.autoLimit} categories, chosen automatically`;
    }
    case 'promo_banner':
      return String(c.note ?? '');
    case 'product_grid': {
      const source = String(c.source ?? 'newest').replace(/_/g, ' ');
      const where = c.collectionSlug || c.categorySlug;
      return `${c.title} — ${source}${where ? `: ${where}` : ''}`;
    }
    case 'spotlight':
      return c.productSlug ? `Pinned to ${c.productSlug}` : 'The newest product';
    case 'discover': {
      const cards = (c.cards as unknown[]) ?? [];
      return cards.length > 0 ? `${cards.length} chosen collections` : 'Collections, chosen automatically';
    }
    case 'feed': {
      const images = (c.images as unknown[]) ?? [];
      return images.length > 0 ? `${images.length} photographs` : 'The bundled photographs';
    }
    case 'marquee':
      return ((c.items as string[]) ?? []).join(' · ');
    default:
      return String(c.title ?? c.headline ?? '');
  }
}
