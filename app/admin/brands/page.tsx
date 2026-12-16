import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { listBrandsWithCounts } from '@/modules/platform/admin-readers';
import { AdminHeading, AdminTable, Chip } from '@/components/admin/AdminTable';

export const metadata: Metadata = { title: 'Brands' };
export const dynamic = 'force-dynamic';

type Row = Awaited<ReturnType<typeof listBrandsWithCounts>>[number];

export default async function AdminBrandsPage() {
  await requirePermissionPage(PERMISSIONS.BRAND_WRITE, '/admin/brands');
  const rows = await listBrandsWithCounts();

  return (
    <>
      <AdminHeading
        eyebrow="Catalogue"
        title="Brands"
        blurb="Every label the store carries. A brand with no products is not an error — it is one that has been set up and not stocked yet."
      />

      <AdminTable<Row>
        rows={rows}
        rowKey={(r) => r.id}
        empty="No brands yet."
        minWidth={680}
        columns={[
          { header: 'Brand', cell: (r) => <span className="font-medium">{r.name}</span> },
          { header: 'Slug', cell: (r) => <span className="font-mono text-[12px] text-ink-muted">{r.slug}</span> },
          {
            header: 'Description',
            cell: (r) => (
              <span className="line-clamp-2 max-w-sm text-ink-muted">{r.description ?? '—'}</span>
            ),
          },
          {
            header: 'Status',
            cell: (r) => <Chip tone={r.isActive ? 'good' : 'neutral'}>{r.isActive ? 'active' : 'hidden'}</Chip>,
          },
          { header: 'Products', cell: (r) => r.productCount, align: 'right', numeric: true },
        ]}
      />
    </>
  );
}
