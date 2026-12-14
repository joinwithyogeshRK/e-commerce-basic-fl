-- Phase 6 checkout and orders — ADDITIVE half.
--
-- Split from 0011 so neither diff contains both an add and a drop on
-- `order_items`; drizzle-kit otherwise cannot tell a new column from a rename
-- and blocks on an interactive prompt. It is also the safer deployment order:
-- 0010 is backward compatible with the previous code and can ship first.
--
--  * orders.email becomes NULLABLE. It was NOT NULL, which is wrong for a
--    business whose only authentication factor is a phone number — most
--    customers have no email on file, and the previous code would have forced
--    a placeholder into the column.
--  * orders.phone records the contact number actually used.
--  * orders.reservation_expires_at drives the unpaid-order expiry sweep.
--  * order_items.variant_options snapshots the exact option tuple purchased.
--  * addresses.landmark — Indian addresses are routinely found by landmark.
--
-- No data is deleted and no existing value changes. Existing orders keep
-- their email and simply gain NULL in the new columns.
--
-- ROLLBACK
--   DROP INDEX "orders_awaiting_payment_idx";
--   ALTER TABLE "orders" DROP COLUMN "reservation_expires_at", DROP COLUMN "phone";
--   ALTER TABLE "order_items" DROP COLUMN "variant_options";
--   ALTER TABLE "addresses" DROP COLUMN "landmark";
--   -- Only safe if every row still has an email:
--   ALTER TABLE "orders" ALTER COLUMN "email" SET NOT NULL;

ALTER TABLE "orders" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "addresses" ADD COLUMN "landmark" varchar(200);--> statement-breakpoint
ALTER TABLE "order_items" ADD COLUMN "variant_options" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "phone" varchar(32);--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "reservation_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "orders_awaiting_payment_idx" ON "orders" USING btree ("reservation_expires_at") WHERE "orders"."status" = 'pending' AND "orders"."reservation_expires_at" IS NOT NULL;
