import type { Metadata } from 'next';
import { requirePermissionPage } from '@/core/security/guards';
import { PERMISSIONS, can } from '@/core/security/rbac';
import { listReviews, reviewCounts } from '@/modules/platform/admin-readers';
import ReviewQueue from '@/components/admin/ReviewQueue';

export const metadata: Metadata = { title: 'Reviews' };
export const dynamic = 'force-dynamic';

export default async function AdminReviewsPage() {
  const principal = await requirePermissionPage(PERMISSIONS.REVIEW_MODERATE, '/admin/reviews');
  const [reviews, counts] = await Promise.all([listReviews(), reviewCounts()]);

  return (
    <ReviewQueue
      reviews={reviews.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }))}
      counts={counts}
      canModerate={can(principal, PERMISSIONS.REVIEW_MODERATE)}
    />
  );
}
