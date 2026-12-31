'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { useMisc } from '@/lib/toast';
import type { StorefrontIdentity } from '@/modules/platform/storefront-identity';

/**
 * The shop's name, tagline and the lines that scroll across the top.
 *
 * ── Why these fields and not a page builder ────────────────────────────────
 * Because these are the six pieces of text that were previously impossible
 * to change without a developer, and each one appears in a specific,
 * explainable place. Every field below says where it shows up, so an
 * operator can predict the effect of editing it before pressing save —
 * which is the difference between a settings screen and a guessing game.
 */

export default function StorefrontIdentityForm({
  initial,
  defaults,
  customised,
}: {
  initial: StorefrontIdentity;
  defaults: StorefrontIdentity;
  /** False while the shop is still showing the text it shipped with. */
  customised: boolean;
}) {
  const router = useRouter();
  const { toast } = useMisc();
  const [, startTransition] = useTransition();

  const [draft, setDraft] = useState<StorefrontIdentity>(initial);
  const [saving, setSaving] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);

  const set = <K extends keyof StorefrontIdentity>(key: K, value: StorefrontIdentity[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));

  async function save() {
    setIssues([]);
    setSaving(true);
    try {
      // Empty rows are the normal consequence of adding a line and changing
      // your mind, not something to make somebody tidy up by hand.
      const cleaned: StorefrontIdentity = {
        ...draft,
        announcements: draft.announcements.map((a) => a.trim()).filter(Boolean),
        social: draft.social
          .map((s) => ({ label: s.label.trim(), href: s.href.trim() }))
          .filter((s) => s.label && s.href),
      };
      await api.put('/admin/settings/storefront', cleaned);
      setDraft(cleaned);
      toast('Storefront updated.');
      startTransition(() => router.refresh());
    } catch (error) {
      if (error instanceof ApiError) {
        const details = error.details as { issues?: { path: string; message: string }[] } | null;
        setIssues(
          Array.isArray(details?.issues)
            ? details.issues.map((i) => `${i.path}: ${i.message}`)
            : [error.message]
        );
      } else {
        setIssues(['Could not save. Nothing was changed.']);
      }
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    if (!window.confirm('Put the shop back to the wording it was built with?')) return;
    setSaving(true);
    try {
      const result = await api.del<{ identity: StorefrontIdentity }>('/admin/settings/storefront');
      setDraft(result.identity);
      toast('Put back to the original wording.');
      startTransition(() => router.refresh());
    } catch (error) {
      setIssues([error instanceof ApiError ? error.message : 'Could not reset.']);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-surface p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-medium">Shop name and wording</h2>
          <p className="mt-1 max-w-[62ch] text-[12.5px] text-ink-muted">
            The words customers see on every page. Saving takes effect on the shop
            straight away.
          </p>
        </div>
        {customised && (
          <button onClick={reset} disabled={saving} className="btn-secondary btn-sm">
            <RotateCcw size={13} /> Original wording
          </button>
        )}
      </div>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <Field
          label="Shop name"
          hint="The browser tab, the footer, and anywhere the shop names itself."
          value={draft.name}
          onChange={(v) => set('name', v)}
        />
        <Field
          label="Logo text"
          hint="The letters drawn in the logo. Usually the same as the name."
          value={draft.wordmark}
          onChange={(v) => set('wordmark', v)}
        />
      </div>

      <div className="mt-4 grid gap-4">
        <Field
          label="Tagline"
          hint="One line. Shows across the top of the page when there are no announcements below."
          value={draft.tagline}
          onChange={(v) => set('tagline', v)}
        />
        <Field
          label="What the shop sells"
          hint="One or two sentences. Used by Google and shown under the logo in the footer."
          value={draft.description}
          multiline
          onChange={(v) => set('description', v)}
        />
      </div>

      {/* ---- announcements ---- */}
      <div className="mt-7">
        <p className="text-[13px] font-medium">Announcement lines</p>
        <p className="mt-1 text-[12.5px] text-ink-muted">
          These take turns across the very top of every page, changing every few seconds.
          Leave them all empty to show the tagline instead.
        </p>

        <ul className="mt-3 space-y-2">
          {draft.announcements.map((line, index) => (
            <li key={index} className="flex items-center gap-2">
              <input
                value={line}
                onChange={(e) => {
                  const next = [...draft.announcements];
                  next[index] = e.target.value;
                  set('announcements', next);
                }}
                placeholder="Free alterations on every jacket"
                aria-label={`Announcement ${index + 1}`}
                className="flex-1 rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
              />
              <button
                onClick={() =>
                  set(
                    'announcements',
                    draft.announcements.filter((_, i) => i !== index)
                  )
                }
                className="rounded-full p-2 text-ink-muted hover:bg-sale/10 hover:text-sale"
                aria-label={`Remove announcement ${index + 1}`}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>

        {draft.announcements.length < 6 && (
          <button
            onClick={() => set('announcements', [...draft.announcements, ''])}
            className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-ink-muted hover:text-ink"
          >
            <Plus size={13} /> Add a line
          </button>
        )}
      </div>

      {/* ---- social ---- */}
      <div className="mt-7">
        <p className="text-[13px] font-medium">Social accounts</p>
        <p className="mt-1 text-[12.5px] text-ink-muted">
          Shown in the footer. An account appears on the shop exactly when it is listed
          here, so there are never links that go nowhere.
        </p>

        <ul className="mt-3 space-y-2">
          {draft.social.map((link, index) => (
            <li key={index} className="flex flex-wrap items-center gap-2">
              <input
                value={link.label}
                onChange={(e) => {
                  const next = [...draft.social];
                  next[index] = { ...next[index], label: e.target.value };
                  set('social', next);
                }}
                placeholder="Instagram"
                aria-label={`Account ${index + 1} name`}
                className="w-[160px] rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
              />
              <input
                value={link.href}
                onChange={(e) => {
                  const next = [...draft.social];
                  next[index] = { ...next[index], href: e.target.value };
                  set('social', next);
                }}
                placeholder="https://instagram.com/yourshop"
                aria-label={`Account ${index + 1} address`}
                className="min-w-[240px] flex-1 rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest"
              />
              <button
                onClick={() => set('social', draft.social.filter((_, i) => i !== index))}
                className="rounded-full p-2 text-ink-muted hover:bg-sale/10 hover:text-sale"
                aria-label={`Remove account ${index + 1}`}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>

        {draft.social.length < 8 && (
          <button
            onClick={() => set('social', [...draft.social, { label: '', href: '' }])}
            className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-ink-muted hover:text-ink"
          >
            <Plus size={13} /> Add an account
          </button>
        )}
      </div>

      {issues.length > 0 && (
        <ul className="mt-5 space-y-1 rounded-xl border border-sale/30 bg-sale/5 p-3.5 text-[12.5px] text-sale">
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}

      <div className="mt-6 flex flex-wrap items-center gap-2.5">
        <button onClick={save} disabled={saving} className="btn-primary">
          {saving ? 'Saving…' : 'Save wording'}
        </button>
        <button
          onClick={() => {
            setDraft(initial);
            setIssues([]);
          }}
          disabled={saving}
          className="btn-secondary"
        >
          Undo my changes
        </button>
        {!customised && (
          <p className="text-[12.5px] text-ink-muted">
            Nothing saved yet — the shop is showing the wording it was built with.
          </p>
        )}
      </div>

      {/* The defaults stay visible, so "what did it used to say" never needs
          a developer either. */}
      <details className="mt-5">
        <summary className="cursor-pointer text-[12.5px] text-ink-muted hover:text-ink">
          What it was built with
        </summary>
        <dl className="mt-3 space-y-1.5 text-[12.5px] text-ink-muted">
          <Row term="Shop name" value={defaults.name} />
          <Row term="Logo text" value={defaults.wordmark} />
          <Row term="Tagline" value={defaults.tagline} />
          <Row term="Description" value={defaults.description} />
          <Row
            term="Announcements"
            value={defaults.announcements.join(' · ') || 'None'}
          />
          <Row
            term="Social"
            value={defaults.social.map((s) => s.label).join(', ') || 'None'}
          />
        </dl>
      </details>
    </section>
  );
}

function Row({ term, value }: { term: string; value: string }) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="min-w-[110px] text-ink-faint">{term}</dt>
      <dd className="flex-1">{value}</dd>
    </div>
  );
}

function Field({
  label,
  hint,
  value,
  onChange,
  multiline = false,
}: {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
}) {
  const shared =
    'mt-1.5 w-full rounded-xl border border-line bg-paper px-3.5 py-2.5 text-[13.5px] outline-none focus:border-forest';
  return (
    <label className="block">
      <span className="text-[13px] font-medium">{label}</span>
      {multiline ? (
        <textarea rows={2} value={value} onChange={(e) => onChange(e.target.value)} className={shared} />
      ) : (
        <input value={value} onChange={(e) => onChange(e.target.value)} className={shared} />
      )}
      <span className="mt-1 block text-[12px] text-ink-muted">{hint}</span>
    </label>
  );
}
