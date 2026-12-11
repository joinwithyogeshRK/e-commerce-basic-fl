'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  BadgeCheck,
  FolderTree,
  LayoutDashboard,
  LogOut,
  Mail,
  Package,
  ScrollText,
  ShoppingCart,
  Store,
  Users,
} from 'lucide-react';

/**
 * Admin chrome. Presentation only — authorisation happens in the server
 * layout above this component, before any of it is rendered.
 */

const nav = [
  { href: '/admin', label: 'Overview', icon: LayoutDashboard },
  { href: '/admin/products', label: 'Products', icon: Package },
  { href: '/admin/orders', label: 'Orders', icon: ShoppingCart },
  { href: '/admin/users', label: 'Users', icon: Users },
  { href: '/admin/sellers', label: 'Sellers', icon: BadgeCheck },
  { href: '/admin/categories', label: 'Categories', icon: FolderTree },
  { href: '/admin/audit-logs', label: 'Audit', icon: ScrollText },
  { href: '/admin/emails', label: 'Outbox', icon: Mail },
];

export default function AdminShell({
  children,
  identity,
  roles,
}: {
  children: React.ReactNode;
  /** Phone in E.164 — the authentication identity for this account. */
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

  return (
    <div className="min-h-screen bg-paper">
      <header className="sticky top-0 z-40 border-b border-line bg-paper/90 backdrop-blur">
        <div className="shell flex h-16 items-center justify-between gap-6">
          <div className="flex min-w-0 items-center gap-8">
            <Link href="/admin" className="shrink-0 font-display text-[17px] font-semibold">
              Atlas &amp; Oak <span className="text-ink-muted">Admin</span>
            </Link>
            <nav className="hidden items-center gap-1 lg:flex">
              {nav.map((n) => {
                const active =
                  n.href === '/admin' ? pathname === '/admin' : pathname.startsWith(n.href);
                return (
                  <Link
                    key={n.href}
                    href={n.href}
                    className={`flex items-center gap-2 rounded-full px-3 py-2 text-[12.5px] transition-colors ${
                      active ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-ink/5'
                    }`}
                  >
                    <n.icon size={14} /> {n.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <span className="hidden text-[12px] text-ink-muted xl:inline">
              {identity} · {roles.join(', ')}
            </span>
            <Link href="/" className="btn-ghost btn-sm">
              <Store size={14} /> Storefront
            </Link>
            <button onClick={signOut} disabled={signingOut} className="btn-secondary btn-sm">
              <LogOut size={14} /> {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>

        <nav className="shell flex gap-1 overflow-x-auto border-t border-line py-2 lg:hidden">
          {nav.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              className="whitespace-nowrap rounded-full px-3 py-1.5 text-[12.5px] text-ink-soft hover:bg-ink/5"
            >
              {n.label}
            </Link>
          ))}
        </nav>
      </header>

      <main className="shell py-8">{children}</main>
    </div>
  );
}
