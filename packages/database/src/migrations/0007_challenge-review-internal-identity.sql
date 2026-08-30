CREATE TABLE "challenge_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"challenge_phase_attempt_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"reason" text NOT NULL,
	"notes" text,
	"eligibility_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "challenge_reviews_decision_check" CHECK ("challenge_reviews"."decision" IN ('APPROVE', 'HOLD', 'REJECT'))
);
--> statement-breakpoint
CREATE TABLE "security_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"principal_type" text NOT NULL,
	"principal_id" uuid,
	"session_id" uuid,
	"event_type" text NOT NULL,
	"ip" "inet",
	"device_id" text,
	"user_agent" text,
	"success" boolean,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "security_events_principal_type_check" CHECK ("security_events"."principal_type" IN ('TRADER', 'ADMIN', 'SUPPORT'))
);
--> statement-breakpoint
CREATE TABLE "support_agent_permissions" (
	"support_agent_id" uuid NOT NULL,
	"permission_key" text NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"granted_by_admin_id" uuid,
	CONSTRAINT "support_agent_permissions_support_agent_id_permission_key_pk" PRIMARY KEY("support_agent_id","permission_key")
);
--> statement-breakpoint
CREATE TABLE "support_agents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email_normalized" text NOT NULL,
	"email_original" text NOT NULL,
	"display_name" text NOT NULL,
	"team_id" uuid,
	"status" text NOT NULL,
	"token_version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "support_agents_email_normalized_unique" UNIQUE("email_normalized"),
	CONSTRAINT "support_agents_status_check" CHECK ("support_agents"."status" IN ('ACTIVE', 'SUSPENDED', 'DEACTIVATED'))
);
--> statement-breakpoint
CREATE TABLE "support_credentials" (
	"support_agent_id" uuid PRIMARY KEY NOT NULL,
	"password_hash" text NOT NULL,
	"password_changed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"support_agent_id" uuid NOT NULL,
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
	"idle_expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"version" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "challenge_reviews" ADD CONSTRAINT "challenge_reviews_challenge_phase_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_reviews" ADD CONSTRAINT "challenge_reviews_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_agent_permissions" ADD CONSTRAINT "support_agent_permissions_support_agent_id_support_agents_id_fk" FOREIGN KEY ("support_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_agent_permissions" ADD CONSTRAINT "support_agent_permissions_granted_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("granted_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_credentials" ADD CONSTRAINT "support_credentials_support_agent_id_support_agents_id_fk" FOREIGN KEY ("support_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_sessions" ADD CONSTRAINT "support_sessions_support_agent_id_support_agents_id_fk" FOREIGN KEY ("support_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenge_reviews_attempt_created_idx" ON "challenge_reviews" USING btree ("challenge_phase_attempt_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "security_events_principal_created_idx" ON "security_events" USING btree ("principal_type","principal_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "security_events_ip_created_idx" ON "security_events" USING btree ("ip","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "security_events_device_created_idx" ON "security_events" USING btree ("device_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "support_sessions_agent_revoked_expires_idx" ON "support_sessions" USING btree ("support_agent_id","revoked_at","expires_at");--> statement-breakpoint
CREATE INDEX "support_sessions_refresh_family_idx" ON "support_sessions" USING btree ("refresh_family_id");--> statement-breakpoint
CREATE INDEX "support_sessions_agent_last_active_idx" ON "support_sessions" USING btree ("support_agent_id","last_active_at" DESC NULLS LAST);