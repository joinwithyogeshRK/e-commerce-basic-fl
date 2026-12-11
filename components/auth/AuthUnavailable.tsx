import Link from 'next/link';

/**
 * Honest degradation when the platform database is not configured.
 *
 * Authentication is stateful and database-backed. Rendering a sign-in form
 * that cannot possibly succeed would waste the visitor's time and hide the
 * misconfiguration from whoever deployed it.
 */
export default function AuthUnavailable() {
  return (
    <div className="shell flex min-h-[70vh] flex-col items-center justify-center gap-4 py-16 text-center">
      <p className="eyebrow">Authentication</p>
      <h1 className="font-display text-[28px] font-semibold">Sign-in is not configured</h1>
      <p className="max-w-[480px] text-[14px] leading-relaxed text-ink-muted">
        Phone authentication requires the platform database. Set{' '}
        <code className="rounded bg-ink/5 px-1 py-0.5 font-mono text-[12.5px]">DATABASE_URL</code>{' '}
        and{' '}
        <code className="rounded bg-ink/5 px-1 py-0.5 font-mono text-[12.5px]">AUTH_SECRET</code>,
        then run{' '}
        <code className="rounded bg-ink/5 px-1 py-0.5 font-mono text-[12.5px]">
          npm run db:migrate &amp;&amp; npm run db:seed
        </code>
        .
      </p>
      <Link href="/" className="btn-secondary mt-2">Back to the storefront</Link>
    </div>
  );
}
