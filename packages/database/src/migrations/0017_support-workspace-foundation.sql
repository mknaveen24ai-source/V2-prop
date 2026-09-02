CREATE TABLE "support_escalations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"target_key" text NOT NULL,
	"reason" text NOT NULL,
	"summary" text NOT NULL,
	"status" text NOT NULL,
	"created_by_agent_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	CONSTRAINT "support_escalations_target_type_check" CHECK ("support_escalations"."target_type" = 'SUPER_ADMIN'),
	CONSTRAINT "support_escalations_status_check" CHECK ("support_escalations"."status" IN ('OPEN','RESOLVED','CANCELLED')),
	CONSTRAINT "support_escalations_reason_check" CHECK (length(btrim("support_escalations"."reason")) > 0),
	CONSTRAINT "support_escalations_summary_check" CHECK (length(btrim("support_escalations"."summary")) > 0)
);
--> statement-breakpoint
CREATE TABLE "support_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"client_message_id" text,
	"author_type" text NOT NULL,
	"author_id" uuid,
	"visibility" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"edited_at" timestamp with time zone,
	CONSTRAINT "support_messages_author_type_check" CHECK ("support_messages"."author_type" IN ('TRADER','SUPPORT','SYSTEM')),
	CONSTRAINT "support_messages_visibility_check" CHECK ("support_messages"."visibility" IN ('CUSTOMER_VISIBLE','INTERNAL_NOTE')),
	CONSTRAINT "support_messages_internal_note_author_check" CHECK ("support_messages"."visibility" <> 'INTERNAL_NOTE' OR "support_messages"."author_type" = 'SUPPORT'),
	CONSTRAINT "support_messages_body_check" CHECK (length(btrim("support_messages"."body")) > 0)
);
--> statement-breakpoint
CREATE TABLE "support_teams" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"active" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "support_teams_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "support_tickets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_ticket_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"priority" text NOT NULL,
	"status" text NOT NULL,
	"assigned_agent_id" uuid,
	"team_id" uuid,
	"subject" text NOT NULL,
	"first_response_due_at" timestamp with time zone,
	"next_response_due_at" timestamp with time zone,
	"resolution_due_at" timestamp with time zone,
	"sla_paused_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "support_tickets_public_ticket_id_unique" UNIQUE("public_ticket_id"),
	CONSTRAINT "support_tickets_category_check" CHECK ("support_tickets"."category" IN ('TRADING','CHALLENGE','ACCOUNT','KYC','PAYOUT','PAYMENT','COMPETITION','TECHNICAL','GENERAL')),
	CONSTRAINT "support_tickets_priority_check" CHECK ("support_tickets"."priority" IN ('LOW','NORMAL','HIGH','URGENT')),
	CONSTRAINT "support_tickets_status_check" CHECK ("support_tickets"."status" IN ('NEW','OPEN','WAITING_ON_CUSTOMER','WAITING_INTERNAL','ESCALATED','RESOLVED','CLOSED')),
	CONSTRAINT "support_tickets_version_check" CHECK ("support_tickets"."version" >= 0)
);
--> statement-breakpoint
INSERT INTO "support_teams" ("id","name","active","created_at","updated_at")
SELECT DISTINCT agent."team_id",
       'Legacy migration placeholder team ' || agent."team_id"::text,
       false,
       statement_timestamp(),
       statement_timestamp()
  FROM "support_agents" agent
 WHERE agent."team_id" IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM "support_teams" team WHERE team."id"=agent."team_id"
   );
--> statement-breakpoint
CREATE TABLE "ticket_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"action" text NOT NULL,
	"from_agent_id" uuid,
	"to_agent_id" uuid,
	"actor_agent_id" uuid,
	"actor_admin_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ticket_assignments_action_check" CHECK ("ticket_assignments"."action" IN ('CLAIM','RELEASE','TRANSFER','REASSIGN','OVERRIDE'))
);
--> statement-breakpoint
CREATE TABLE "ticket_status_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ticket_status_events_from_status_check" CHECK ("ticket_status_events"."from_status" IS NULL OR "ticket_status_events"."from_status" IN ('NEW','OPEN','WAITING_ON_CUSTOMER','WAITING_INTERNAL','ESCALATED','RESOLVED','CLOSED')),
	CONSTRAINT "ticket_status_events_to_status_check" CHECK ("ticket_status_events"."to_status" IN ('NEW','OPEN','WAITING_ON_CUSTOMER','WAITING_INTERNAL','ESCALATED','RESOLVED','CLOSED'))
);
--> statement-breakpoint
ALTER TABLE "support_escalations" ADD CONSTRAINT "support_escalations_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_escalations" ADD CONSTRAINT "support_escalations_created_by_agent_id_support_agents_id_fk" FOREIGN KEY ("created_by_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_assigned_agent_id_support_agents_id_fk" FOREIGN KEY ("assigned_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_team_id_support_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."support_teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_assignments" ADD CONSTRAINT "ticket_assignments_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_assignments" ADD CONSTRAINT "ticket_assignments_from_agent_id_support_agents_id_fk" FOREIGN KEY ("from_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_assignments" ADD CONSTRAINT "ticket_assignments_to_agent_id_support_agents_id_fk" FOREIGN KEY ("to_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_assignments" ADD CONSTRAINT "ticket_assignments_actor_agent_id_support_agents_id_fk" FOREIGN KEY ("actor_agent_id") REFERENCES "public"."support_agents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_assignments" ADD CONSTRAINT "ticket_assignments_actor_admin_id_admin_identities_id_fk" FOREIGN KEY ("actor_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_status_events" ADD CONSTRAINT "ticket_status_events_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_messages_ticket_created_idx" ON "support_messages" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "support_messages_client_id_unique" ON "support_messages" USING btree ("ticket_id","author_type","client_message_id") WHERE "support_messages"."client_message_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "support_tickets_status_priority_updated_idx" ON "support_tickets" USING btree ("status","priority","updated_at");--> statement-breakpoint
CREATE INDEX "support_tickets_agent_status_updated_idx" ON "support_tickets" USING btree ("assigned_agent_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "support_tickets_team_status_updated_idx" ON "support_tickets" USING btree ("team_id","status","updated_at");--> statement-breakpoint
CREATE INDEX "support_tickets_first_response_due_idx" ON "support_tickets" USING btree ("first_response_due_at");--> statement-breakpoint
CREATE INDEX "support_tickets_next_response_due_idx" ON "support_tickets" USING btree ("next_response_due_at");--> statement-breakpoint
CREATE INDEX "support_tickets_resolution_due_idx" ON "support_tickets" USING btree ("resolution_due_at");--> statement-breakpoint
ALTER TABLE "support_agents" ADD CONSTRAINT "support_agents_team_id_support_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."support_teams"("id") ON DELETE no action ON UPDATE no action;
