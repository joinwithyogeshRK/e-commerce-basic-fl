DROP TABLE "seller_status_history" CASCADE;--> statement-breakpoint
DROP TABLE "sellers" CASCADE;--> statement-breakpoint
ALTER TABLE "product_attributes" DROP COLUMN "is_variant_defining";--> statement-breakpoint
ALTER TABLE "products" DROP COLUMN "seller_id";--> statement-breakpoint
DROP TYPE "public"."seller_status";