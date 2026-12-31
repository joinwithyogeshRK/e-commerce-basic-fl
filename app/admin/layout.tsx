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
/**
 * Where an administrator can go, grouped by when they would go there.
 *
 * ── Why the grouping changed ───────────────────────────────────────────────
 * The previous order followed the database — Orders, Inventory, Returns,
 * Products, Categories, Brands, Reviews, and so on, fourteen links of equal
 * weight in one scrolling row. Someone who runs the shop rather than built
 * it has to read all fourteen to find the one they want, every time.
 *
 * They are now grouped by how often the work happens: the things done daily
 * first, the catalogue next, marketing after that, and the setup screens
 * last — the ones opened once a month, or when something has gone wrong.
 *
 * ── Why the labels changed ─────────────────────────────────────────────────
 * "Inventory" is a word from the schema; "Stock" is the word a shopkeeper
 * uses. "Audit" is a log; "Activity" is what it contains. "Promotions" is
 * ambiguous between a discount and a campaign, and this screen manages
 * discount codes, so it says so. Nothing moved, nothing was removed — the
 * same fourteen destinations, named the way the person using them thinks.
 */
const DESTINATIONS: (AdminNavItem & { permission: string })[] = [
  // Every day.
  { href: '/admin', label: 'Today', group: 'Every day', permission: PERMISSIONS.ORDER_READ_ANY },
  { href: '/admin/orders', label: 'Orders', group: 'Every day', permission: PERMISSIONS.ORDER_READ_ANY },
  { href: '/admin/inventory', label: 'Stock', group: 'Every day', permission: PERMISSIONS.INVENTORY_READ },
  { href: '/admin/returns', label: 'Returns', group: 'Every day', permission: PERMISSIONS.RETURN_MANAGE_ANY },

  // What you sell.
  { href: '/admin/products', label: 'Products', group: 'What you sell', permission: PERMISSIONS.PRODUCT_READ_ANY },
  { href: '/admin/categories', label: 'Categories', group: 'What you sell', permission: PERMISSIONS.CATEGORY_WRITE },
  { href: '/admin/brands', label: 'Brands', group: 'What you sell', permission: PERMISSIONS.BRAND_WRITE },
  { href: '/admin/reviews', label: 'Reviews', group: 'What you sell', permission: PERMISSIONS.REVIEW_MODERATE },

  // Bringing people in.
  { href: '/admin/home', label: 'Home page', group: 'Marketing', permission: PERMISSIONS.SETTINGS_WRITE },
  { href: '/admin/promotions', label: 'Discount codes', group: 'Marketing', permission: PERMISSIONS.PROMOTION_WRITE },
  { href: '/admin/reports', label: 'Reports', group: 'Marketing', permission: PERMISSIONS.REPORT_READ },

  // Rarely, or when something is wrong.
  { href: '/admin/settings', label: 'Settings', group: 'Setup', permission: PERMISSIONS.SETTINGS_WRITE },
  { href: '/admin/users', label: 'Staff & customers', group: 'Setup', permission: PERMISSIONS.USER_READ_ANY },
  { href: '/admin/audit-logs', label: 'Activity log', group: 'Setup', permission: PERMISSIONS.AUDIT_READ },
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
