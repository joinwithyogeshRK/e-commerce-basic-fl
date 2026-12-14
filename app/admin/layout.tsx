import Link from 'next/link';
import AdminShell from '@/components/admin/AdminShell';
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
    <AdminShell identity={principal.phoneE164 ?? principal.email ?? 'signed in'} roles={principal.roles}>
      {children}
    </AdminShell>
  );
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
