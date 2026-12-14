-- Phase 5: server-backed cart and wishlist.
--
-- Three corrections, all verified against empty tables (carts, cart_items,
-- wishlists and wishlist_items each held 0 rows when this was authored, so no
-- customer data is affected on any environment created so far).
--
-- 1. carts.anonymous_token -> anonymous_token_hash
--    The guest cookie value was stored in plaintext. It is a bearer token: a
--    database dump therefore handed over working guest carts. It is now
--    stored as a SHA-256 hash, matching sessions.token_hash. Any pre-existing
--    plaintext value is useless under the new scheme and is nulled rather
--    than left to look like a valid hash; the CHECK below then deletes carts
--    that would have no owner at all. (Zero rows in practice.)
--
-- 2. wishlists.user_id becomes nullable, plus a guest token column
--    It was NOT NULL, which made a guest wishlist impossible. Carts already
--    supported guests; wishlists now match.
--
-- 3. wishlist_items.variant_id -> product_id
--    A wishlist saves a PRODUCT. Requiring a variant forced a size decision
--    at save time and made one dress with three lengths occupy three rows.
--    Nothing in the codebase consumed wishlist_items, so this is a reshape of
--    unused scaffolding rather than a data migration.
--
-- ROLLBACK
--   ALTER TABLE "carts" RENAME COLUMN "anonymous_token_hash" TO "anonymous_token";
--   ALTER TABLE "wishlists" DROP COLUMN "anonymous_token_hash";
--   DELETE FROM "wishlists" WHERE "user_id" IS NULL;
--   ALTER TABLE "wishlists" ALTER COLUMN "user_id" SET NOT NULL;
--   ALTER TABLE "wishlist_items" DROP COLUMN "product_id";
--   ALTER TABLE "wishlist_items" ADD COLUMN "variant_id" uuid NOT NULL
--     REFERENCES "product_variants"("id") ON DELETE CASCADE;
--   (plus recreating the indexes and constraints dropped below)
-- Rolling back discards any guest wishlist and every saved product, because
-- the old shape cannot represent either.

/* ---------- 1. guest cart token ---------- */

ALTER TABLE "carts" DROP CONSTRAINT IF EXISTS "carts_owner_present";--> statement-breakpoint
DROP INDEX IF EXISTS "carts_anonymous_token_uq";--> statement-breakpoint

ALTER TABLE "carts" RENAME COLUMN "anonymous_token" TO "anonymous_token_hash";--> statement-breakpoint

-- Plaintext tokens cannot be converted into matching hashes, so they are
-- discarded. Guest carts left with no owner are then removed by the CHECK.
UPDATE "carts" SET "anonymous_token_hash" = NULL WHERE "anonymous_token_hash" IS NOT NULL;--> statement-breakpoint
DELETE FROM "carts" WHERE "user_id" IS NULL AND "anonymous_token_hash" IS NULL;--> statement-breakpoint

CREATE UNIQUE INDEX "carts_anonymous_token_uq" ON "carts" ("anonymous_token_hash")
  WHERE "anonymous_token_hash" IS NOT NULL;--> statement-breakpoint

ALTER TABLE "carts" ADD CONSTRAINT "carts_owner_present"
  CHECK ("user_id" IS NOT NULL OR "anonymous_token_hash" IS NOT NULL);--> statement-breakpoint

/* ---------- 2. guest wishlist ---------- */

ALTER TABLE "wishlists" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint

ALTER TABLE "wishlists" ADD COLUMN "anonymous_token_hash" varchar(64);--> statement-breakpoint

CREATE UNIQUE INDEX "wishlists_one_per_user_uq" ON "wishlists" ("user_id")
  WHERE "user_id" IS NOT NULL;--> statement-breakpoint

CREATE UNIQUE INDEX "wishlists_anonymous_token_uq" ON "wishlists" ("anonymous_token_hash")
  WHERE "anonymous_token_hash" IS NOT NULL;--> statement-breakpoint

ALTER TABLE "wishlists" ADD CONSTRAINT "wishlists_owner_present"
  CHECK ("user_id" IS NOT NULL OR "anonymous_token_hash" IS NOT NULL);--> statement-breakpoint

/* ---------- 3. wishlist items become product-level ---------- */

DROP INDEX IF EXISTS "wishlist_items_uq";--> statement-breakpoint

-- Dropped rather than converted: a variant does not imply which product the
-- shopper meant to save once the variant itself may have been removed, and
-- the table is empty. Converting would be inventing intent.
DELETE FROM "wishlist_items";--> statement-breakpoint

ALTER TABLE "wishlist_items" DROP COLUMN "variant_id";--> statement-breakpoint

ALTER TABLE "wishlist_items" ADD COLUMN "product_id" uuid NOT NULL
  REFERENCES "products"("id") ON DELETE CASCADE;--> statement-breakpoint

CREATE UNIQUE INDEX "wishlist_items_uq" ON "wishlist_items" ("wishlist_id", "product_id");--> statement-breakpoint

CREATE INDEX "wishlist_items_product_idx" ON "wishlist_items" ("product_id");
