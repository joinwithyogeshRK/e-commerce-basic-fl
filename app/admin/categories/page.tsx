import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { listCategoriesWithCounts } from '@/modules/platform/admin-readers';
import { AdminHeading, AdminTable, Chip } from '@/components/admin/AdminTable';

export const metadata: Metadata = { title: 'Categories' };
export const dynamic = 'force-dynamic';

type Row = Awaited<ReturnType<typeof listCategoriesWithCounts>>[number];

export default async function AdminCategoriesPage() {
  await requirePermissionPage(PERMISSIONS.CATEGORY_WRITE, '/admin/categories');
  const rows = await listCategoriesWithCounts();

  const unfiled = rows.filter((r) => r.depth > 0 && r.productCount === 0).length;

  return (
    <>
      <AdminHeading
        eyebrow="Catalogue"
        title="Categories"
        blurb="The tree the storefront navigates by. Counts are products filed directly in each category, not in its children — a parent showing its subtree's total would hide which categories are actually empty."
        aside={
          unfiled > 0 ? (
            <p className="rounded-full border border-line px-3.5 py-2 text-[12px] text-ink-muted">
              {unfiled} leaf categor{unfiled === 1 ? 'y has' : 'ies have'} no products
            </p>
          ) : null
        }
      />

      <AdminTable<Row>
        rows={rows}
        rowKey={(r) => r.id}
        empty="No categories yet."
        columns={[
          {
            header: 'Category',
            cell: (r) => (
              <span style={{ paddingLeft: r.depth * 18 }} className="inline-block">
                {r.depth > 0 && <span className="mr-2 text-ink-muted">└</span>}
                <span className="font-medium">{r.name}</span>
              </span>
            ),
          },
          { header: 'Path', cell: (r) => <span className="font-mono text-[12px] text-ink-muted">{r.path}</span> },
          {
            header: 'Status',
            cell: (r) => <Chip tone={r.isActive ? 'good' : 'neutral'}>{r.isActive ? 'active' : 'hidden'}</Chip>,
          },
          { header: 'Position', cell: (r) => r.position, align: 'right', numeric: true },
          {
            header: 'Products',
            cell: (r) => (r.productCount === 0 ? <span className="text-ink-muted">—</span> : r.productCount),
            align: 'right',
            numeric: true,
          },
        ]}
      />
    </>
  );
}
