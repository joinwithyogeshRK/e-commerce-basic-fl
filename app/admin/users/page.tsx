import { Suspense } from 'react';
import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS, can } from '@/core/security/rbac';
import { listRoles, listUsers } from '@/modules/identity/user-admin';
import AdminUsersView from '@/components/admin/AdminUsersView';
import type { RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = { title: 'Users' };
export const dynamic = 'force-dynamic';

/** Requires `USER_READ_ANY`. Editing additionally requires `USER_WRITE_ANY`. */
export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const principal = await requirePermissionPage(PERMISSIONS.USER_READ_ANY, '/admin/users');

  const raw = await searchParams;
  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : undefined);

  const [result, roles] = await Promise.all([
    listUsers({
      q: str('q'),
      status: str('status'),
      role: str('role'),
      page: Number(str('page') ?? 1) || 1,
    }),
    listRoles(),
  ]);

  return (
    <Suspense fallback={null}>
      <AdminUsersView
        users={result.items.map((u) => ({
          ...u,
          lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
          createdAt: u.createdAt.toISOString(),
        }))}
        roles={roles.map((r) => ({ key: r.key, name: r.name, description: r.description }))}
        pagination={{ page: result.page, pages: result.pages, total: result.total }}
        filters={{ q: str('q') ?? '', status: str('status') ?? '', role: str('role') ?? '' }}
        canWrite={can(principal, PERMISSIONS.USER_WRITE_ANY)}
      canDelete={can(principal, PERMISSIONS.USER_DELETE)}
        // So the panel can refuse to let someone edit themselves in the UI,
        // the same rule the service enforces.
        currentUserId={principal.userId}
      />
    </Suspense>
  );
}
