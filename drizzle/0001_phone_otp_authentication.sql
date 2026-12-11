CREATE TYPE "public"."auth_event_type" AS ENUM('otp_requested', 'otp_send_failed', 'otp_verified', 'otp_rejected', 'otp_rate_limited', 'account_created', 'session_created', 'session_revoked', 'role_granted', 'role_revoked');--> statement-breakpoint
CREATE TYPE "public"."otp_purpose" AS ENUM('login', 'account_recovery', 'step_up');--> statement-breakpoint
CREATE TABLE "auth_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"phone_e164" varchar(16),
	"event_type" "auth_event_type" NOT NULL,
	"success" boolean NOT NULL,
	"reason" varchar(120),
	"ip" varchar(45),
	"user_agent" text,
	"correlation_id" varchar(64),
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "otp_challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"phone_e164" varchar(16) NOT NULL,
	"purpose" "otp_purpose" DEFAULT 'login' NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"locked_at" timestamp with time zone,
	"request_ip" varchar(45),
	"user_agent" text,
	"delivery_status" varchar(24) DEFAULT 'pending' NOT NULL,
	"delivery_provider" varchar(40),
	"provider_message_id" varchar(128),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "otp_challenges_attempts_bounded" CHECK ("otp_challenges"."attempts" <= "otp_challenges"."max_attempts")
);
--> statement-breakpoint
CREATE TABLE "phone_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"phone_e164" varchar(16) NOT NULL,
	"country_code" varchar(2) NOT NULL,
	"verified_at" timestamp with time zone,
	"is_primary" boolean DEFAULT true NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_identities_e164_format" CHECK ("phone_identities"."phone_e164" ~ '^\+[1-9][0-9]{6,14}$')
);
--> statement-breakpoint
DROP INDEX "users_email_lower_uq";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "status" SET DEFAULT 'active';--> statement-breakpoint
ALTER TABLE "auth_events" ADD CONSTRAINT "auth_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_identities" ADD CONSTRAINT "phone_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "auth_events_user_idx" ON "auth_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "auth_events_phone_idx" ON "auth_events" USING btree ("phone_e164","created_at");--> statement-breakpoint
CREATE INDEX "auth_events_type_idx" ON "auth_events" USING btree ("event_type","created_at");--> statement-breakpoint
CREATE INDEX "otp_challenges_phone_created_idx" ON "otp_challenges" USING btree ("phone_e164","created_at");--> statement-breakpoint
CREATE INDEX "otp_challenges_active_idx" ON "otp_challenges" USING btree ("phone_e164","expires_at") WHERE "otp_challenges"."consumed_at" IS NULL AND "otp_challenges"."locked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "otp_challenges_expiry_idx" ON "otp_challenges" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "phone_identities_e164_uq" ON "phone_identities" USING btree ("phone_e164");--> statement-breakpoint
CREATE INDEX "phone_identities_user_idx" ON "phone_identities" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "phone_identities_one_primary_uq" ON "phone_identities" USING btree ("user_id") WHERE "phone_identities"."is_primary" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_uq" ON "users" USING btree (lower("email")) WHERE "users"."email" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "password_hash";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "failed_login_count";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "locked_until";