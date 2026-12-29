import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/core/db/client';
import { coupons } from '@/modules/platform/schema';
import { orders } from '@/modules/orders/schema';
import { minor } from '@/core/money';
import {
  discountFor,
  validateCoupon,
  type CouponRow,
} from '@/modules/promotions/coupon-service';
import { checkout, quoteCheckout } from '@/modules/orders/checkout-service';
import {
  configuredCheckout,
  createCheckoutFixture,
  ensureRoles,
  resetDatabase,
  teardown,
} from '../helpers/db';

/**
 * Discount codes.
 *
 * A discount is money given away, so these are mostly about refusal and about
 * arithmetic that must never produce a number nobody authorised.
 */

const db = () => getDb();

async function makeCoupon(over: Partial<CouponRow> = {}) {
  const [row] = await db()
    .insert(coupons)
    .values({
      code: over.code ?? `SAVE${randomUUID().slice(0, 6).toUpperCase()}`,
      description: over.description ?? 'Test code',
      discountType: over.discountType ?? 'percentage',
      discountValue: over.discountValue ?? 1000, // 10.00% in basis points
      minSpend: over.minSpend ?? null,
      maxDiscount: over.maxDiscount ?? null,
      // INR, like the store. The deliberate-mismatch test below passes an
      // explicit currency rather than relying on the default.
      currency: over.currency ?? 'INR',
      usageLimit: over.usageLimit ?? null,
      usageCount: over.usageCount ?? 0,
      perUserLimit: over.perUserLimit ?? 1,
      startsAt: over.startsAt ?? null,
      endsAt: over.endsAt ?? null,
      isActive: over.isActive ?? 1,
    })
    .returning();
  return row;
}

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600_000);

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

describe('what a coupon is worth', () => {
  it('reads a percentage as basis points, not percent', async () => {
    const coupon = await makeCoupon({ discountType: 'percentage', discountValue: 1500 });
    // 15% of 200.00, not 1500% and not 0.15%.
    expect(discountFor(coupon, minor(20_000))).toBe(3_000);
  });

  it('honours a maximum discount', async () => {
    const coupon = await makeCoupon({
      discountType: 'percentage',
      discountValue: 5000,
      maxDiscount: minor(5_000),
    });
    // 50% of 900.00 is 450.00, but the business capped it at 50.00.
    expect(discountFor(coupon, minor(90_000))).toBe(5_000);
  });

  it('never exceeds the subtotal', async () => {
    const coupon = await makeCoupon({ discountType: 'fixed', discountValue: 50_000 });
    // A 500.00 code against a 30.00 bag is 30.00 off, not a 470.00 refund.
    expect(discountFor(coupon, minor(3_000))).toBe(3_000);
  });

  it('is never negative', async () => {
    const coupon = await makeCoupon({ discountType: 'fixed', discountValue: -5_000 });
    expect(discountFor(coupon, minor(10_000))).toBe(0);
  });

  it('takes nothing off the goods for a free-delivery code', async () => {
    const coupon = await makeCoupon({ discountType: 'free_shipping', discountValue: 0 });
    expect(discountFor(coupon, minor(20_000))).toBe(0);
  });
});

describe('which codes are refused, and why the customer is told', () => {
  const subtotal = minor(20_000);
  const userId = '01a27862-0573-7484-9b69-2aad4e514d88';

  it('refuses a code that does not exist', async () => {
    const result = await validateCoupon({ code: 'NOPE', userId, subtotal, currency: 'INR' });
    expect(result).toMatchObject({ accepted: false, reason: 'not_found' });
  });

  it('refuses a deactivated code', async () => {
    const c = await makeCoupon({ isActive: 0 });
    const result = await validateCoupon({ code: c.code, userId, subtotal, currency: 'INR' });
    expect(result).toMatchObject({ accepted: false, reason: 'inactive' });
  });

  it('refuses a code that has not started', async () => {
    const c = await makeCoupon({ startsAt: hoursFromNow(5) });
    const result = await validateCoupon({ code: c.code, userId, subtotal, currency: 'INR' });
    expect(result).toMatchObject({ accepted: false, reason: 'not_started' });
  });

  it('refuses an expired code', async () => {
    const c = await makeCoupon({ endsAt: hoursFromNow(-1) });
    const result = await validateCoupon({ code: c.code, userId, subtotal, currency: 'INR' });
    expect(result).toMatchObject({ accepted: false, reason: 'expired' });
  });

  it('refuses a fully claimed code', async () => {
    const c = await makeCoupon({ usageLimit: 5, usageCount: 5 });
    const result = await validateCoupon({ code: c.code, userId, subtotal, currency: 'INR' });
    expect(result).toMatchObject({ accepted: false, reason: 'usage_limit_reached' });
  });

  it('refuses a bag below the minimum, and says what the minimum is', async () => {
    const c = await makeCoupon({ minSpend: minor(50_000) });
    const result = await validateCoupon({ code: c.code, userId, subtotal, currency: 'INR' });
    // A customer £300 short needs to know that, not "invalid code".
    expect(result).toMatchObject({ accepted: false, reason: 'below_min_spend', minSpend: 50_000 });
  });

  it('refuses a code priced in another currency', async () => {
    const c = await makeCoupon({ currency: 'USD', discountType: 'fixed', discountValue: 50_000 });
    const result = await validateCoupon({ code: c.code, userId, subtotal, currency: 'INR' });
    // Taking $500 off a rupee order would be inventing an exchange rate.
    expect(result).toMatchObject({ accepted: false, reason: 'currency_mismatch' });
  });

  it('accepts a code typed in any case', async () => {
    const c = await makeCoupon({ code: 'WinTer25' });
    const result = await validateCoupon({
      code: '  winter25 ',
      userId,
      subtotal,
      currency: 'INR',
    });
    expect(result).toMatchObject({ accepted: true, code: 'WinTer25' });
  });

  it('gives a different message for each refusal', async () => {
    const expired = await makeCoupon({ endsAt: hoursFromNow(-1) });
    const small = await makeCoupon({ minSpend: minor(50_000) });

    const a = await validateCoupon({ code: expired.code, userId, subtotal, currency: 'INR' });
    const b = await validateCoupon({ code: small.code, userId, subtotal, currency: 'INR' });
    const c = await validateCoupon({ code: 'NOPE', userId, subtotal, currency: 'INR' });

    const messages = [a, b, c].map((r) => (r.accepted ? '' : r.message));
    expect(new Set(messages).size).toBe(3);
  });
});

