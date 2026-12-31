import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { footerLinks } from '@/lib/site';
import { cachedStorefrontIdentity } from '@/modules/platform/storefront-identity';
import Wordmark from '@/components/chrome/Wordmark';

/**
 * Footer.
 *
 * Every link here resolves to a page that exists. The previous storefront's
 * footer carried a "Demo notes" block with a staff credential pair and four
 * policy links to pages that were never written; the rule now is that a link
 * ships when its destination does, and the policy column appears when the
 * business has written the policies — see docs/REBUILD.md.
 */
export default async function Footer() {
  const year = new Date().getFullYear();
  // The name, the sentence and the social accounts are the shop's own and
  // are edited in Settings; the column links are routes this application
  // either has or does not, which is not an operator's decision.
  const { name, wordmark, description, social } = await cachedStorefrontIdentity();

  return (
    <footer className="border-t border-line bg-black">
      <div className="shell grid gap-12 py-16 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr] lg:gap-16 lg:py-20">
        <div>
          <Wordmark text={wordmark} className="h-7 w-auto text-ink-bright" />
          <p className="mt-6 max-w-sm font-sans text-[13.5px] leading-relaxed text-ink-dim">
            {description}
          </p>
          {social.length > 0 && (
            <ul className="mt-7 flex flex-wrap gap-2.5">
              {social.map((s) => (
                <li key={s.href}>
                  <a
                    href={s.href}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center gap-1.5 rounded-full border border-line px-4 py-2 font-sans text-[12px] text-ink-dim transition-colors hover:border-line-bright hover:text-ink-bright"
                  >
                    {s.label}
                    <ArrowUpRight size={13} strokeWidth={2} />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>

        <nav aria-label="Shop">
          <h2 className="font-display text-[20px] font-bold text-ink-bright">
            Shop
          </h2>
          <ul className="mt-5 space-y-3">
            {footerLinks.shop.map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  className="font-sans text-[13.5px] text-ink-dim transition-colors hover:text-ink-bright"
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <nav aria-label="Your account">
          <h2 className="font-display text-[20px] font-bold text-ink-bright">
            Account
          </h2>
          <ul className="mt-5 space-y-3">
            {footerLinks.account.map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  className="font-sans text-[13.5px] text-ink-dim transition-colors hover:text-ink-bright"
                >
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      {/* Oversized wordmark — the reference's closing device. Decorative, so it
          is hidden from assistive tech; the real name is in the nav above. */}
      <div aria-hidden className="overflow-hidden px-4">
        <p className="select-none text-center font-display text-[18vw] font-bold leading-[0.78] tracking-[-0.02em] text-ink-bright/[0.07]">
          {wordmark}
        </p>
      </div>

      <div className="rule">
        <div className="shell flex flex-col items-center justify-between gap-2 py-6 sm:flex-row">
          <p className="font-sans text-[12px] text-ink-faint">
            © {year} {name}
          </p>
          <p className="font-sans text-[12px] text-ink-faint">All prices as shown at checkout.</p>
        </div>
      </div>
    </footer>
  );
}
