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
