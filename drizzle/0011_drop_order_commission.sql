-- Phase 6 checkout and orders — DESTRUCTIVE half.
--
-- `order_items.commission_bps` is a marketplace leftover. Atlas & Oak owns
-- and sells its own stock; there is no seller to pay a commission to, nothing
-- ever wrote a non-zero value, and no code reads it.
--
-- Verified before authoring: every existing row holds the default 0, so no
-- information is lost.
--
-- ROLLBACK
--   ALTER TABLE "order_items"
--     ADD COLUMN "commission_bps" integer NOT NULL DEFAULT 0;
-- The restored column is zero for every row, which is what it held.

ALTER TABLE "order_items" DROP COLUMN "commission_bps";
