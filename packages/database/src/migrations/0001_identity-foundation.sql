CREATE TABLE "trader_credentials" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"password_changed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trader_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"country_code" text NOT NULL,
	"phone_encrypted" text,
	"marketing_consent" boolean DEFAULT false NOT NULL,
	"terms_accepted_at" timestamp with time zone NOT NULL,
	"privacy_accepted_at" timestamp with time zone NOT NULL,
	"risk_disclosure_accepted_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trader_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" text,
	"refresh_family_id" uuid NOT NULL,
	"refresh_secret_hash" text NOT NULL,
	"rotation_counter" bigint DEFAULT 0 NOT NULL,
	"token_version" bigint NOT NULL,
	"created_ip" "inet",
	"last_ip" "inet",
	"user_agent" text,
	"approx_country" text,
	"approx_region" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_active_at" timestamp with time zone NOT NULL,
	"last_refresh_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"idle_expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"version" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"display_number" bigint NOT NULL,
	"email_normalized" text NOT NULL,
	"email_original" text NOT NULL,
	"email_verified_at" timestamp with time zone,
	"status" text NOT NULL,
	"token_version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "users_display_number_unique" UNIQUE("display_number"),
	CONSTRAINT "users_email_normalized_unique" UNIQUE("email_normalized"),
	CONSTRAINT "users_status_check" CHECK ("users"."status" IN ('ACTIVE', 'SUSPENDED', 'DEACTIVATED'))
);
--> statement-breakpoint
ALTER TABLE "trader_credentials" ADD CONSTRAINT "trader_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trader_profiles" ADD CONSTRAINT "trader_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trader_sessions" ADD CONSTRAINT "trader_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trader_sessions_user_revoked_expires_idx" ON "trader_sessions" USING btree ("user_id","revoked_at","expires_at");--> statement-breakpoint
CREATE INDEX "trader_sessions_refresh_family_idx" ON "trader_sessions" USING btree ("refresh_family_id");--> statement-breakpoint
CREATE INDEX "trader_sessions_device_idx" ON "trader_sessions" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "trader_sessions_created_ip_idx" ON "trader_sessions" USING btree ("created_ip");--> statement-breakpoint
CREATE INDEX "trader_sessions_last_ip_idx" ON "trader_sessions" USING btree ("last_ip");--> statement-breakpoint
CREATE INDEX "trader_sessions_last_active_idx" ON "trader_sessions" USING btree ("last_active_at" DESC NULLS LAST);