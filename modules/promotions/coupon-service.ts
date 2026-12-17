import { and, eq, ne, sql } from 'drizzle-orm';
import { getDb, type Executor } from '@/core/db/client';
import { AppError } from '@/core/errors/app-error';
import { log } from '@/core/observability/context';
import { minor, type Minor } from '@/core/money';
import { coupons } from '@/modules/platform/schema';
import { orders } from '@/modules/orders/schema';

/**
 * Discount codes.
 *
 * ── The rule this module exists to keep ───────────────────────────────────
 * A discount is money the business gives away, so every penny of it has to
 * trace to a row somebody created. Nothing here invents a reduction: the
 * amount comes from the coupon record, bounded by that record's own
 * `maxDiscount`, and if no coupon matches the customer pays the full price.
 *
 * That is the same discipline the rest of checkout follows — shipping is
 * quoted by a courier, tax comes from a stated policy — and it is why
 * `computeTotals` previously hard-coded `discountTotal` to zero rather than
 * guessing. This fills that gap with real data instead of removing the rule.
 *
 * ── Why refusals are typed ────────────────────────────────────────────────
 * "That code is not valid" is useless to a customer holding a code that is
 * merely expired, or that needs £20 more in the bag. Every refusal below
 * names which rule it failed, and the UI can say so.
 */

export type CouponRefusal =
  | 'not_found'
  | 'inactive'
  | 'not_started'
  | 'expired'
  | 'usage_limit_reached'
  | 'per_user_limit_reached'
  | 'below_min_spend'
  | 'currency_mismatch';

export type CouponRow = typeof coupons.$inferSelect;

export type CouponOutcome =
  | {
      accepted: true;
      code: string;
      description: string | null;
      /** How much comes off the subtotal. Zero for a free-delivery code. */
      discount: Minor;
      /** True when the code pays for delivery instead of discounting goods. */
      freeShipping: boolean;
      coupon: CouponRow;
    }
  | { accepted: false; reason: CouponRefusal; message: string; minSpend?: Minor };

/** What to tell the customer, per refusal. Never "invalid code" for all of them. */
function refusalMessage(reason: CouponRefusal, coupon?: CouponRow): string {
  switch (reason) {
    case 'not_found':
      return 'We do not recognise that code.';
    case 'inactive':
      return 'That code is no longer active.';
    case 'not_started':
      return 'That code is not active yet.';
    case 'expired':
      return 'That code has expired.';
    case 'usage_limit_reached':
      return 'That code has been fully claimed.';
    case 'per_user_limit_reached':
      return coupon && coupon.perUserLimit === 1
        ? 'You have already used that code.'
        : 'You have used that code as many times as it allows.';
    case 'below_min_spend':
      return 'Your bag is below the minimum for that code.';
    case 'currency_mismatch':
      return 'That code cannot be used on this order.';
  }
}

/**
 * What a coupon takes off a given subtotal.
 *
 * Three guards, all of which have been real bugs in real shops:
 *
 *  - a percentage is basis points, not a percent, because `discount_value`
 *    is one integer column shared with fixed amounts;
 *  - `maxDiscount` caps it, so "50% off" on a £900 order does not hand back
 *    £450 when the business meant to cap at £50;
 *  - it can never exceed the subtotal, so a large fixed-value code cannot
 *    drive an order negative and turn checkout into a refund.
 */
export function discountFor(coupon: CouponRow, subtotal: Minor): Minor {
  if (coupon.discountType === 'free_shipping') return minor(0);

  const raw =
    coupon.discountType === 'percentage'
      ? Math.round((Number(subtotal) * coupon.discountValue) / 10_000)
      : coupon.discountValue;

  const capped = coupon.maxDiscount === null ? raw : Math.min(raw, Number(coupon.maxDiscount));
  return minor(Math.max(0, Math.min(capped, Number(subtotal))));
}

/**
 * Checks a code against one customer's bag.
 *
 * Read-only: it decides whether the code *would* apply, and never records a
 * redemption. Claiming happens once, inside the order transaction, so a
 * customer refreshing the checkout page cannot burn a single-use code
 * without ever placing an order.
 */
