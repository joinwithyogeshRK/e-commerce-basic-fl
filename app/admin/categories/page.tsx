import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { listCategoriesWithCounts } from '@/modules/platform/admin-readers';
import { AdminHeading } from '@/components/admin/AdminTable';
import CategoryManager from '@/components/admin/CategoryManager';

export const metadata: Metadata = { title: 'Categories' };
export const dynamic = 'force-dynamic';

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

      <CategoryManager
        rows={rows.map((r) => ({
          id: r.id,
          name: r.name,
          slug: r.slug,
          path: r.path,
          depth: r.depth,
          position: r.position,
          isActive: r.isActive,
          productCount: r.productCount,
        }))}
      />
    </>
  );
}
