'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { LogOut, Store } from 'lucide-react';

/**
 * Admin chrome. Presentation only — authorisation happens in the server
 * layout above this component, before any of it is rendered.
 *
 * The navigation is handed in rather than declared here, because the layout
 * is the only place that knows what this person may actually open. A link to
 * a page that answers 403 is not navigation, it is a dead end with a label,
 * and the previous version of this file shipped one to a route that did not
 * exist at all.
 */

export type AdminNavItem = { href: string; label: string; group: string };

export default function AdminShell({
  children,
  nav,
  identity,
  roles,
}: {
  children: React.ReactNode;
  nav: AdminNavItem[];
  /** Already masked by the layout — this component never sees a full number. */
  identity: string;
  roles: string[];
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    await fetch('/api/v1/auth/logout', { method: 'POST' });
    router.refresh();
  }

  const isActive = (href: string) =>
    href === '/admin' ? pathname === '/admin' : pathname.startsWith(href);

  return (
    <div className="min-h-screen bg-paper">
      <header className="sticky top-0 z-40 border-b border-line bg-paper/90 backdrop-blur">
        <div className="shell flex h-14 items-center justify-between gap-4">
          <Link href="/admin" className="shrink-0 font-display text-[16px] font-semibold">
            ATLASCO <span className="text-ink-muted">Admin</span>
          </Link>

          <div className="flex min-w-0 shrink items-center justify-end gap-2">
            <span className="hidden min-w-0 truncate text-[12px] text-ink-muted md:inline">
              {identity}
              {roles.length > 0 && <span className="ml-1.5">· {roles.join(', ')}</span>}
            </span>
            <Link href="/" className="btn-ghost btn-sm shrink-0">
              <Store size={14} /> Storefront
            </Link>
            <button
              onClick={signOut}
              disabled={signingOut}
              className="btn-secondary btn-sm shrink-0"
            >
              <LogOut size={14} /> {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>

        {/*
          One scrolling row at every width. The previous layout kept the links
          inline beside the brand, which overflowed its container above about
          nine items and painted them over the sign-out button.
        */}
        <nav className="border-t border-line">
          <div className="shell flex gap-1 overflow-x-auto py-2">
            {nav.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                aria-current={isActive(n.href) ? 'page' : undefined}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-[12.5px] transition-colors ${
                  isActive(n.href) ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-ink/5'
                }`}
              >
                {n.label}
              </Link>
            ))}
          </div>
        </nav>
      </header>

      <main className="shell py-8">{children}</main>
    </div>
  );
}