describe('a code applied to a real order', () => {
  it('comes off the total and is recorded on the order', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ quantity: 2, price: '100.00' });
        const c = await makeCoupon({ discountType: 'percentage', discountValue: 2500 });

        const quote = await quoteCheckout(f.userId, {
          addressId: f.addressId,
          couponCode: c.code,
        });

        expect(quote.subtotal).toBe(20_000);
        expect(quote.discountTotal).toBe(5_000);
        // Tax is charged on the discounted goods, not the list price.
        expect(quote.grandTotal).toBe(15_000);

        const placed = await checkout(
          f.userId,
          { addressId: f.addressId, couponCode: c.code },
          `op-${randomUUID()}`
        );

        const [order] = await db()
          .select()
          .from(orders)
          .where(eq(orders.id, placed.order.orderId));
        expect(order.couponCode).toBe(c.code);
        expect(order.discountTotal).toBe(5_000);
        expect(order.grandTotal).toBe(15_000);
      },
      { shipping: 'free', tax: 'none' }
    );
  });

  it('a free-delivery code zeroes the carriage, not the goods', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ quantity: 1, price: '100.00' });
        const c = await makeCoupon({ discountType: 'free_shipping', discountValue: 0 });

        const quote = await quoteCheckout(f.userId, {
          addressId: f.addressId,
          couponCode: c.code,
        });

        expect(quote.subtotal).toBe(10_000);
        expect(quote.shippingTotal).toBe(0);
        // The saving is the carriage that would have been charged.
        expect(quote.discountTotal).toBe(4_900);
        expect(quote.grandTotal).toBe(10_000);
      },
      { shipping: 'flat', shippingFlat: '4900', tax: 'none' }
    );
  });

  it('claims exactly one use, and only when an order is placed', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ quantity: 1, price: '100.00' });
        const c = await makeCoupon({ usageLimit: 3 });

        // Quoting is read-only. A customer refreshing checkout must not burn
        // a use of a limited code without ever buying anything.
        await quoteCheckout(f.userId, { addressId: f.addressId, couponCode: c.code });
        await quoteCheckout(f.userId, { addressId: f.addressId, couponCode: c.code });

        let [after] = await db().select().from(coupons).where(eq(coupons.id, c.id));
        expect(after.usageCount).toBe(0);

        await checkout(f.userId, { addressId: f.addressId, couponCode: c.code }, `op-${randomUUID()}`);

        [after] = await db().select().from(coupons).where(eq(coupons.id, c.id));
        expect(after.usageCount).toBe(1);
      },
      { shipping: 'free', tax: 'none' }
    );
  });

  it('refuses a second order on a once-per-customer code', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ quantity: 1, price: '100.00', stock: 10 });
        const c = await makeCoupon({ perUserLimit: 1 });

        await checkout(f.userId, { addressId: f.addressId, couponCode: c.code }, `op-${randomUUID()}`);

        const second = await validateCoupon({
          code: c.code,
          userId: f.userId,
          subtotal: minor(10_000),
          currency: 'INR',
        });
        expect(second).toMatchObject({ accepted: false, reason: 'per_user_limit_reached' });
      },
      { shipping: 'free', tax: 'none' }
    );
  });

  it('refuses to place when the code stopped being valid after the quote', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ quantity: 1, price: '100.00' });
        const c = await makeCoupon({ usageLimit: 1 });

        // Quoted while valid, then claimed by somebody else.
        await quoteCheckout(f.userId, { addressId: f.addressId, couponCode: c.code });
        await db()
          .update(coupons)
          .set({ usageCount: sql`${coupons.usageCount} + 1` })
          .where(eq(coupons.id, c.id));

        // Charging full price silently would be worse: the customer clicked a
        // button showing the discounted number.
        await expect(
          checkout(f.userId, { addressId: f.addressId, couponCode: c.code }, `op-${randomUUID()}`)
        ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });

        expect(await db().select().from(orders)).toHaveLength(0);
      },
      { shipping: 'free', tax: 'none' }
    );
  });

  it('places at full price when no code is given', async () => {
    await configuredCheckout(
      async () => {
        const f = await createCheckoutFixture({ quantity: 1, price: '100.00' });
        const placed = await checkout(f.userId, { addressId: f.addressId }, `op-${randomUUID()}`);

        const [order] = await db().select().from(orders).where(eq(orders.id, placed.order.orderId));
        expect(order.couponCode).toBeNull();
        expect(order.discountTotal).toBe(0);
      },
      { shipping: 'free', tax: 'none' }
    );
  });
});
