import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { reviews } from './schema';
import { userProfiles } from '@/modules/identity/schema';

type Executor = ReturnType<typeof getDb>;
const db = () => getDb();

export type PublicReview = {
  id: string;
  rating: number;
  body: string;
  author: string;
};

/**
 * Published reviews for the storefront's review wall.
 *
 * Read-only, and deliberately so: writing, moderating and verifying reviews
 * is a service that does not exist yet (`/admin/reviews` is a stub). This
 * exists so the storefront can show what is genuinely in the table — which,
 * today, is nothing — rather than a hard-coded average.
 *
 * `status = 'published'` is the gate. A pending or rejected review is never
 * shown, so moderation means something even though the moderation UI is not
 * built.
 */
export async function listRecentReviews(
  limit = 5,
  exec: Executor = db()
): Promise<{ items: PublicReview[]; average: number; total: number }> {
  const d = exec;

  const published = eq(reviews.status, 'published');

  const [[stats], rows] = await Promise.all([
    d
      .select({
        total: sql<number>`count(*)::int`,
        average: sql<number>`coalesce(avg(${reviews.rating}), 0)::float`,
      })
      .from(reviews)
      .where(published),

    d
      .select({
        id: reviews.id,
        rating: reviews.rating,
        body: reviews.body,
        firstName: userProfiles.firstName,
        lastName: userProfiles.lastName,
      })
      .from(reviews)
      .leftJoin(userProfiles, eq(userProfiles.userId, reviews.userId))
      // A review with no words is a rating, not a quote — it counts towards
      // the average but has nothing to put on the wall.
      .where(and(published, isNotNull(reviews.body)))
      .orderBy(desc(reviews.createdAt))
      .limit(limit),
  ]);

  return {
    total: stats?.total ?? 0,
    average: stats?.average ?? 0,
    items: rows
      .filter((r) => (r.body ?? '').trim().length > 0)
      .map((r) => ({
        id: r.id,
        rating: r.rating,
        body: (r.body ?? '').trim(),
        // Surname initial only: enough to read as a person, not enough to
        // identify one.
        author: displayName(r.firstName, r.lastName),
      })),
  };
}

function displayName(first: string | null, last: string | null): string {
  const f = (first ?? '').trim();
  const l = (last ?? '').trim();
  if (!f) return 'Verified buyer';
  return l ? `${f} ${l[0]}.` : f;
}

export type ProductReview = PublicReview & {
  /** ISO date the review was written. */
  createdAt: string;
  /** True when the review is linked to an order — i.e. a real purchase. */
  verified: boolean;
};

/**
 * One product's published reviews, with the distribution the panel draws.
 *
 * The distribution is counted in SQL rather than derived from the returned
 * page: the panel shows bars for all five ratings while listing only the most
 * recent few, so counting the page would under-report every bar as soon as a
 * product has more reviews than fit on screen.
 *
 * Returns zeroes for a product nobody has reviewed. That is the honest answer
 * and the panel renders it as "no reviews yet" rather than inventing a score.
 */
export async function listProductReviews(
  productId: string,
  limit = 6,
  exec: Executor = db()
): Promise<{
  items: ProductReview[];
  average: number;
  total: number;
  distribution: Record<1 | 2 | 3 | 4 | 5, number>;
}> {
  const d = exec;
  const mine = and(eq(reviews.status, 'published'), eq(reviews.productId, productId));

  const [[stats], spread, rows] = await Promise.all([
    d
      .select({
        total: sql<number>`count(*)::int`,
        average: sql<number>`coalesce(avg(${reviews.rating}), 0)::float`,
      })
      .from(reviews)
      .where(mine),

    d
      .select({ rating: reviews.rating, n: sql<number>`count(*)::int` })
      .from(reviews)
      .where(mine)
      .groupBy(reviews.rating),

    d
      .select({
        id: reviews.id,
        rating: reviews.rating,
        body: reviews.body,
        createdAt: reviews.createdAt,
        // There is no `isVerifiedPurchase` flag on the table, and adding one
        // would be a second source of truth for something already recorded:
        // a review carries the order it was written against, so "verified"
        // is simply whether that link exists.
        orderId: reviews.orderId,
        firstName: userProfiles.firstName,
        lastName: userProfiles.lastName,
      })
      .from(reviews)
      .leftJoin(userProfiles, eq(userProfiles.userId, reviews.userId))
      .where(mine)
      .orderBy(desc(reviews.createdAt))
      .limit(limit),
  ]);

  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as Record<1 | 2 | 3 | 4 | 5, number>;
  for (const row of spread) {
    const key = Math.min(5, Math.max(1, row.rating)) as 1 | 2 | 3 | 4 | 5;
    distribution[key] = row.n;
  }

  return {
    total: stats?.total ?? 0,
    average: stats?.average ?? 0,
    distribution,
    items: rows.map((r) => ({
      id: r.id,
      rating: r.rating,
      body: (r.body ?? '').trim(),
      createdAt: (r.createdAt as Date).toISOString(),
      verified: r.orderId !== null,
      author:
        [r.firstName, r.lastName].filter(Boolean).join(' ').trim() || 'Anonymous',
    })),
  };
}
