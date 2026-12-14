CREATE TYPE "public"."attribute_scope" AS ENUM('descriptive', 'variant_option');--> statement-breakpoint
CREATE TYPE "public"."media_role" AS ENUM('gallery', 'swatch', 'lifestyle', 'size_chart');--> statement-breakpoint
CREATE TYPE "public"."product_type" AS ENUM('apparel', 'footwear', 'accessory', 'other');--> statement-breakpoint
CREATE TABLE "collection_products" (
	"collection_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_products_collection_id_product_id_pk" PRIMARY KEY("collection_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "collections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" varchar(140) NOT NULL,
	"title" varchar(200) NOT NULL,
	"description" text,
	"hero_image_url" text,
	"is_active" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"seo_title" varchar(200),
	"seo_description" varchar(320),
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "product_categories" DROP CONSTRAINT "product_categories_category_id_categories_id_fk";
--> statement-breakpoint
ALTER TABLE "product_variants" DROP CONSTRAINT "product_variants_seller_id_sellers_id_fk";
--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_seller_id_sellers_id_fk";
--> statement-breakpoint
ALTER TABLE "warehouses" DROP CONSTRAINT "warehouses_seller_id_sellers_id_fk";
--> statement-breakpoint
ALTER TABLE "order_items" DROP CONSTRAINT "order_items_seller_id_sellers_id_fk";
--> statement-breakpoint
ALTER TABLE "returns" DROP CONSTRAINT "returns_seller_id_sellers_id_fk";
--> statement-breakpoint
ALTER TABLE "shipments" DROP CONSTRAINT "shipments_seller_id_sellers_id_fk";
--> statement-breakpoint
DROP INDEX "user_roles_seller_idx";--> statement-breakpoint
DROP INDEX "brands_name_idx";--> statement-breakpoint
DROP INDEX "product_variants_seller_sku_uq";--> statement-breakpoint
DROP INDEX "products_seller_idx";--> statement-breakpoint
DROP INDEX "products_active_created_idx";--> statement-breakpoint
DROP INDEX "order_items_seller_idx";--> statement-breakpoint
DROP INDEX "returns_seller_idx";--> statement-breakpoint
DROP INDEX "shipments_seller_idx";--> statement-breakpoint
DROP INDEX "product_attribute_values_lookup_idx";--> statement-breakpoint
DROP INDEX "product_variants_product_idx";--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "seller_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "image_url" text;--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "seo_title" varchar(200);--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "seo_description" varchar(320);--> statement-breakpoint
ALTER TABLE "product_attributes" ADD COLUMN "scope" "attribute_scope" DEFAULT 'descriptive' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_attributes" ADD COLUMN "is_filterable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_attributes" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "storage_key" text;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "role" "media_role" DEFAULT 'gallery' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "is_primary" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_images" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "short_description" varchar(400);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "product_type" "product_type" DEFAULT 'apparel' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "on_sale" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "seo_title" varchar(200);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "seo_description" varchar(320);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
          setweight(to_tsvector('simple', coalesce(short_description, '')), 'B') ||
          setweight(to_tsvector('simple', coalesce(description, '')), 'C')) STORED;--> statement-breakpoint
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_products" ADD CONSTRAINT "collection_products_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_products_product_idx" ON "collection_products" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "collection_products_order_idx" ON "collection_products" USING btree ("collection_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "collections_slug_uq" ON "collections" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "collections_active_idx" ON "collections" USING btree ("is_active","position");--> statement-breakpoint
ALTER TABLE "product_categories" ADD CONSTRAINT "product_categories_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "categories_active_idx" ON "categories" USING btree ("is_active","position");--> statement-breakpoint
CREATE INDEX "product_attributes_filterable_idx" ON "product_attributes" USING btree ("is_filterable") WHERE "product_attributes"."is_filterable" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "product_categories_one_primary_uq" ON "product_categories" USING btree ("product_id") WHERE "product_categories"."is_primary" = true;--> statement-breakpoint
CREATE INDEX "product_images_variant_idx" ON "product_images" USING btree ("variant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "product_images_one_primary_uq" ON "product_images" USING btree ("product_id") WHERE "product_images"."is_primary" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "product_variants_sku_uq" ON "product_variants" USING btree ("sku") WHERE "product_variants"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "product_variants_active_idx" ON "product_variants" USING btree ("product_id") WHERE "product_variants"."is_active" = true;--> statement-breakpoint
CREATE INDEX "products_status_idx" ON "products" USING btree ("status");--> statement-breakpoint
CREATE INDEX "products_live_created_idx" ON "products" USING btree ("status","created_at","id") WHERE "products"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "products_price_idx" ON "products" USING btree ("min_price") WHERE "products"."status" = 'active';--> statement-breakpoint
CREATE INDEX "products_sale_idx" ON "products" USING btree ("on_sale") WHERE "products"."on_sale" = true;--> statement-breakpoint
CREATE INDEX "products_search_idx" ON "products" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "returns_status_idx" ON "returns" USING btree ("status");--> statement-breakpoint
CREATE INDEX "shipments_status_idx" ON "shipments" USING btree ("status");--> statement-breakpoint
CREATE INDEX "product_attribute_values_lookup_idx" ON "product_attribute_values" USING btree ("attribute_id","value","product_id");--> statement-breakpoint
CREATE INDEX "product_variants_product_idx" ON "product_variants" USING btree ("product_id","position");--> statement-breakpoint
ALTER TABLE "user_roles" DROP COLUMN "seller_id";--> statement-breakpoint
ALTER TABLE "product_variants" DROP COLUMN "seller_id";--> statement-breakpoint
ALTER TABLE "warehouses" DROP COLUMN "seller_id";--> statement-breakpoint
ALTER TABLE "order_items" DROP COLUMN "seller_id";--> statement-breakpoint
ALTER TABLE "returns" DROP COLUMN "seller_id";--> statement-breakpoint
ALTER TABLE "shipments" DROP COLUMN "seller_id";--> statement-breakpoint
ALTER TABLE "audit_logs" DROP COLUMN "seller_id";--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_depth_bounded" CHECK ("categories"."depth" >= 0 AND "categories"."depth" <= 5);--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_not_own_parent" CHECK ("categories"."parent_id" IS NULL OR "categories"."parent_id" <> "categories"."id");--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_price_non_negative" CHECK ("product_variants"."price" >= 0);--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_compare_at_above_price" CHECK ("product_variants"."compare_at_price" IS NULL OR "product_variants"."compare_at_price" > "product_variants"."price");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_price_non_negative" CHECK ("products"."min_price" IS NULL OR "products"."min_price" >= 0);--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_price_range_ordered" CHECK ("products"."min_price" IS NULL OR "products"."max_price" IS NULL OR "products"."max_price" >= "products"."min_price");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_publishable_fields" CHECK ("products"."status" <> 'active' OR ("products"."published_at" IS NOT NULL AND "products"."description" IS NOT NULL AND "products"."min_price" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_archived_consistency" CHECK ("products"."status" <> 'archived' OR "products"."archived_at" IS NOT NULL);