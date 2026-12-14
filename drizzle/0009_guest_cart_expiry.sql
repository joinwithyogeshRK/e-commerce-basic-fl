-- Guest cart and wishlist retention.
--
-- RETENTION RULE
--   A guest cart and a guest wishlist are kept for 60 DAYS FROM CREATION,
--   which is exactly the lifetime of the `ao_guest_cart` cookie that is the
--   only way to reach them. By the time `expires_at` passes, the cookie has
--   certainly expired in the browser, so deletion can never take a cart a
--   shopper could still have opened. Deleting on inactivity instead would
--   risk exactly that.
--
--   A cart or wishlist owned by a signed-in customer has `expires_at = NULL`
--   and is NEVER expired by the cleanup job. It belongs to an account.
--
-- This migration also repairs snapshot drift: 0008 was authored as a custom
-- migration, so drizzle-kit's snapshot was never updated and still described
-- the pre-Phase-5 schema (`wishlist_items.variant_id`,
-- `carts.anonymous_token`). The accompanying 0009 snapshot is a faithful
-- capture of the real schema, so `db:generate` works again.
--
-- ROLLBACK
--   DROP INDEX IF EXISTS "wishlists_guest_expiry_idx";
--   DROP INDEX IF EXISTS "carts_guest_expiry_idx";
--   ALTER TABLE "wishlists" DROP COLUMN "expires_at";
--   UPDATE "carts" SET "expires_at" = NULL WHERE "user_id" IS NULL;
--   (and restore drizzle/meta/0008_snapshot.json as the head snapshot)
-- Rolling back loses the recorded expiry dates; it does not delete any cart,
-- wishlist or item.

ALTER TABLE "wishlists" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;--> statement-breakpoint

-- Backfill. `carts.expires_at` has existed since the first migration but was
-- never written, so every guest cart currently has no recorded expiry and
-- would otherwise be retained forever.
UPDATE "carts"
   SET "expires_at" = "created_at" + interval '60 days'
 WHERE "user_id" IS NULL
   AND "expires_at" IS NULL;--> statement-breakpoint

UPDATE "wishlists"
   SET "expires_at" = "created_at" + interval '60 days'
 WHERE "user_id" IS NULL
   AND "expires_at" IS NULL;--> statement-breakpoint

-- Partial indexes: the cleanup job scans only guest rows that carry an
-- expiry, so the index stays small regardless of how many account carts exist.
CREATE INDEX IF NOT EXISTS "carts_guest_expiry_idx"
  ON "carts" ("expires_at")
  WHERE "user_id" IS NULL AND "expires_at" IS NOT NULL;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "wishlists_guest_expiry_idx"
  ON "wishlists" ("expires_at")
  WHERE "user_id" IS NULL AND "expires_at" IS NOT NULL;
