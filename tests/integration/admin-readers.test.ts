import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { brands, products } from '@/modules/catalog/schema';
import { reviews } from '@/modules/platform/schema';
import {
  listBrandsWithCounts,
  listCategoriesWithCounts,
  listReviews,
  salesReport,
} from '@/modules/platform/admin-readers';
import { moderateReview } from '@/modules/platform/review-moderation';
import {
  createProductFixture,
  createCategoryFixture,
  ensureRoles,
  resetDatabase,
  signedInAs,
  teardown,
} from '../helpers/db';

/**
 * The admin's read models.
 *
 * Mostly about correlated counts, because those fail *quietly*: a broken
 * subquery returns 0, and 0 is a number a screen will happily render as if
 * it were true.
 */

const db = () => getDb();

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('counts that would silently read zero', () => {
  it('counts a brand’s products', async () => {
    const category = await createCategoryFixture('Knitwear');
    const [brand] = await db()
      .insert(brands)
      .values({ slug: 'test-brand', name: 'Test Brand' })
      .returning();

    for (let i = 0; i < 3; i += 1) {
      const p = await createProductFixture({ title: `Product ${i}`, categoryIds: [category.id] });
      await db().update(products).set({ brandId: brand.id }).where(eq(products.id, p.id));
    }

    const rows = await listBrandsWithCounts();
    const row = rows.find((r) => r.slug === 'test-brand');

    // The regression this pins: `${brands.id}` interpolated into a subquery
    // rendered as a bare "id", which bound to the subquery's own table. The
    // condition became p.brand_id = p.id and every brand reported zero.
    expect(row?.productCount).toBe(3);
  });

  it('counts products filed directly in a category, not in its children', async () => {
    const parent = await createCategoryFixture('Men');
    const child = await createCategoryFixture('Training', parent.id);
    await createProductFixture({ title: 'Training Tee', categoryIds: [child.id] });

    const rows = await listCategoriesWithCounts();
    const parentRow = rows.find((r) => r.id === parent.id);
    const childRow = rows.find((r) => r.id === child.id);

    expect(childRow?.productCount).toBe(1);
    // A parent showing its subtree's total reads as if it has products of its
    // own, and hides which categories are actually unfiled.
    expect(parentRow?.productCount).toBe(0);
  });
});

describe('the sales report', () => {
  it('reports nothing rather than guessing when nothing has been paid for', async () => {
    const report = await salesReport(30);
    expect(report.paidOrders).toBe(0);
    expect(report.grossRevenue).toBe(0);
    // Not a division by zero, and not an invented average.
    expect(report.averageOrderValue).toBe(0);
    expect(report.topProducts).toEqual([]);
  });
});

describe('review moderation', () => {
  async function aReview(status: 'pending' | 'published' = 'pending') {
    const category = await createCategoryFixture('Knitwear');
    const product = await createProductFixture({ title: 'Reviewed Hoodie', categoryIds: [category.id] });
    const { userId } = await signedInAs('customer');
    const [row] = await db()
      .insert(reviews)
      .values({ productId: product.id, userId, rating: 5, body: 'Good', status })
      .returning();
    return { review: row, userId };
  }

  it('publishes a pending review and records who did it', async () => {
    const { review } = await aReview();
    const { userId: actor } = await signedInAs('admin');

    const result = await moderateReview({
      reviewId: review.id,
      decision: 'published',
      actorUserId: actor,
    });
    expect(result.status).toBe('published');

    const [after] = await db().select().from(reviews).where(eq(reviews.id, review.id));
    expect(after.status).toBe('published');

    const { auditLogs } = await import('@/modules/platform/schema');
    const [entry] = await db().select().from(auditLogs).where(eq(auditLogs.resourceId, review.id));
    expect(entry.action).toBe('review.published');
    expect(entry.actorUserId).toBe(actor);
  });

  it('is idempotent and does not re-audit an unchanged decision', async () => {
    const { review } = await aReview('published');
    const { userId: actor } = await signedInAs('admin');

    await moderateReview({ reviewId: review.id, decision: 'published', actorUserId: actor });

    const { auditLogs } = await import('@/modules/platform/schema');
    const entries = await db().select().from(auditLogs).where(eq(auditLogs.resourceId, review.id));
    expect(entries).toHaveLength(0);
  });

  it('rejects a review that does not exist', async () => {
    const { userId: actor } = await signedInAs('admin');
    await expect(
      moderateReview({
        reviewId: '01a27862-0573-7484-9b69-2aad4e514d88',
        decision: 'published',
        actorUserId: actor,
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('puts pending reviews at the top of the queue', async () => {
    const { review: published } = await aReview('published');
    const { review: pending } = await aReview('pending');

    const queue = await listReviews();
    expect(queue[0].id).toBe(pending.id);
    expect(queue.map((r) => r.id)).toContain(published.id);
  });
});
