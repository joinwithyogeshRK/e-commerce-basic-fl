import Link from 'next/link';

/**
 * Placeholder for a route whose boundary exists but whose business logic has
 * not been built yet.
 *
 * It states plainly that the page is not implemented. Shipping a convincing
 * but non-functional screen is worse than shipping nothing: it hides the gap
 * from everyone reading the app, including us.
 */
export default function RouteSkeleton({
  title,
  area,
  description,
  dependsOn = [],
}: {
  title: string;
  area: 'Storefront' | 'Account' | 'Checkout' | 'Seller' | 'Admin' | 'Auth';
  description: string;
  dependsOn?: string[];
}) {
  return (
    <div className="shell py-16">
      <div className="mx-auto max-w-[680px]">
        <p className="eyebrow">{area}</p>
        <h1 className="mt-3 font-display text-[clamp(1.9rem,4vw,2.6rem)] font-semibold tracking-tight">
          {title}
        </h1>

        <div className="card mt-6 p-6">
          <span className="inline-flex items-center gap-2 rounded-full bg-clay/10 px-3 py-1 text-[11px] font-medium uppercase tracking-wide2 text-clay">
            Not implemented
          </span>
          <p className="mt-4 text-[14.5px] leading-relaxed text-ink-muted">{description}</p>

          {dependsOn.length > 0 && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-[12px] font-medium text-ink-soft">Blocked on</p>
              <ul className="mt-2 space-y-1 text-[13px] text-ink-muted">
                {dependsOn.map((d) => (
                  <li key={d}>— {d}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/" className="btn-secondary btn-sm">Back to the storefront</Link>
          <Link href="/shop" className="btn-ghost btn-sm">Shop</Link>
        </div>
      </div>
    </div>
  );
}
