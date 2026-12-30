-- Link a local user to a Clerk identity.
--
-- Additive and nullable: every existing account predates Clerk and has no
-- Clerk id, and those accounts must keep working. Unique only where present,
-- so the nulls do not collide — two local users sharing one Clerk identity
-- would put one person's orders in another person's history.

ALTER TABLE "users" ADD COLUMN "clerk_user_id" varchar(64);--> statement-breakpoint
CREATE UNIQUE INDEX "users_clerk_id_uq" ON "users" USING btree ("clerk_user_id") WHERE "clerk_user_id" IS NOT NULL;
