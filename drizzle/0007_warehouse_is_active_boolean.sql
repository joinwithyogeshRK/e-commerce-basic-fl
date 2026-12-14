-- `warehouses.is_active` was declared `integer` while every other flag in the
-- schema is `boolean`. Corrected here as identified in the architecture audit.
--
-- drizzle-kit generated a bare `SET DATA TYPE boolean`, which fails twice over:
-- Postgres has no implicit integer -> boolean cast, and the existing DEFAULT 1
-- cannot be cast either. The default is therefore dropped first, the column is
-- converted with an explicit USING expression, and the new default is applied
-- afterwards. Any non-zero value is treated as active, which matches how the
-- column was written (always 1).
--
-- Data preserved: no rows are deleted and no warehouse changes state.
--
-- ROLLBACK:
--   ALTER TABLE "warehouses" ALTER COLUMN "is_active" DROP DEFAULT;
--   ALTER TABLE "warehouses" ALTER COLUMN "is_active" SET DATA TYPE integer
--     USING (CASE WHEN "is_active" THEN 1 ELSE 0 END);
--   ALTER TABLE "warehouses" ALTER COLUMN "is_active" SET DEFAULT 1;

ALTER TABLE "warehouses" ALTER COLUMN "is_active" DROP DEFAULT;--> statement-breakpoint

ALTER TABLE "warehouses"
  ALTER COLUMN "is_active" SET DATA TYPE boolean
  USING ("is_active" <> 0);--> statement-breakpoint

ALTER TABLE "warehouses" ALTER COLUMN "is_active" SET DEFAULT true;
