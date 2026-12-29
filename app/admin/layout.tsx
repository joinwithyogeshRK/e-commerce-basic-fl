import Link from 'next/link';
import AdminShell, { type AdminNavItem } from '@/components/admin/AdminShell';
import AdminSignIn from '@/components/admin/AdminSignIn';
import { getPrincipal, isDatabaseConfigured } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { verifyRbacIntegrityOnce } from '@/core/security/rbac-sync';

/**
 * Admin authorisation boundary — a Server Component.
 *
 * This replaces a client-side gate that compared a credential pair imported
 * from `lib/seed.ts`. That pair was bundled into the browser and the gate was
 * bypassable by writing one localStorage key, so it was not a security control
 * at all. Authorisation now happens on the server, before any admin markup is
 * produced, and is driven by the database RBAC tables.
 *
 * The admin screens underneath are unchanged.
 */

export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  if (!isDatabaseConfigured()) return <DatabaseNotConfigured />;

  // Once per server process: reports any divergence between the code-defined
  // role permissions and the grants this database actually holds.
  verifyRbacIntegrityOnce();

  const principal = await getPrincipal();
  if (!principal) return <AdminSignIn />;

  // Any admin-surface permission grants entry; individual pages still assert
  // the specific permission they need.
  const adminSurface = [
    PERMISSIONS.ORDER_READ_ANY,
    PERMISSIONS.PRODUCT_WRITE,
    PERMISSIONS.USER_READ_ANY,
    PERMISSIONS.REPORT_READ,
  ];
  if (!adminSurface.some((p) => principal.permissions.has(p))) {
    return <AdminSignIn reason="forbidden" />;
  }

  return (
    <AdminShell
      nav={navFor(principal.permissions)}
      identity={maskIdentity(principal.phoneE164 ?? principal.email ?? 'signed in')}
      roles={principal.roles}
    >
      {children}
    </AdminShell>
  );
}

/**
 * Every admin destination, with the permission that actually opens it.
 *
 * Kept beside the layout so the nav and the guard cannot drift: a page that
 * gains a stricter `requirePermissionPage` and is not updated here starts
 * offering a link that 403s, which is the bug this table exists to prevent.
 */
const DESTINATIONS: (AdminNavItem & { permission: string })[] = [
  { href: '/admin', label: 'Overview', group: 'Operations', permission: PERMISSIONS.ORDER_READ_ANY },
  { href: '/admin/orders', label: 'Orders', group: 'Operations', permission: PERMISSIONS.ORDER_READ_ANY },
  { href: '/admin/inventory', label: 'Inventory', group: 'Operations', permission: PERMISSIONS.INVENTORY_READ },
  { href: '/admin/returns', label: 'Returns', group: 'Operations', permission: PERMISSIONS.RETURN_MANAGE_ANY },
  { href: '/admin/products', label: 'Products', group: 'Catalogue', permission: PERMISSIONS.PRODUCT_READ_ANY },
  { href: '/admin/categories', label: 'Categories', group: 'Catalogue', permission: PERMISSIONS.CATEGORY_WRITE },
  { href: '/admin/brands', label: 'Brands', group: 'Catalogue', permission: PERMISSIONS.BRAND_WRITE },
  { href: '/admin/reviews', label: 'Reviews', group: 'Catalogue', permission: PERMISSIONS.REVIEW_MODERATE },
  { href: '/admin/home', label: 'Home page', group: 'Growth', permission: PERMISSIONS.SETTINGS_WRITE },
  { href: '/admin/promotions', label: 'Promotions', group: 'Growth', permission: PERMISSIONS.PROMOTION_WRITE },
  { href: '/admin/reports', label: 'Reports', group: 'Growth', permission: PERMISSIONS.REPORT_READ },
  { href: '/admin/users', label: 'Users', group: 'Administration', permission: PERMISSIONS.USER_READ_ANY },
  { href: '/admin/audit-logs', label: 'Audit', group: 'Administration', permission: PERMISSIONS.AUDIT_READ },
  { href: '/admin/settings', label: 'Settings', group: 'Administration', permission: PERMISSIONS.SETTINGS_WRITE },
];

function navFor(permissions: Set<string>): AdminNavItem[] {
  return DESTINATIONS.filter((d) => permissions.has(d.permission)).map(
    ({ href, label, group }) => ({ href, label, group })
  );
}

/**
 * `+919876543210` → `+9198*****210`.
 *
 * Their own number, so this is modest — but it sits in a sticky bar through
 * every screen share and screenshot of the admin, and the rest of the
 * application already refuses to render a number in full.
 */
function maskIdentity(value: string): string {
  if (!value.startsWith('+') || value.length < 8) return value;
  return `${value.slice(0, 5)}${'*'.repeat(value.length - 8)}${value.slice(-3)}`;
}

function DatabaseNotConfigured() {
  return (
    <div className="shell flex min-h-[70vh] flex-col items-center justify-center gap-4 py-16 text-center">
      <p className="eyebrow">Admin</p>
      <h1 className="font-display text-[28px] font-semibold">Database not configured</h1>
      <p className="max-w-[460px] text-[14px] leading-relaxed text-ink-muted">
        The admin area authenticates against the platform database. Set{' '}
        <code className="rounded bg-ink/5 px-1 py-0.5 font-mono text-[12.5px]">DATABASE_URL</code>{' '}
        and run <code className="rounded bg-ink/5 px-1 py-0.5 font-mono text-[12.5px]">npm run db:migrate &amp;&amp; npm run db:seed</code>.
      </p>
      <Link href="/" className="btn-secondary mt-2">Back to the storefront</Link>
    </div>
  );
}
