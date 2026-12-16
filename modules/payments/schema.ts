import { relations } from 'drizzle-orm';
import { index, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core';
import { money, primaryId, timestamps } from '@/core/db/types';
import { orders } from '@/modules/orders/schema';

/**
 * Where a payment attempt has got to.
 *
 * `created` is an intent that exists at the provider and nowhere else yet.
 * `captured` is the only state that may ever move an order to paid, and it is
 * reachable only from a signature-verified provider event.
 */
export const paymentAttemptStatusEnum = pgEnum('payment_attempt_status', [
  'created',
  'authorized',
  'captured',
  'failed',
  'refunded',
]);

/**
 * A payment attempt against one of our orders.
 *
 * Separate from `orders.payment_status` on purpose. That column is the
 * answer to "is this order paid"; this table is the evidence for how that
 * answer was reached — which provider, which provider-side ids, what the
 * provider said, and when. An order can accumulate several attempts (a
 * declined card, then a successful one) and the order row should not try to
 * carry that history.
 *
 * Nothing here is written from a browser. Rows are created server-side when
 * an intent is opened, and only ever advanced by a webhook whose signature
 * verified.
 */
export const paymentAttempts = pgTable(
  'payment_attempts',
  {
    id: primaryId(),

    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),

    /** `razorpay` today. A column rather than an enum so a second provider
     *  does not need a migration to the type. */
    provider: varchar('provider', { length: 32 }).notNull(),

    /** The provider's order handle — `order_xxx` for Razorpay. Unique per
     *  provider so a replayed webhook cannot create a second attempt. */
    providerOrderId: varchar('provider_order_id', { length: 128 }).notNull(),

    /** The provider's payment handle — `pay_xxx`. Null until one exists. */
    providerPaymentId: varchar('provider_payment_id', { length: 128 }),

    status: paymentAttemptStatusEnum('status').notNull().default('created'),

    /** What we asked the provider to collect, in minor units. Stored so a
     *  webhook claiming a different amount can be refused rather than
     *  trusted. */
    amount: money('amount').notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),

    /** The provider's own description of a failure. Never shown to a
     *  customer — it names our configuration as often as their card. */
    failureReason: text('failure_reason'),

    /** The verified event payload, kept for reconciliation and disputes. */
    providerPayload: jsonb('provider_payload'),

    ...timestamps,
  },
  (t) => [
    index('payment_attempts_order_idx').on(t.orderId),
    uniqueIndex('payment_attempts_provider_order_uq').on(t.provider, t.providerOrderId),
    index('payment_attempts_status_idx').on(t.status),
  ]
);

export const paymentAttemptsRelations = relations(paymentAttempts, ({ one }) => ({
  order: one(orders, { fields: [paymentAttempts.orderId], references: [orders.id] }),
}));
