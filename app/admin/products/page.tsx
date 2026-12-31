import Link from 'next/link';
import { Plus } from 'lucide-react';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { adminListProducts } from '@/modules/catalog/repository';
import { adminProductListQuerySchema } from '@/modules/catalog/validation';
import { toNumericString } from '@/core/money';
import ProductTable from '@/components/admin/ProductTable';
import type { RawSearchParams } from '@/modules/catalog/page-data';

export const dynamic = 'force-dynamic';

/**
 * Catalogue administration.
 *
 * A Server Component behind `PRODUCT_READ_ANY`. The previous version read the
 * catalogue from localStorage, which meant every "admin" had their own copy
 * and nothing they did was visible to anyone else. This reads and writes the
 * real database through permission-gated endpoints.
 */
export default async function AdminProductsPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  await requirePermissionPage(PERMISSIONS.PRODUCT_READ_ANY, '/admin/products');

  const raw = await searchParams;
  const flat: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') flat[k] = v;

  const parsed = adminProductListQuerySchema.safeParse(flat);
  const query = parsed.success ? parsed.data : adminProductListQuerySchema.parse({});
  const result = await adminListProducts(query);

  const rows = result.items.map((p) => ({
    id: p.id,
    slug: p.slug,
    title: p.title,
    status: p.status,
    productType: p.productType,
    minPrice: p.minPrice === null ? null : toNumericString(p.minPrice),
    maxPrice: p.maxPrice === null ? null : toNumericString(p.maxPrice),
    currency: p.currency,
    onSale: p.onSale,
    version: p.version,
    variantCount: p.variantCount,
    primaryImageUrl: p.primaryImageUrl,
    deletedAt: p.deletedAt ? p.deletedAt.toISOString() : null,
    updatedAt: p.updatedAt.toISOString(),
  }));

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Catalogue</p>
          <h1 className="mt-2 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
            Products
          </h1>
          <p className="mt-2 text-[13px] text-ink-muted">
            {rows.length} shown{result.nextCursor ? ' · more available' : ''}
          </p>
        </div>
        <Link href="/admin/products/new" className="btn-primary">
          <Plus size={15} /> New product
        </Link>
      </div>

      <ProductTable
        rows={rows}
        showingDeleted={query.includeDeleted}
        activeStatus={query.status ?? ''}
        activeQuery={query.q ?? ''}
        nextCursor={result.nextCursor}
      />
    </>
  );
}
