CREATE TYPE "public"."home_section_kind" AS ENUM('hero', 'category_band', 'promo_banner', 'product_grid', 'spotlight', 'discover', 'reviews', 'feed', 'editorial', 'style_pills', 'marquee');--> statement-breakpoint
CREATE TABLE "home_sections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "home_section_kind" NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"is_visible" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "home_sections" ADD CONSTRAINT "home_sections_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "home_sections_order_idx" ON "home_sections" USING btree ("position");--> statement-breakpoint
CREATE UNIQUE INDEX "home_sections_position_uq" ON "home_sections" USING btree ("position");