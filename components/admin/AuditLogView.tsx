'use client';

import { Fragment, useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown, Search, ShieldCheck } from 'lucide-react';

/**
 * The audit trail.
 *
 * Read-only on purpose — there is no edit control here and no delete, because
 * a trail an administrator can rewrite cannot answer the question it exists
 * for. The `changes` diff is collapsed by default: it is the useful part when
 * you are investigating one row and pure noise across fifty.
 *
 * ── Why the diff is its own row ────────────────────────────────────────────
 * It used to live inside the last cell of the entry's own row. A `<pre>` of
 * JSON is wide, so that cell became wide, so the table outgrew its
 * container and the diff hung off the right-hand edge of the screen — half
 * readable, with the other five columns stretched into a tall band of empty
 * space beside it. A cell cannot be wider than its column without doing
 * that to every column.
 *
 * An expanded entry now adds a second row spanning the whole table, which
 * is the one place a wide thing can go in a table without distorting it.
 */

export type AuditLogRow = {
  id: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  changes: Record<string, unknown> | null;
  actorRole: string | null;
  actorPhone: string | null;
  ip: string | null;
  correlationId: string | null;
  createdAt: string;
};

export default function AuditLogView({
  rows,
  pagination,
  filters,
  facets,
  coverage,
}: {
  rows: AuditLogRow[];
  pagination: { page: number; pages: number; total: number };
  filters: { q: string; action: string; resourceType: string };
  facets: { actions: { value: string; n: number }[]; resources: { value: string; n: number }[] };
  coverage: { total: number; oldest: string | null; newest: string | null };
}) {
  const router = useRouter();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(filters.q);
  const [open, setOpen] = useState<string | null>(null);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (!value) next.delete(key);
    else next.set(key, value);
    if (key !== 'page') next.delete('page');
    startTransition(() => router.push(`/admin/audit-logs?${next.toString()}`));
  };

  const when = (iso: string) =>
    new Date(iso).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Security</p>
          <h1 className="mt-2 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
            Audit logs
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {pagination.total.toLocaleString('en-IN')} matching
            {coverage.oldest && (
              <> · trail begins {when(coverage.oldest)}</>
            )}
          </p>
        </div>
        <p className="flex items-center gap-2 rounded-full border border-line px-3.5 py-2 text-[12px] text-ink-muted">
          <ShieldCheck size={14} /> Append only — entries cannot be edited or removed here
        </p>
      </div>

      <div className="mt-7 flex flex-wrap items-center gap-2.5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setParam('q', search || null);
          }}
          className="relative"
        >
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Action, resource or correlation id"
            className="w-[290px] rounded-full border border-line bg-surface py-2.5 pl-10 pr-4 text-[13px] outline-none focus:border-forest"
          />
        </form>

        <select
          aria-label="Action"
          value={filters.action}
          onChange={(e) => setParam('action', e.target.value || null)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          <option value="">All actions</option>
          {facets.actions.map((a) => (
            <option key={a.value} value={a.value}>{a.value} ({a.n})</option>
          ))}
        </select>

        <select
          aria-label="Resource type"
          value={filters.resourceType}
          onChange={(e) => setParam('resourceType', e.target.value || null)}
          className="rounded-full border border-line bg-surface px-4 py-2 text-[13px] outline-none focus:border-forest"
        >
          <option value="">All resources</option>
          {facets.resources.map((r) => (
            <option key={r.value} value={r.value}>{r.value} ({r.n})</option>
          ))}
        </select>
      </div>

      <div className={`mt-6 overflow-x-auto rounded-2xl border border-line ${pending ? 'opacity-60' : ''}`}>
        <table className="w-full min-w-[880px] text-[13px]">
          <thead className="bg-surface text-left text-[11px] uppercase tracking-wide2 text-ink-muted">
            <tr>
              <th className="px-4 py-3 font-medium">When</th>
              <th className="px-4 py-3 font-medium">Action</th>
              <th className="px-4 py-3 font-medium">Resource</th>
              <th className="px-4 py-3 font-medium">Actor</th>
              <th className="px-4 py-3 font-medium">Origin</th>
              <th className="px-4 py-3 font-medium" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-16 text-center text-ink-muted">
                  {coverage.total === 0
                    ? 'Nothing has been recorded yet. Entries appear here the first time someone changes the catalogue, stock or an order.'
                    : 'No entries match those filters.'}
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const expanded = open === r.id;
              const hasChanges = Boolean(r.changes && Object.keys(r.changes).length > 0);
              return (
                <Fragment key={r.id}>
                <tr className="border-t border-line align-top hover:bg-ink/[0.02]">
                  <td className="whitespace-nowrap px-4 py-3 text-ink-muted">{when(r.createdAt)}</td>
                  <td className="px-4 py-3 font-medium">{r.action}</td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <span className="capitalize">{r.resourceType.replace(/_/g, ' ')}</span>
                    {r.resourceId && (
                      // The LAST eight characters. Ids are UUIDv7, so they
                      // share a timestamp prefix — truncating from the front
                      // rendered every row on this page as "01a27862".
                      <span
                        className="ml-2 font-mono text-[11.5px] text-ink-muted"
                        title={r.resourceId}
                      >
                        …{r.resourceId.slice(-8)}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {r.actorPhone ?? <span className="text-ink-muted">system</span>}
                    {/* Only beside a person. A role chip next to "system" read
                        as though the system held that role. */}
                    {r.actorPhone && r.actorRole && (
                      <span className="ml-2 rounded-full bg-ink/5 px-2 py-0.5 text-[11px] text-ink-muted">
                        {r.actorRole}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-[11.5px] text-ink-muted">
                    {r.ip ?? '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    {hasChanges ? (
                      <button
                        type="button"
                        onClick={() => setOpen(expanded ? null : r.id)}
                        aria-expanded={expanded}
                        className="inline-flex items-center gap-1 text-[12px] text-ink-muted hover:text-ink"
                      >
                        {expanded ? 'Hide' : 'Changes'}
                        <ChevronDown
                          size={13}
                          className={expanded ? 'rotate-180 transition' : 'transition'}
                        />
                      </button>
                    ) : (
                      <span className="text-[12px] text-ink-muted">—</span>
                    )}
                  </td>
                </tr>

                {expanded && hasChanges && (
                  <tr className="border-t border-line-soft bg-ink/[0.02]">
                    <td colSpan={6} className="px-4 pb-4 pt-0">
                      {r.correlationId && (
                        <p className="pb-2 font-sans text-[11.5px] text-ink-muted">
                          Correlation id{' '}
                          <span className="font-mono text-ink">{r.correlationId}</span>
                        </p>
                      )}
                      {/* `pre-wrap` and `break-all`: a diff can hold a long
                          description or a URL, and a horizontal scrollbar
                          inside an already-scrolling table is a thing nobody
                          finds. */}
                      <pre className="max-h-[22rem] overflow-y-auto whitespace-pre-wrap break-all rounded-xl bg-ink/[0.04] p-4 text-left font-mono text-[11.5px] leading-relaxed text-ink">
                        {JSON.stringify(r.changes, null, 2)}
                      </pre>
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {pagination.pages > 1 && (
        <div className="mt-5 flex items-center justify-between text-[13px] text-ink-muted">
          <span>Page {pagination.page} of {pagination.pages}</span>
          <div className="flex gap-2">
            <button
              disabled={pagination.page <= 1}
              onClick={() => setParam('page', String(pagination.page - 1))}
              className="btn-secondary btn-sm"
            >
              Previous
            </button>
            <button
              disabled={pagination.page >= pagination.pages}
              onClick={() => setParam('page', String(pagination.page + 1))}
              className="btn-secondary btn-sm"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </>
  );
}
