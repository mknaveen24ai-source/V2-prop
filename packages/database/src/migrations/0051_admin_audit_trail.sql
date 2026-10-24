-- O-02 / G-01: one append-only administrative audit trail, and immutability for the audit and
-- history tables that were still rewritable. Forward-only and additive: one new table, one
-- guard function and triggers. No existing row, column, constraint or historical migration is
-- changed.
--
-- admin_audit_events: one row per admin/support mutation (who, role, what, on which target,
-- before/after, from where, which request). The API writes it in the SAME transaction as the
-- action, so a rolled-back action leaves no row; `recorded_in_transaction` is false only for the
-- documented production fallback (an action that did not record in its own transaction).
-- `occurred_at` is the database clock (clock_timestamp), as in the balance journal, so an
-- application cannot back-date evidence. actor_id is deliberately not a foreign key: the trail
-- must outlive and be independent of the identity tables, and a TRUNCATE ... CASCADE of those
-- tables must never reach it. Support agents live in a different table from admins.
CREATE TABLE "admin_audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"surface" text NOT NULL,
	"actor_id" uuid,
	"actor_role" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text,
	"before" jsonb,
	"after" jsonb,
	"ip" inet,
	"user_agent" text,
	"request_id" text NOT NULL,
	"recorded_in_transaction" boolean NOT NULL,
	CONSTRAINT "admin_audit_events_surface_check" CHECK ("surface" IN ('ADMIN', 'SUPPORT')),
	CONSTRAINT "admin_audit_events_actor_role_check" CHECK ("actor_role" IN ('ADMIN', 'SUPER_ADMIN', 'SUPPORT_AGENT', 'UNAUTHENTICATED')),
	CONSTRAINT "admin_audit_events_actor_check" CHECK ("actor_id" IS NOT NULL OR "actor_role" = 'UNAUTHENTICATED'),
	CONSTRAINT "admin_audit_events_action_check" CHECK (length("action") BETWEEN 1 AND 120),
	CONSTRAINT "admin_audit_events_target_type_check" CHECK (length("target_type") BETWEEN 1 AND 120),
	CONSTRAINT "admin_audit_events_request_id_check" CHECK (length("request_id") BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE INDEX "admin_audit_events_occurred_idx" ON "admin_audit_events" USING btree ("occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_events_actor_idx" ON "admin_audit_events" USING btree ("actor_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_events_action_idx" ON "admin_audit_events" USING btree ("action","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_events_target_idx" ON "admin_audit_events" USING btree ("target_type","target_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "admin_audit_events_request_idx" ON "admin_audit_events" USING btree ("request_id");--> statement-breakpoint
-- One guard for every append-only evidence table: any UPDATE or DELETE (and, for the audit
-- trail itself, TRUNCATE) is refused whichever writer or SQL path reaches the table. DDL-capable
-- owners and superusers can disable any trigger; the deployment's separate least-privilege
-- application role (no UPDATE/DELETE/TRUNCATE on these tables) is the second layer.
CREATE FUNCTION public.guard_append_only_audit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_EVIDENCE_IMMUTABLE: % is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_append_only_audit() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER admin_audit_events_immutable BEFORE UPDATE OR DELETE ON public.admin_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER admin_audit_events_no_truncate BEFORE TRUNCATE ON public.admin_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON public.admin_audit_events FROM PUBLIC;
--> statement-breakpoint
-- G-01 sweep. Every table below is insert-only in all application code (api, engine, worker,
-- database package, test-harness seed); none is touched by a retention or purge job. Tables
-- that are legitimately updated (state machines, status columns) are not listed here.
CREATE TRIGGER admin_operational_actions_immutable BEFORE UPDATE OR DELETE ON public.admin_operational_actions
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER rule_audit_history_immutable BEFORE UPDATE OR DELETE ON public.rule_audit_history
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER payout_reviews_immutable BEFORE UPDATE OR DELETE ON public.payout_reviews
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER competition_audit_events_immutable BEFORE UPDATE OR DELETE ON public.competition_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER competition_corrections_immutable BEFORE UPDATE OR DELETE ON public.competition_corrections
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER competition_disqualifications_immutable BEFORE UPDATE OR DELETE ON public.competition_disqualifications
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER security_events_immutable BEFORE UPDATE OR DELETE ON public.security_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER account_events_immutable BEFORE UPDATE OR DELETE ON public.account_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER kyc_reviews_immutable BEFORE UPDATE OR DELETE ON public.kyc_reviews
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER challenge_reviews_immutable BEFORE UPDATE OR DELETE ON public.challenge_reviews
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER ticket_status_events_immutable BEFORE UPDATE OR DELETE ON public.ticket_status_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER ticket_assignments_immutable BEFORE UPDATE OR DELETE ON public.ticket_assignments
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER payment_mismatch_reviews_immutable BEFORE UPDATE OR DELETE ON public.payment_mismatch_reviews
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER balance_adjustments_immutable BEFORE UPDATE OR DELETE ON public.balance_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER news_rule_events_immutable BEFORE UPDATE OR DELETE ON public.news_rule_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
