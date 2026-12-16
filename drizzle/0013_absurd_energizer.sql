CREATE TABLE "shipment_dispatches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shipment_id" uuid NOT NULL,
	"provider" varchar(32) NOT NULL,
	"provider_order_id" varchar(64),
	"provider_shipment_id" varchar(64),
	"awb_code" varchar(64),
	"courier_name" varchar(120),
	"courier_company_id" integer,
	"label_url" text,
	"manifest_url" text,
	"pickup_scheduled_at" timestamp with time zone,
	"last_synced_at" timestamp with time zone,
	"provider_payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shipment_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shipment_id" uuid NOT NULL,
	"status" varchar(120) NOT NULL,
	"description" text,
	"location" varchar(180),
	"occurred_at" timestamp with time zone NOT NULL,
	"raw" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shipment_dispatches" ADD CONSTRAINT "shipment_dispatches_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_events" ADD CONSTRAINT "shipment_events_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_dispatches_shipment_uq" ON "shipment_dispatches" USING btree ("shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_dispatches_awb_uq" ON "shipment_dispatches" USING btree ("provider","awb_code");--> statement-breakpoint
CREATE INDEX "shipment_dispatches_provider_shipment_idx" ON "shipment_dispatches" USING btree ("provider","provider_shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_events_dedupe_uq" ON "shipment_events" USING btree ("shipment_id","status","occurred_at");--> statement-breakpoint
CREATE INDEX "shipment_events_shipment_idx" ON "shipment_events" USING btree ("shipment_id","occurred_at");