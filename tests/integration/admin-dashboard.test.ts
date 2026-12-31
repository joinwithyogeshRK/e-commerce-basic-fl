import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/core/db/client';
import { minor, toNumericString } from '@/core/money';
import { orders } from '@/modules/orders/schema';
import {
  getDashboardCounts,
  getDashboardRevenue,
  listOrdersAwaitingDispatch,
} from '@/modules/platform/dashboard';
import { ensureRoles, resetDatabase, teardown } from '../helpers/db';

/**
 * The overview screen's numbers.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * Every figure here is a count or a sum that renders as a plain number with
 * no way for a reader to tell whether it is right. The screen it feeds is
 * the one a non-technical operator trusts to say what is left to do today,
 * so a count that is quietly off by a category — counting cancelled orders
 * as unpaid, counting a shipped parcel as still needing packing — sends
 * someone to do work that is already done, or hides work that is not.
 *
 * The previous version of that screen counted the six rows it had loaded
 * and labelled the result as a property of the whole shop. These tests fix
 * the fixture so that a page-sized count and a table-sized count cannot
 * agree by accident.
 */

const db = () => getDb();

let n = 0;
/** One order, with exactly the states the dashboard sorts on. */
async function placeOrder(fields: {
  payment: 'unpaid' | 'paid' | 'partially_refunded' | 'refunded' | 'failed';
  fulfillment?:
    | 'paid'
    | 'processing'
    | 'ready_to_ship'
    | 'shipped'
    | 'in_transit'
    | 'out_for_delivery'
    | 'delivered'
    | null;
  status?: 'pending' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled' | 'returned';
  total: number;
  currency?: string;
  placedAt?: Date;
  name?: string;
}) {
  n += 1;
  const total = minor(fields.total);
  const [row] = await db()
    .insert(orders)
    .values({
      orderNumber: `AO-TEST-${String(n).padStart(4, '0')}`,
      status: fields.status ?? 'pending',
      paymentStatus: fields.payment,
      fulfillmentStatus: fields.fulfillment ?? null,
      currency: fields.currency ?? 'INR',
      subtotal: total,
      discountTotal: minor(0),
      shippingTotal: minor(0),
      taxTotal: minor(0),
      grandTotal: total,
      shippingAddress: { fullName: fields.name ?? 'Test Customer' },
      placedAt: fields.placedAt ?? new Date(),
    })
    .returning({ orderNumber: orders.orderNumber });
  return row;
}

beforeAll(ensureRoles);
beforeEach(async () => {
  await resetDatabase();
  n = 0;
});
afterAll(teardown);

describe('money taken', () => {
  it('sums only orders whose money actually arrived', async () => {
    await placeOrder({ payment: 'paid', total: 100_000 });
    await placeOrder({ payment: 'paid', total: 50_000 });
    // None of these are money in the bank.
    await placeOrder({ payment: 'unpaid', total: 999_900 });
    await placeOrder({ payment: 'failed', total: 999_900 });
    await placeOrder({ payment: 'refunded', total: 999_900 });

    const [line, ...rest] = await getDashboardRevenue();
    expect(rest).toEqual([]);
    expect(line.currency).toBe('INR');
    expect(line.orders).toBe(2);
    expect(toNumericString(line.total)).toBe('1500.00');
  });

  it('counts a partial refund as a sale, not as nothing', async () => {
    await placeOrder({ payment: 'partially_refunded', total: 80_000 });
    const [line] = await getDashboardRevenue();
    expect(line.orders).toBe(1);
    expect(toNumericString(line.total)).toBe('800.00');
  });

  it('never adds two currencies together', async () => {
    await placeOrder({ payment: 'paid', total: 100_000, currency: 'INR' });
    await placeOrder({ payment: 'paid', total: 20_000, currency: 'USD' });

    const lines = await getDashboardRevenue();
    expect(lines).toHaveLength(2);
    const byCurrency = Object.fromEntries(lines.map((l) => [l.currency, toNumericString(l.total)]));
    expect(byCurrency).toEqual({ INR: '1000.00', USD: '200.00' });
  });

  it('reports nothing rather than zero when no order has been paid for', async () => {
    await placeOrder({ payment: 'unpaid', total: 100_000 });
    expect(await getDashboardRevenue()).toEqual([]);
  });
});

describe('the work queue', () => {
  it('separates what needs packing from what is already with the courier', async () => {
    await placeOrder({ payment: 'paid', fulfillment: 'paid', total: 1000 });
    await placeOrder({ payment: 'paid', fulfillment: 'processing', total: 1000 });
    await placeOrder({ payment: 'paid', fulfillment: 'ready_to_ship', total: 1000 });
    await placeOrder({ payment: 'paid', fulfillment: 'shipped', total: 1000 });
    await placeOrder({ payment: 'paid', fulfillment: 'out_for_delivery', total: 1000 });
    await placeOrder({ payment: 'paid', fulfillment: 'delivered', total: 1000 });

    const counts = await getDashboardCounts();
    expect(counts.awaitingDispatch).toBe(3);
    expect(counts.inTransit).toBe(2);
  });

  it('does not count a cancelled order as a customer who failed to pay', async () => {
    await placeOrder({ payment: 'unpaid', status: 'pending', total: 1000 });
    await placeOrder({ payment: 'unpaid', status: 'cancelled', total: 1000 });
    await placeOrder({ payment: 'unpaid', status: 'returned', total: 1000 });

    const counts = await getDashboardCounts();
    expect(counts.neverPaid).toBe(1);
    expect(counts.totalOrders).toBe(3);
  });

  it('counts the whole table, not one page of it', async () => {
    for (let i = 0; i < 25; i += 1) {
      await placeOrder({ payment: 'paid', fulfillment: 'paid', total: 1000 });
    }
    // The bug this replaces: a count derived from the six most recent rows.
    expect((await getDashboardCounts()).awaitingDispatch).toBe(25);
  });

  it('lists the order that has been waiting longest first', async () => {
    const old = new Date('2026-01-05T10:00:00Z');
    const recent = new Date('2026-06-05T10:00:00Z');
    await placeOrder({ payment: 'paid', fulfillment: 'paid', total: 1000, placedAt: recent, name: 'Newer' });
    await placeOrder({ payment: 'paid', fulfillment: 'paid', total: 1000, placedAt: old, name: 'Older' });
    // Not in the queue at all — already gone.
    await placeOrder({ payment: 'paid', fulfillment: 'shipped', total: 1000, placedAt: old, name: 'Shipped' });

    const queue = await listOrdersAwaitingDispatch(10);
    expect(queue.map((o) => o.customerName)).toEqual(['Older', 'Newer']);
  });

  it('shows the customer name the shipping label will carry', async () => {
    await placeOrder({ payment: 'paid', fulfillment: 'paid', total: 1000, name: 'Asha Menon' });
    const [row] = await listOrdersAwaitingDispatch(10);
    expect(row.customerName).toBe('Asha Menon');
    expect(toNumericString(row.grandTotal)).toBe('10.00');
  });
});

describe('an empty shop', () => {
  it('reports zeros rather than throwing', async () => {
    const counts = await getDashboardCounts();
    expect(counts).toEqual({
      totalOrders: 0,
      awaitingDispatch: 0,
      inTransit: 0,
      neverPaid: 0,
      openReturns: 0,
      pendingReviews: 0,
    });
    expect(await listOrdersAwaitingDispatch()).toEqual([]);
  });
});
