import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS } from '@/core/security/rbac';
import { getDb } from '@/core/db/client';
import { and, eq, isNull } from 'drizzle-orm';
import { asc, desc } from 'drizzle-orm';
import {
  collectionProducts,
  productCategories,
  productImages,
  productVariants,
  products,
} from '@/modules/catalog/schema';
import CatalogProductForm from '@/components/admin/CatalogProductForm';
import ProductImageManager from '@/components/admin/ProductImageManager';
import { loadFormOptions } from '@/modules/catalog/admin-form-data';
import { uploadAvailability } from '@/core/storage/image-store';
import { can } from '@/core/security/rbac';

export const dynamic = 'force-dynamic';

export default async function EditProductPage({
  params,
}: {
  params: Promise<{ productId: string }>;
}) {
  const principal = await requirePermissionPage(PERMISSIONS.PRODUCT_WRITE, '/admin/products');
  const { productId } = await params;

  const db = getDb();
  const [product] = await db.select().from(products).where(eq(products.id, productId)).limit(1);
  if (!product) notFound();

  const [options, cats, cols, variantRows, images] = await Promise.all([
    loadFormOptions(),
    db
      .select({ categoryId: productCategories.categoryId, isPrimary: productCategories.isPrimary })
      .from(productCategories)
      .where(eq(productCategories.productId, productId)),
    db
      .select({ collectionId: collectionProducts.collectionId })
      .from(collectionProducts)
      .where(eq(collectionProducts.productId, productId)),
    db
      .select({ id: productVariants.id })
      .from(productVariants)
      .where(and(eq(productVariants.productId, productId), isNull(productVariants.deletedAt))),
    // Same ordering the storefront gallery uses, so what the admin sees here
    // is the order a customer will see on the product page.
    db
      .select({
        id: productImages.id,
        url: productImages.url,
        alt: productImages.alt,
        isPrimary: productImages.isPrimary,
        position: productImages.position,
      })
      .from(productImages)
      .where(eq(productImages.productId, productId))
      .orderBy(desc(productImages.isPrimary), asc(productImages.position), asc(productImages.id)),
  ]);

  return (
    <>
      <Link
        href="/admin/products"
        className="inline-flex items-center gap-1.5 text-[13px] text-ink-muted hover:text-ink"
      >
        <ChevronLeft size={15} /> Products
      </Link>
      <h1 className="mt-4 font-display text-[clamp(1.8rem,3.6vw,2.4rem)] font-semibold tracking-tight">
        {product.title}
      </h1>
      <p className="mt-2 text-[13px] text-ink-muted">
        {product.status} · version {product.version}
      </p>

      <CatalogProductForm
        mode="edit"
        categories={options.categories}
        collections={options.collections}
        initial={{
          id: product.id,
          version: product.version,
          title: product.title,
          slug: product.slug,
          shortDescription: product.shortDescription ?? '',
          description: product.description ?? '',
          productType: product.productType,
          currency: product.currency,
          seoTitle: product.seoTitle ?? '',
          seoDescription: product.seoDescription ?? '',
          categoryIds: cats.map((c) => c.categoryId),
          primaryCategoryId: cats.find((c) => c.isPrimary)?.categoryId ?? '',
          collectionIds: cols.map((c) => c.collectionId),
          variants: [],
          status: product.status,
          variantCount: variantRows.length,
        }}
      />

      <ProductImageManager
        productId={product.id}
        images={images}
        canWrite={can(principal, PERMISSIONS.MEDIA_WRITE)}
        upload={uploadAvailability()}
      />
    </>
  );
}
