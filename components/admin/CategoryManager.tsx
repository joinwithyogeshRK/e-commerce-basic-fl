'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from '@/lib/api';

/**
 * The category tree, as something an operator can change.
 *
 * ── Why this screen existed read-only ──────────────────────────────────────
 * The create, rename and delete endpoints have been there all along; only
 * the controls were missing. An admin could see the tree and could not
 * touch it, which meant adding a category was a database task.
 *
 * ── Why delete asks first and says what it will do ─────────────────────────
 * Deleting a category is not reversible from this screen, and the server
 * refuses one that still holds products rather than orphaning them. The
 * confirmation names the category so a misclick on a dense tree is caught
 * before the request, and the server's refusal is shown verbatim rather
 * than flattened into "could not delete".
 *
 * ── Why the page reloads rather than patching rows ─────────────────────────
 * A category's `path` and `depth` are derived server-side from its parent,
 * so after a create or a move the whole tree can shift. Re-reading is the
 * only way to show the truth; patching one row in place would show a tree
 * that no longer matches the database.
 */

export type CategoryRow = {
  id: string;
  name: string;
  slug: string;
  path: string;
  depth: number;
  position: number;
  isActive: boolean;
  productCount: number;
};

export default function CategoryManager({ rows }: { rows: CategoryRow[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newParent, setNewParent] = useState('');

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const create = () =>
    run(async () => {
      await api.post('/admin/categories', {
        name: newName.trim(),
        parentId: newParent || null,
      });
      setNewName('');
      setNewParent('');
      setAdding(false);
    });

  const rename = (row: CategoryRow) =>
    run(async () => {
      await api.patch(`/admin/categories/${row.id}`, { name: draftName.trim() });
      setEditing(null);
    });

  const setActive = (row: CategoryRow, isActive: boolean) =>
    run(async () => {
      await api.patch(`/admin/categories/${row.id}`, { isActive });
    });

  const remove = (row: CategoryRow) => {
    const held =
      row.productCount > 0
        ? `\n\nIt currently holds ${row.productCount} product${row.productCount === 1 ? '' : 's'}, and the server will refuse while that is true.`
        : '';
    if (!window.confirm(`Delete "${row.name}"?${held}`)) return;
    return run(async () => {
      await api.del(`/admin/categories/${row.id}`);
    });
  };

  return (
    <div className="mt-6 space-y-4">
      {error && (
        <p role="alert" className="rounded-card border border-clay/40 bg-clay/5 px-4 py-3 text-[13px] text-clay">
          {error}
        </p>
      )}

      <div className="overflow-hidden rounded-panel border border-line">
        <table className="w-full">
          <thead>
            <tr className="border-b border-line bg-surface text-left">
              <th className="px-5 py-3 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Category</th>
              <th className="px-5 py-3 text-[11px] font-medium uppercase tracking-wide text-ink-muted">Path</th>
              <th className="px-5 py-3 text-right text-[11px] font-medium uppercase tracking-wide text-ink-muted">Products</th>
              <th className="px-5 py-3 text-right text-[11px] font-medium uppercase tracking-wide text-ink-muted">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-line last:border-0">
                <td className="px-5 py-3">
                  <span style={{ paddingLeft: row.depth * 18 }} className="inline-flex items-center gap-2">
                    {row.depth > 0 && <span className="text-ink-muted">└</span>}
                    {editing === row.id ? (
                      <input
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') rename(row);
                          if (e.key === 'Escape') setEditing(null);
                        }}
                        aria-label={`New name for ${row.name}`}
                        autoFocus
                        className="field w-56 py-1"
                      />
                    ) : (
                      <span className={`font-medium ${row.isActive ? '' : 'text-ink-muted line-through'}`}>
                        {row.name}
                      </span>
                    )}
                  </span>
                </td>
                <td className="px-5 py-3 font-mono text-[12px] text-ink-muted">{row.path}</td>
                <td className="px-5 py-3 text-right tabular-nums">
                  {row.productCount === 0 ? <span className="text-ink-muted">—</span> : row.productCount}
                </td>
                <td className="px-5 py-3">
                  <div className="flex items-center justify-end gap-1">
                    {editing === row.id ? (
                      <>
                        <Act label={`Save ${row.name}`} onClick={() => rename(row)} disabled={busy || !draftName.trim()}>
                          <Check size={14} />
                        </Act>
                        <Act label="Cancel rename" onClick={() => setEditing(null)} disabled={busy}>
                          <X size={14} />
                        </Act>
                      </>
                    ) : (
                      <>
                        <Act
                          label={`Rename ${row.name}`}
                          onClick={() => {
                            setDraftName(row.name);
                            setEditing(row.id);
                          }}
                          disabled={busy}
                        >
                          <Pencil size={14} />
                        </Act>
                        <button
                          type="button"
                          onClick={() => setActive(row, !row.isActive)}
                          disabled={busy}
                          className="rounded-card border border-line px-2.5 py-1 text-[11.5px] text-ink-muted transition-colors hover:border-ink hover:text-ink disabled:opacity-40"
                        >
                          {row.isActive ? 'Hide' : 'Show'}
                        </button>
                        <Act label={`Delete ${row.name}`} onClick={() => remove(row)} disabled={busy} tone="danger">
                          <Trash2 size={14} />
                        </Act>
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {adding ? (
        <div className="flex flex-wrap items-end gap-3 rounded-panel border border-line bg-surface p-5">
          {/* Explicit labels rather than relying on the visible word alone:
              "Name" on its own collides with every row's "Rename X" control
              for anything matching by accessible name — a screen reader hits
              the same ambiguity a test does. */}
          <label className="block">
            <span className="label">Name</span>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Men Compression"
              aria-label="New category name"
              autoFocus
              className="field mt-1.5 w-60"
            />
          </label>
          <label className="block">
            <span className="label">Inside</span>
            <select
              value={newParent}
              onChange={(e) => setNewParent(e.target.value)}
              aria-label="Parent category"
              className="field mt-1.5 w-60"
            >
              <option value="">Top level</option>
              {rows.map((r) => (
                <option key={r.id} value={r.id}>
                  {'— '.repeat(r.depth)}
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={create} disabled={busy || !newName.trim()} className="btn-primary btn-sm">
            {busy ? 'Creating…' : 'Create category'}
          </button>
          <button type="button" onClick={() => setAdding(false)} disabled={busy} className="btn-secondary btn-sm">
            Cancel
          </button>
          <p className="w-full text-[12px] text-ink-muted">
            The slug is derived from the name, and the path from where you file it.
          </p>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="btn-secondary btn-sm inline-flex items-center gap-1.5"
        >
          <Plus size={14} /> Add a category
        </button>
      )}
    </div>
  );
}

function Act({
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
      className={`flex h-7 w-7 items-center justify-center rounded-card border border-line text-ink-muted transition-colors disabled:opacity-35 ${
        tone === 'danger' ? 'hover:border-clay hover:text-clay' : 'hover:border-ink hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}
