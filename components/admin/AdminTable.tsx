import type { ReactNode } from 'react';

/**
 * One table, for the admin's read-only screens.
 *
 * Six screens were each going to grow their own near-identical table. This is
 * that table once: a server component, no client JavaScript, so a list of
 * brands costs nothing to render.
 *
 * Interactive screens — users, audit logs, anything with a filter bar — keep
 * their own components, because the moment a table needs state it stops being
 * this.
 */

export type Column<T> = {
  header: string;
  /** Renders one cell. Returning a string is the common case. */
  cell: (row: T) => ReactNode;
  align?: 'left' | 'right';
  /** Numbers that should line up in a column. */
  numeric?: boolean;
};

export function AdminTable<T>({
  rows,
  columns,
  empty,
  rowKey,
  minWidth = 760,
}: {
  rows: T[];
  columns: Column<T>[];
  /** What to say when there is nothing — never "no data". */
  empty: ReactNode;
  rowKey: (row: T, index: number) => string;
  minWidth?: number;
}) {
  return (
    <div className="mt-6 overflow-x-auto rounded-2xl border border-line">
      <table className="w-full text-[13px]" style={{ minWidth }}>
        <thead className="bg-surface text-left text-[11px] uppercase tracking-wide2 text-ink-muted">
          <tr>
            {columns.map((c) => (
              <th
                key={c.header}
                className={`px-4 py-3 font-medium ${c.align === 'right' ? 'text-right' : ''}`}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-4 py-16 text-center text-ink-muted">
                {empty}
              </td>
            </tr>
          )}
          {rows.map((row, i) => (
            <tr key={rowKey(row, i)} className="border-t border-line align-top hover:bg-ink/[0.02]">
              {columns.map((c) => (
                <td
                  key={c.header}
                  className={`px-4 py-3 ${c.align === 'right' ? 'text-right' : ''} ${
                    c.numeric ? 'tabular-nums' : ''
                  }`}
                >
                  {c.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The heading every admin screen opens with. */
export function AdminHeading({
  eyebrow,
  title,
  blurb,
  aside,
}: {
  eyebrow: string;
  title: string;
  blurb?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="mt-2 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
          {title}
        </h1>
        {blurb && <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-muted">{blurb}</p>}
      </div>
      {aside}
    </div>
  );
}

/** A small status chip. Tone is chosen by the caller, which knows the domain. */
export function Chip({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'good' | 'warn' | 'bad';
}) {
  const tones = {
    neutral: 'bg-ink/5 text-ink-muted',
    good: 'bg-forest/10 text-forest',
    warn: 'bg-clay/15 text-clay',
    bad: 'bg-sale/10 text-sale',
  } as const;
  return (
    <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}
