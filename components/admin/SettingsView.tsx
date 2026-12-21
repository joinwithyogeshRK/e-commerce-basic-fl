import { AlertTriangle, Check, Minus } from 'lucide-react';

/**
 * What this deployment is actually configured to do.
 *
 * A server component, and read-only — these are environment variables, set on
 * the deployment and auditable in version control beside the release that
 * applied them. Its job is to be honest rather than powerful: it shows what
 * is set, what is missing, and the exact variable name to set next.
 *
 * Shipping and tax used to be listed here too, under the argument that a form
 * would let one person change a tax rate on a Friday afternoon with no record
 * of it but a database row. They now have a form, above this view, because
 * the objection was really about the missing record rather than the form —
 * every save writes an audit entry naming the actor and the previous values.
 * The rest of this page stays read-only: a key secret has no safe form.
 */

export type SettingState = 'ok' | 'missing' | 'neutral';

export type SettingRow = {
  label: string;
  value: string;
  state: SettingState;
  /** The environment variable behind it, if there is one. */
  variable?: string;
  note?: string;
};

export type SettingGroup = {
  title: string;
  blurb: string;
  rows: SettingRow[];
  /** What is still needed before this area works at all. */
  missing: string[];
};

function StateIcon({ state }: { state: SettingState }) {
  if (state === 'ok') return <Check size={15} className="mt-0.5 shrink-0 text-forest" />;
  if (state === 'missing') return <AlertTriangle size={15} className="mt-0.5 shrink-0 text-clay" />;
  return <Minus size={15} className="mt-0.5 shrink-0 text-ink-muted" />;
}

export default function SettingsView({ groups }: { groups: SettingGroup[] }) {
  const blocked = groups.filter((g) => g.missing.length > 0);

  return (
    <>
      <div>
        <p className="eyebrow">Configuration</p>
        <h1 className="mt-2 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
          Settings
        </h1>
        <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-ink-muted">
          Read-only. These come from the deployment environment, so changing one is a
          deploy with a commit behind it rather than an edit someone made here. That is
          the point: a shipping charge or a tax rate should be traceable to a decision.
        </p>
      </div>

      {blocked.length > 0 && (
        <div className="mt-6 flex items-start gap-3 rounded-2xl border border-clay/40 bg-clay/5 px-4 py-3.5">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-clay" />
          <div className="text-[13px]">
            <p className="font-medium">
              {blocked.length} area{blocked.length === 1 ? '' : 's'} not fully configured.
            </p>
            <p className="mt-1 text-ink-muted">
              Each one below names the exact variable to set. Nothing is guessed or
              defaulted in the meantime — the affected feature stays off.
            </p>
          </div>
        </div>
      )}

      <div className="mt-7 grid gap-5 lg:grid-cols-2">
        {groups.map((g) => (
          <section key={g.title} className="rounded-2xl border border-line p-5">
            <h2 className="text-[15px] font-medium">{g.title}</h2>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-muted">{g.blurb}</p>

            <dl className="mt-4 space-y-3">
              {g.rows.map((r) => (
                <div key={r.label} className="flex items-start gap-2.5">
                  <StateIcon state={r.state} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <dt className="text-[13px]">{r.label}</dt>
                      <dd className="text-[13px] font-medium tabular-nums">{r.value}</dd>
                    </div>
                    {r.variable && (
                      <p className="mt-0.5 font-mono text-[11px] text-ink-muted">{r.variable}</p>
                    )}
                    {r.note && <p className="mt-1 text-[12px] text-ink-muted">{r.note}</p>}
                  </div>
                </div>
              ))}
            </dl>

            {g.missing.length > 0 && (
              <ul className="mt-4 space-y-1.5 border-t border-line pt-4">
                {g.missing.map((m) => (
                  <li key={m} className="text-[12.5px] leading-relaxed text-clay">
                    — {m}
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
