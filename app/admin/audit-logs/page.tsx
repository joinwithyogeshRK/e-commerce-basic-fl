import { Suspense } from 'react';
import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { auditCoverage, auditFacets, listAuditLogs } from '@/modules/platform/audit-reader';
import AuditLogView from '@/components/admin/AuditLogView';
import type { RawSearchParams } from '@/modules/catalog/page-data';

export const metadata: Metadata = { title: 'Audit logs' };
export const dynamic = 'force-dynamic';

/** Requires `AUDIT_READ` — admin and super admin only, not support. */
export default async function AuditLogsPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  await requirePermissionPage(PERMISSIONS.AUDIT_READ, '/admin/audit-logs');

  const raw = await searchParams;
  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : undefined);

  const [result, facets, coverage] = await Promise.all([
    listAuditLogs({
      q: str('q'),
      action: str('action'),
      resourceType: str('resourceType'),
      page: Number(str('page') ?? 1) || 1,
    }),
    auditFacets(),
    auditCoverage(),
  ]);

  return (
    <Suspense fallback={null}>
      <AuditLogView
        rows={result.items.map((r) => ({
          id: r.id,
          action: r.action,
          resourceType: r.resourceType,
          resourceId: r.resourceId,
          changes: r.changes,
          actorRole: r.actorRole,
          actorPhone: r.actorPhone,
          ip: r.ip,
          correlationId: r.correlationId,
          createdAt: r.createdAt.toISOString(),
        }))}
        pagination={{ page: result.page, pages: result.pages, total: result.total }}
        filters={{
          q: str('q') ?? '',
          action: str('action') ?? '',
          resourceType: str('resourceType') ?? '',
        }}
        facets={facets}
        coverage={{
          total: coverage.total,
          oldest: coverage.oldest ? new Date(coverage.oldest).toISOString() : null,
          newest: coverage.newest ? new Date(coverage.newest).toISOString() : null,
        }}
      />
    </Suspense>
  );
}
