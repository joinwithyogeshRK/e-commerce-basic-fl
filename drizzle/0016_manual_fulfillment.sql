-- Manual Shiprocket fulfilment.
--
-- Additive only. The previous implementation's tables (shipment_dispatches,
-- shipment_events) are left in place rather than dropped: they are empty, no
-- code references them any more, and dropping tables in the same migration
-- that adds the replacement turns a reversible change into an irreversible
-- one. They can go in a later migration once this has run in production.

CREATE TYPE "public"."fulfillment_status" AS ENUM(
  'paid', 'processing', 'ready_to_ship', 'shipped', 'in_transit',
  'out_for_delivery', 'delivered', 'cancelled', 'rto', 'returned'
);--> statement-breakpoint

-- Nullable, and that null is the rule: an unpaid order has no fulfilment
-- status, so it cannot enter the shipping workflow.
ALTER TABLE "orders" ADD COLUMN "fulfillment_status" "fulfillment_status";--> statement-breakpoint

CREATE TABLE "order_fulfillments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"weight_grams" integer,
	"length_cm" integer,
	"width_cm" integer,
	"height_cm" integer,
	"provider_order_id" varchar(64),
	"awb_code" varchar(64),
	"courier_name" varchar(120),
	"tracking_url" text,
	"shipped_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"notes" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_fulfillments_weight_positive" CHECK ("weight_grams" IS NULL OR "weight_grams" > 0),
	CONSTRAINT "order_fulfillments_dimensions_positive" CHECK (
	  ("length_cm" IS NULL OR "length_cm" > 0)
	  AND ("width_cm" IS NULL OR "width_cm" > 0)
	  AND ("height_cm" IS NULL OR "height_cm" > 0)
	)
);--> statement-breakpoint

CREATE TABLE "fulfillment_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"from_status" "fulfillment_status",
	"to_status" "fulfillment_status" NOT NULL,
	"note" text,
	"actor_user_id" uuid,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint

ALTER TABLE "order_fulfillments" ADD CONSTRAINT "order_fulfillments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_fulfillments" ADD CONSTRAINT "order_fulfillments_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_events" ADD CONSTRAINT "fulfillment_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fulfillment_events" ADD CONSTRAINT "fulfillment_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint

CREATE UNIQUE INDEX "order_fulfillments_order_uq" ON "order_fulfillments" USING btree ("order_id");--> statement-breakpoint
-- One airway bill belongs to one order. Two orders sharing an AWB means a
-- customer is told their parcel was delivered to somebody else.
CREATE UNIQUE INDEX "order_fulfillments_awb_uq" ON "order_fulfillments" USING btree ("awb_code");--> statement-breakpoint
CREATE INDEX "order_fulfillments_awb_idx" ON "order_fulfillments" USING btree ("awb_code");--> statement-breakpoint
CREATE INDEX "fulfillment_events_order_idx" ON "fulfillment_events" USING btree ("order_id","created_at");--> statement-breakpoint

-- Orders already paid predate the fulfilment pipeline. Admit them at `paid`
-- so they appear in the admin queue, except the one already delivered, which
-- is given its real state rather than being sent back to the start.
UPDATE "orders" SET "fulfillment_status" = 'delivered'
  WHERE "payment_status" = 'paid' AND "status" = 'delivered';--> statement-breakpoint
UPDATE "orders" SET "fulfillment_status" = 'paid'
  WHERE "payment_status" = 'paid' AND "fulfillment_status" IS NULL;
