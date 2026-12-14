-- Trigram matching for typo-tolerant search. Must exist before the index below.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint

-- Rebuild the search vector with the `english` configuration so the stemmer
-- folds plurals ("shirts" -> "shirt"). A generated column's expression cannot
-- be altered in place, so it is dropped and re-added.
--
-- Dropping the column also drops every index that depends on it, including
-- products_search_idx. It is recreated explicitly below: drizzle-kit's diff
-- does not notice the implicit drop, so leaving this to the generator would
-- have silently removed the GIN index and turned every catalogue search into
-- a sequential scan.
ALTER TABLE "products" DROP COLUMN "search_vector";--> statement-breakpoint

ALTER TABLE "products" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(short_description, '')), 'B') ||
          setweight(to_tsvector('english', coalesce(description, '')), 'C')) STORED;--> statement-breakpoint

CREATE INDEX "products_search_idx" ON "products" USING gin ("search_vector");--> statement-breakpoint

CREATE INDEX "products_title_trgm_idx" ON "products" USING gin ("title" gin_trgm_ops);
