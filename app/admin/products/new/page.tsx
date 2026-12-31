import Link from 'next/link';
import { ChevronLeft } from 'lucide-react';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import CatalogProductForm from '@/components/admin/CatalogProductForm';
import { loadFormOptions } from '@/modules/catalog/admin-form-data';

export const dynamic = 'force-dynamic';

export default async function NewProductPage() {
  await requirePermissionPage(PERMISSIONS.PRODUCT_WRITE, '/admin/products/new');
  const options = await loadFormOptions();

  return (
    <>
      <Link
        href="/admin/products"
        className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink"
      >
        <ChevronLeft size={15} /> Products
      </Link>
      <h1 className="mt-4 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
        New product
      </h1>
      <p className="mt-2 text-[13px] text-ink-muted">
        Save the details first. Photographs are added on the next screen, once the
        product exists to attach them to.
      </p>

      <CatalogProductForm
        mode="create"
        categories={options.categories}
        collections={options.collections}
        initial={{
          title: '',
          slug: '',
          shortDescription: '',
          description: '',
          productType: 'apparel',
          currency: 'INR',
          seoTitle: '',
          seoDescription: '',
          categoryIds: [],
          primaryCategoryId: '',
          collectionIds: [],
          variants: [
            { sku: '', price: '', compareAtPrice: '', color: '', colorHex: '', size: '' },
          ],
          variantCount: 0,
        }}
      />
    </>
  );
}
