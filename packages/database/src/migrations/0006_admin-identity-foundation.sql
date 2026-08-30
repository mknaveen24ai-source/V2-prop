CREATE TABLE "admin_credentials" (
	"admin_id" uuid PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"password_changed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_identities" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email_normalized" text NOT NULL,
	"email_original" text NOT NULL,
	"display_name" text NOT NULL,
	"role" text NOT NULL,
	"status" text NOT NULL,
	"token_version" bigint DEFAULT 1 NOT NULL,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"totp_secret_encrypted" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "admin_identities_email_normalized_unique" UNIQUE("email_normalized"),
	CONSTRAINT "admin_identities_role_check" CHECK ("admin_identities"."role" IN ('SUPER_ADMIN')),
	CONSTRAINT "admin_identities_status_check" CHECK ("admin_identities"."status" IN ('ACTIVE', 'SUSPENDED', 'DEACTIVATED'))
);
--> statement-breakpoint
CREATE TABLE "admin_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"admin_id" uuid NOT NULL,
	"device_id" text,
	"refresh_family_id" uuid NOT NULL,
	"refresh_secret_hash" text NOT NULL,
	"rotation_counter" bigint DEFAULT 0 NOT NULL,
	"token_version" bigint NOT NULL,
	"created_ip" "inet",
	"last_ip" "inet",
	"user_agent" text,
	"created_at" timestamp with time zone NOT NULL,
	"last_active_at" timestamp with time zone NOT NULL,
	"last_refresh_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"idle_expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"version" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_totp_recovery_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"admin_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "admin_totp_recovery_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
ALTER TABLE "admin_credentials" ADD CONSTRAINT "admin_credentials_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_totp_recovery_codes" ADD CONSTRAINT "admin_totp_recovery_codes_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_sessions_admin_revoked_expires_idx" ON "admin_sessions" USING btree ("admin_id","revoked_at","expires_at");--> statement-breakpoint
CREATE INDEX "admin_sessions_refresh_family_idx" ON "admin_sessions" USING btree ("refresh_family_id");--> statement-breakpoint
CREATE INDEX "admin_sessions_admin_last_active_idx" ON "admin_sessions" USING btree ("admin_id","last_active_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_totp_recovery_codes_admin_used_revoked_idx" ON "admin_totp_recovery_codes" USING btree ("admin_id","used_at","revoked_at");