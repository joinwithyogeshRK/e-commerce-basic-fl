'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LogOut, Menu, Store, X } from 'lucide-react';

/**
 * Admin chrome. Presentation only — authorisation happens in the server
 * layout above this component, before any of it is rendered.
 *
 * The navigation is handed in rather than declared here, because the layout
 * is the only place that knows what this person may actually open. A link to
 * a page that answers 403 is not navigation, it is a dead end with a label,
 * and the previous version of this file shipped one to a route that did not
 * exist at all.
 *
 * ── Why a grouped sidebar instead of one row of pills ──────────────────────
 * Every destination used to sit in a single horizontally scrolling row:
 * fourteen links of identical weight, several of them off-screen, with no
 * clue which one you want. Reading all fourteen to find "Orders" is a cost
 * paid on every single visit.
 *
 * The same fourteen links are now stacked under the headings the layout
 * assigns them, in the order the work actually happens. Grouping is the whole
 * point: four short lists are read at a glance, one long list is not. Nothing
 * is hidden behind a disclosure — a non-technical operator should never have
 * to remember which menu something lives in — so the sidebar is always open
 * on a desktop and one tap away on a phone.
 */

export type AdminNavItem = { href: string; label: string; group: string };

/** Least to most privileged, for picking the one role worth showing. */
const ROLE_ORDER = ['customer', 'support', 'catalog_manager', 'admin', 'super_admin'];

/**
 * The part of an identity worth reading at a glance.
 *
 * An email is mostly domain, and the domain is the same for everyone here;
 * a masked phone number is already short. Both keep their full value in the
 * element's `title`.
 */
function shortIdentity(identity: string): string {
  const at = identity.indexOf('@');
  return at > 0 ? identity.slice(0, at) : identity;
}

/** Up to two letters for the avatar — initials from a name, else a prefix. */
function initialsOf(identity: string): string {
  const name = shortIdentity(identity).replace(/[^a-zA-Z0-9]+/g, ' ').trim();
  if (!name) return '?';
  const parts = name.split(' ').filter(Boolean);
  if (parts.length > 1) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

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
  const [menuOpen, setMenuOpen] = useState(false);

  // Following a link on a phone should put the menu away. Without this the
  // overlay stays up over the page it just opened, which reads as a dead tap.
  useEffect(() => setMenuOpen(false), [pathname]);

  async function signOut() {
    setSigningOut(true);
    await fetch('/api/v1/auth/logout', { method: 'POST' });
    router.refresh();
  }

  const isActive = (href: string) =>
    href === '/admin' ? pathname === '/admin' : pathname.startsWith(href);

  // Group order follows the order the layout listed them in, so the sidebar
  // reads top to bottom in the order the day does.
  const groups: { name: string; items: AdminNavItem[] }[] = [];
  for (const item of nav) {
    const existing = groups.find((g) => g.name === item.group);
    if (existing) existing.items.push(item);
    else groups.push({ name: item.group, items: [item] });
  }

  const current = nav.find((n) => isActive(n.href));

  /*
   * One role, not all of them.
   *
   * Every staff account also holds `customer`, so listing every role spends
   * the most space on the least information. The privileged one is the one
   * that explains what this person can do.
   */
  const topRole =
    [...roles].sort(
      (a, b) => ROLE_ORDER.indexOf(b) - ROLE_ORDER.indexOf(a)
    )[0] ?? null;

  const sidebar = (
    <nav aria-label="Admin sections" className="flex flex-col gap-6 pb-10">
      {groups.map((group) => (
        <div key={group.name}>
          <h2 className="px-3 pb-1.5 font-sans text-[11px] uppercase tracking-[0.12em] text-ink-muted">
            {group.name}
          </h2>
          <ul className="flex flex-col gap-0.5">
            {group.items.map((n) => (
              <li key={n.href}>
                <Link
                  href={n.href}
                  aria-current={isActive(n.href) ? 'page' : undefined}
                  className={`block rounded-card px-3 py-2 font-sans text-[13.5px] transition-colors ${
                    isActive(n.href)
                      ? 'bg-ink font-medium text-paper'
                      : 'text-ink-soft hover:bg-ink/5 hover:text-ink-bright'
                  }`}
                >
                  {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-paper">
      <header className="sticky top-0 z-40 border-b border-line bg-paper/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1400px] items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-expanded={menuOpen}
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              className="btn-ghost btn-sm shrink-0 lg:hidden"
            >
              {menuOpen ? <X size={16} /> : <Menu size={16} />}
            </button>
            <Link href="/admin" className="shrink-0 font-display text-[16px] font-semibold">
              ATLASCO <span className="text-ink-muted">Admin</span>
            </Link>
            {/* On a phone the sidebar is hidden, so the header says where you are. */}
            {current && (
              <span className="min-w-0 truncate font-sans text-[13px] text-ink-muted lg:hidden">
                / {current.label}
              </span>
            )}
          </div>

          <div className="flex min-w-0 shrink items-center justify-end gap-2">
            {/*
              Who is signed in, as a badge rather than a sentence.

              It used to print the whole identity and every role inline —
              "joinwithyogesh17@gmail.com · customer, super_admin" — which is
              fifty characters of the least useful text on the page, sitting
              where the eye lands first and crowding the two controls that
              actually do something. An operator knows who they are; what
              they occasionally need is confirmation, which a hover gives.
            */}
            <span
              title={roles.length > 0 ? `${identity} · ${roles.join(', ')}` : identity}
              className="hidden min-w-0 items-center gap-2 pr-1 md:flex"
            >
              <span
                aria-hidden
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ink/10 font-sans text-[11px] font-semibold uppercase text-ink-bright"
              >
                {initialsOf(identity)}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-[12.5px] leading-tight text-ink">
                  {shortIdentity(identity)}
                </span>
                {topRole && (
                  <span className="block text-[10.5px] uppercase tracking-label text-ink-faint">
                    {topRole.replace(/_/g, ' ')}
                  </span>
                )}
              </span>
            </span>
            <Link href="/" className="btn-ghost btn-sm shrink-0">
              <Store size={14} /> <span className="hidden sm:inline">Storefront</span>
            </Link>
            <button
              onClick={signOut}
              disabled={signingOut}
              className="btn-secondary btn-sm shrink-0"
            >
              <LogOut size={14} />{' '}
              <span className="hidden sm:inline">{signingOut ? 'Signing out…' : 'Sign out'}</span>
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1400px] gap-8 px-4 sm:px-6">
        {/* Desktop: always visible, sticky under the header. */}
        <aside className="hidden w-52 shrink-0 pt-7 lg:block">
          <div className="sticky top-[4.5rem]">{sidebar}</div>
        </aside>

        {/* Phone and tablet: the same list, over the page, dismissed on choice. */}
        {menuOpen && (
          <>
            <button
              type="button"
              aria-label="Close menu"
              onClick={() => setMenuOpen(false)}
              className="fixed inset-0 top-14 z-30 bg-ink/40 lg:hidden"
            />
            <div className="fixed inset-y-14 left-0 z-40 w-64 overflow-y-auto border-r border-line bg-paper px-3 pt-5 lg:hidden">
              {sidebar}
            </div>
          </>
        )}

        <main className="min-w-0 flex-1 py-7">{children}</main>
      </div>
    </div>
  );
}
