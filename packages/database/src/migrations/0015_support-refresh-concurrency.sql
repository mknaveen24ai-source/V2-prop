ALTER TABLE "support_sessions" ADD COLUMN "previous_refresh_secret_hash" text;--> statement-breakpoint
ALTER TABLE "support_sessions" ADD COLUMN "previous_refresh_rotated_at" timestamp with time zone;