export async function validateCoupon(
  params: { code: string; userId: string; subtotal: Minor; currency: string },
  exec: Executor = getDb()
): Promise<CouponOutcome> {
  const d = exec as ReturnType<typeof getDb>;
  const code = params.code.trim();
  if (!code) return { accepted: false, reason: 'not_found', message: refusalMessage('not_found') };

  // Case-insensitive, matching the unique index on `upper(code)`. Customers
  // type codes off packaging in whatever case they like.
  const [coupon] = await d
    .select()
    .from(coupons)
    .where(sql`upper(${coupons.code}) = upper(${code})`)
    .limit(1);

  if (!coupon) {
    return { accepted: false, reason: 'not_found', message: refusalMessage('not_found') };
  }

  const refuse = (reason: CouponRefusal): CouponOutcome => ({
    accepted: false,
    reason,
    message: refusalMessage(reason, coupon),
    ...(reason === 'below_min_spend' && coupon.minSpend !== null
      ? { minSpend: minor(Number(coupon.minSpend)) }
      : {}),
  });

  if (!coupon.isActive) return refuse('inactive');

  const now = new Date();
  if (coupon.startsAt && coupon.startsAt > now) return refuse('not_started');
  if (coupon.endsAt && coupon.endsAt < now) return refuse('expired');

  if (coupon.usageLimit !== null && coupon.usageCount >= coupon.usageLimit) {
    return refuse('usage_limit_reached');
  }

  if (coupon.currency && coupon.currency !== params.currency) {
    // A ₹500-off code must not come off a dollar order. The amounts are not
    // comparable and converting one would be inventing an exchange rate.
    return refuse('currency_mismatch');
  }

  if (coupon.minSpend !== null && Number(params.subtotal) < Number(coupon.minSpend)) {
    return refuse('below_min_spend');
  }

  // Counted from orders rather than a redemptions table: `orders.coupon_code`
  // already records every claim, and a cancelled order should not consume an
  // allowance the customer never benefited from.
  if (coupon.perUserLimit > 0) {
    const [used] = await d
      .select({ n: sql<number>`count(*)::int` })
      .from(orders)
      .where(
        and(
          eq(orders.userId, params.userId),
          sql`upper(${orders.couponCode}) = upper(${code})`,
          ne(orders.status, 'cancelled')
        )
      );
    if ((used?.n ?? 0) >= coupon.perUserLimit) return refuse('per_user_limit_reached');
  }

  return {
    accepted: true,
    code: coupon.code,
    description: coupon.description,
    discount: discountFor(coupon, params.subtotal),
    freeShipping: coupon.discountType === 'free_shipping',
    coupon,
  };
}

/**
 * Claims one use of a coupon, inside the order's transaction.
 *
 * The increment is conditional in SQL rather than read-then-write, so two
 * customers racing for the last use of a limited code cannot both win: the
 * `UPDATE … WHERE usage_count < usage_limit` either affects a row or it does
 * not, and the loser is told the code is gone instead of being given a
 * discount the business capped.
 *
 * Throws rather than returning false. By the time this runs the order is
 * being written with a discounted total, so a silent failure here would
 * commit that total without recording the claim.
 */
export async function redeemCoupon(
  params: { couponId: string; code: string },
  tx: Executor
): Promise<void> {
  const d = tx as ReturnType<typeof getDb>;

  const claimed = await d
    .update(coupons)
    .set({ usageCount: sql`${coupons.usageCount} + 1`, updatedAt: new Date() })
    .where(
      and(
        eq(coupons.id, params.couponId),
        sql`(${coupons.usageLimit} is null or ${coupons.usageCount} < ${coupons.usageLimit})`
      )
    )
    .returning({ id: coupons.id });

  if (claimed.length === 0) {
    log().warn('promotions.coupon_exhausted_at_claim', { code: params.code });
    throw AppError.conflict('That code was claimed by someone else moments ago.');
  }
}

/**
 * Active, publicly announceable codes.
 *
 * Only codes a shopper could actually use right now: active, inside their
 * window, and not fully claimed. Used by the storefront banner, which must
 * never advertise a code that will be refused at checkout.
 */
export async function announceableCoupons(
  currency: string,
  exec: Executor = getDb()
): Promise<{ code: string; description: string | null; endsAt: Date | null }[]> {
  const d = exec as ReturnType<typeof getDb>;
  const now = new Date();

  return d
    .select({
      code: coupons.code,
      description: coupons.description,
      endsAt: coupons.endsAt,
    })
    .from(coupons)
    .where(
      and(
        eq(coupons.isActive, 1),
        eq(coupons.currency, currency),
        sql`(${coupons.startsAt} is null or ${coupons.startsAt} <= ${now})`,
        sql`(${coupons.endsAt} is null or ${coupons.endsAt} >= ${now})`,
        sql`(${coupons.usageLimit} is null or ${coupons.usageCount} < ${coupons.usageLimit})`
      )
    )
    .orderBy(coupons.endsAt)
    .limit(1);
}
