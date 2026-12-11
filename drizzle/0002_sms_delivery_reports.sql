CREATE TYPE "public"."sms_delivery_status" AS ENUM('pending', 'provider_accepted', 'delivered', 'failed', 'unknown');--> statement-breakpoint
CREATE TABLE "sms_delivery_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" varchar(40) NOT NULL,
	"provider_message_id" varchar(128) NOT NULL,
	"challenge_id" uuid,
	"raw_status" varchar(40) NOT NULL,
	"status" "sms_delivery_status" NOT NULL,
	"status_description" varchar(300),
	"failure_reason" varchar(300),
	"delivery_attempt" integer,
	"post_attempt" integer,
	"event_at" timestamp with time zone,
	"event_fingerprint" varchar(64) NOT NULL,
	"authenticated" boolean DEFAULT false NOT NULL,
	"applied" boolean DEFAULT false NOT NULL,
	"ignored_reason" varchar(80),
	"source_ip" varchar(45),
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
--> remap legacy free-text values before the type change.
--> The previous column was an unconstrained varchar written straight from the
--> provider result, so it holds 'sent' and 'queued' — neither of which exists
--> in the new enum. Casting without this step fails with invalid_text_representation
--> on any pre-existing row.
ALTER TABLE "otp_challenges" ALTER COLUMN "delivery_status" DROP DEFAULT;--> statement-breakpoint
UPDATE "otp_challenges" SET "delivery_status" = 'provider_accepted' WHERE "delivery_status" IN ('sent', 'queued');--> statement-breakpoint
UPDATE "otp_challenges" SET "delivery_status" = 'pending' WHERE "delivery_status" NOT IN ('pending','provider_accepted','delivered','failed','unknown');--> statement-breakpoint
ALTER TABLE "otp_challenges" ALTER COLUMN "delivery_status" SET DATA TYPE "public"."sms_delivery_status" USING "delivery_status"::"public"."sms_delivery_status";--> statement-breakpoint
ALTER TABLE "otp_challenges" ALTER COLUMN "delivery_status" SET DEFAULT 'pending'::"public"."sms_delivery_status";--> statement-breakpoint
ALTER TABLE "otp_challenges" ADD COLUMN "provider_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "otp_challenges" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "otp_challenges" ADD COLUMN "delivery_failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "otp_challenges" ADD COLUMN "delivery_failure_reason" varchar(200);--> statement-breakpoint
ALTER TABLE "otp_challenges" ADD COLUMN "delivery_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sms_delivery_reports" ADD CONSTRAINT "sms_delivery_reports_challenge_id_otp_challenges_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."otp_challenges"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sms_delivery_reports_fingerprint_uq" ON "sms_delivery_reports" USING btree ("event_fingerprint");--> statement-breakpoint
CREATE INDEX "sms_delivery_reports_message_idx" ON "sms_delivery_reports" USING btree ("provider_message_id","created_at");--> statement-breakpoint
CREATE INDEX "sms_delivery_reports_challenge_idx" ON "sms_delivery_reports" USING btree ("challenge_id");--> statement-breakpoint
CREATE INDEX "sms_delivery_reports_unmatched_idx" ON "sms_delivery_reports" USING btree ("created_at") WHERE "sms_delivery_reports"."challenge_id" IS NULL;--> statement-breakpoint
CREATE INDEX "otp_challenges_provider_message_idx" ON "otp_challenges" USING btree ("provider_message_id") WHERE "otp_challenges"."provider_message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "otp_challenges_awaiting_dlr_idx" ON "otp_challenges" USING btree ("delivery_status","created_at") WHERE "otp_challenges"."delivery_status" = 'provider_accepted';