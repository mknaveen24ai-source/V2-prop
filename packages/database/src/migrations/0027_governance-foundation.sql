CREATE TABLE "admin_invitations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"admin_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"totp_secret_encrypted" text,
	"created_by_admin_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	CONSTRAINT "admin_invitations_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "admin_permissions" (
	"admin_id" uuid NOT NULL,
	"permission_key" text NOT NULL,
	"granted_at" timestamp with time zone NOT NULL,
	"granted_by_admin_id" uuid NOT NULL,
	CONSTRAINT "admin_permissions_admin_id_permission_key_pk" PRIMARY KEY("admin_id","permission_key")
);
--> statement-breakpoint
CREATE TABLE "admin_governance_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"requester_admin_id" uuid NOT NULL,
	"action_type" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"reason" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"execution_status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"approver_admin_id" uuid,
	"decision_reason" text,
	"decision_at" timestamp with time zone,
	CONSTRAINT "admin_governance_action_type_check" CHECK ("admin_governance_requests"."action_type" IN ('ADMIN_ACCESS_REVIEW')),
	CONSTRAINT "admin_governance_status_check" CHECK ("admin_governance_requests"."status" IN ('REQUESTED', 'APPROVED', 'REJECTED')),
	CONSTRAINT "admin_governance_execution_status_check" CHECK ("admin_governance_requests"."execution_status" IN ('NOT_STARTED', 'AWAITING_EXECUTION')),
	CONSTRAINT "admin_governance_distinct_approver_check" CHECK ("admin_governance_requests"."approver_admin_id" IS NULL OR "admin_governance_requests"."approver_admin_id" <> "admin_governance_requests"."requester_admin_id")
);
--> statement-breakpoint
ALTER TABLE "admin_identities" DROP CONSTRAINT "admin_identities_role_check";--> statement-breakpoint
ALTER TABLE "admin_identities" DROP CONSTRAINT "admin_identities_status_check";--> statement-breakpoint
ALTER TABLE "admin_invitations" ADD CONSTRAINT "admin_invitations_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_invitations" ADD CONSTRAINT "admin_invitations_created_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_permissions" ADD CONSTRAINT "admin_permissions_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_permissions" ADD CONSTRAINT "admin_permissions_granted_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("granted_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_governance_requests" ADD CONSTRAINT "admin_governance_requests_requester_admin_id_admin_identities_id_fk" FOREIGN KEY ("requester_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_governance_requests" ADD CONSTRAINT "admin_governance_requests_approver_admin_id_admin_identities_id_fk" FOREIGN KEY ("approver_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_invitations_admin_created_idx" ON "admin_invitations" USING btree ("admin_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_governance_status_created_idx" ON "admin_governance_requests" USING btree ("status","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "admin_identities" ADD CONSTRAINT "admin_identities_role_check" CHECK ("admin_identities"."role" IN ('ADMIN', 'SUPER_ADMIN'));--> statement-breakpoint
ALTER TABLE "admin_identities" ADD CONSTRAINT "admin_identities_status_check" CHECK ("admin_identities"."status" IN ('INVITED', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED'));