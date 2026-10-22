-- CTO-PV1-003 / CTO-PV1-004: durable Engine risk continuity and the shared account risk hold.
-- Forward-only and purely additive: two new tables, their constraints, indexes and guard
-- triggers. No existing table, row, constraint or historical migration is changed.
--
-- engine_risk_continuity_epochs: one row per Engine ownership tenure, written after ownership
-- is acquired and before any risk-bearing market observation is admitted. Only a proven clean
-- stop closes an epoch CLOSED_CLEAN; any other ending leaves it OPEN, and the next owner
-- converts it to UNCLEAN_RECONCILED in the same transaction that holds every potentially
-- affected account. A heartbeat expiry or a new ownership lock never proves completion.
CREATE TABLE "engine_risk_continuity_epochs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"engine_instance_id" text NOT NULL,
	"status" text NOT NULL,
	"predecessor_epoch_id" uuid,
	"predecessor_state" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"evidence_complete_through" timestamp with time zone NOT NULL,
	"checkpointed_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"clean_close_proof" jsonb,
	"reconciled_by_epoch_id" uuid,
	"reconciled_at" timestamp with time zone,
	"uncertain_from" timestamp with time zone,
	"uncertain_until" timestamp with time zone,
	"containment_scope" text,
	"held_account_count" integer,
	"bootstrap_held_account_count" integer,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "engine_risk_continuity_epochs_predecessor_unique" UNIQUE("predecessor_epoch_id"),
	CONSTRAINT "engine_risk_continuity_epochs_instance_check" CHECK (length("engine_instance_id") BETWEEN 1 AND 200),
	CONSTRAINT "engine_risk_continuity_epochs_status_check" CHECK ("status" IN ('OPEN', 'CLOSED_CLEAN', 'UNCLEAN_RECONCILED')),
	CONSTRAINT "engine_risk_continuity_epochs_predecessor_state_check" CHECK (
		("predecessor_state" = 'NONE_BOOTSTRAP' AND "predecessor_epoch_id" IS NULL)
		OR ("predecessor_state" IN ('CLEAN', 'UNCLEAN') AND "predecessor_epoch_id" IS NOT NULL)),
	CONSTRAINT "engine_risk_continuity_epochs_checkpoint_check" CHECK ("evidence_complete_through" >= "opened_at"),
	CONSTRAINT "engine_risk_continuity_epochs_version_check" CHECK ("version" >= 0),
	CONSTRAINT "engine_risk_continuity_epochs_count_check" CHECK (
		("held_account_count" IS NULL OR "held_account_count" >= 0)
		AND ("bootstrap_held_account_count" IS NULL OR "bootstrap_held_account_count" >= 0)),
	CONSTRAINT "engine_risk_continuity_epochs_scope_check" CHECK ("containment_scope" IS NULL OR "containment_scope" = 'EXPOSED_ACCOUNTS'),
	CONSTRAINT "engine_risk_continuity_epochs_lifecycle_check" CHECK (
		("status" = 'OPEN' AND "closed_at" IS NULL AND "clean_close_proof" IS NULL
			AND "reconciled_by_epoch_id" IS NULL AND "reconciled_at" IS NULL
			AND "uncertain_from" IS NULL AND "uncertain_until" IS NULL
			AND "containment_scope" IS NULL AND "held_account_count" IS NULL)
		OR ("status" = 'CLOSED_CLEAN' AND "closed_at" IS NOT NULL AND "clean_close_proof" IS NOT NULL
			AND "closed_at" >= "evidence_complete_through"
			AND "reconciled_by_epoch_id" IS NULL AND "reconciled_at" IS NULL
			AND "uncertain_from" IS NULL AND "uncertain_until" IS NULL
			AND "containment_scope" IS NULL AND "held_account_count" IS NULL)
		OR ("status" = 'UNCLEAN_RECONCILED' AND "closed_at" IS NULL AND "clean_close_proof" IS NULL
			AND "reconciled_by_epoch_id" IS NOT NULL AND "reconciled_at" IS NOT NULL
			AND "uncertain_from" = "evidence_complete_through" AND "uncertain_until" IS NOT NULL
			AND "uncertain_until" >= "uncertain_from" AND "containment_scope" = 'EXPOSED_ACCOUNTS'
			AND "held_account_count" IS NOT NULL)),
	-- An Engine that finds no predecessor cannot prove how the pre-continuity Engine ended, so it
	-- holds every account that ever had exposure and records how many it held.
	CONSTRAINT "engine_risk_continuity_epochs_bootstrap_check" CHECK (
		("predecessor_state" = 'NONE_BOOTSTRAP') = ("bootstrap_held_account_count" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "engine_risk_continuity_epochs" ADD CONSTRAINT "engine_risk_continuity_epochs_predecessor_fk" FOREIGN KEY ("predecessor_epoch_id") REFERENCES "public"."engine_risk_continuity_epochs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "engine_risk_continuity_epochs" ADD CONSTRAINT "engine_risk_continuity_epochs_reconciled_by_fk" FOREIGN KEY ("reconciled_by_epoch_id") REFERENCES "public"."engine_risk_continuity_epochs"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- The single-owner Engine has at most one tenure that has not ended. A successor ends its
-- predecessor first and inserts itself second in one transaction; the deferred reference above
-- is validated at commit.
CREATE UNIQUE INDEX "engine_risk_continuity_epochs_single_open" ON "engine_risk_continuity_epochs" USING btree ((true)) WHERE "status" = 'OPEN';
--> statement-breakpoint
CREATE INDEX "engine_risk_continuity_epochs_opened_idx" ON "engine_risk_continuity_epochs" USING btree ("opened_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE FUNCTION public.guard_engine_risk_continuity_epoch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ENGINE_RISK_CONTINUITY_IMMUTABLE: epochs are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.engine_instance_id IS DISTINCT FROM OLD.engine_instance_id
     OR NEW.predecessor_epoch_id IS DISTINCT FROM OLD.predecessor_epoch_id
     OR NEW.predecessor_state IS DISTINCT FROM OLD.predecessor_state
     OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
     OR NEW.bootstrap_held_account_count IS DISTINCT FROM OLD.bootstrap_held_account_count THEN
    RAISE EXCEPTION 'ENGINE_RISK_CONTINUITY_IMMUTABLE: epoch identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'OPEN' THEN
    RAISE EXCEPTION 'ENGINE_RISK_CONTINUITY_FINAL: an ended epoch is final' USING ERRCODE = '23514';
  END IF;
  -- Proven completion only advances; an uncertain interval can never be shortened.
  IF NEW.evidence_complete_through < OLD.evidence_complete_through THEN
    RAISE EXCEPTION 'ENGINE_RISK_CONTINUITY_REGRESSION: completion proof cannot move backwards' USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ENGINE_RISK_CONTINUITY_VERSION: version must advance by one' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER engine_risk_continuity_epochs_guard BEFORE UPDATE OR DELETE ON "engine_risk_continuity_epochs"
FOR EACH ROW EXECUTE FUNCTION public.guard_engine_risk_continuity_epoch();
--> statement-breakpoint
-- account_risk_holds: one shared, durable unresolved-risk hold per (source, account). Every
-- favorable financial or lifecycle transition checks it under the canonical account lock.
-- Writers lock trading_accounts first (FOR NO KEY UPDATE to create, FOR UPDATE to resolve),
-- then the hold. Original evidence is immutable and content-addressed; rows are never deleted.
CREATE TABLE "account_risk_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"hold_kind" text NOT NULL,
	"source_scope" text NOT NULL,
	"source_key" text NOT NULL,
	"continuity_epoch_id" uuid,
	"account_version_at_hold" bigint NOT NULL,
	"account_status_at_hold" text NOT NULL,
	"affected_from" timestamp with time zone NOT NULL,
	"affected_until" timestamp with time zone,
	"evidence" jsonb NOT NULL,
	"evidence_sha256" text NOT NULL,
	"status" text DEFAULT 'PENDING_RECONCILIATION' NOT NULL,
	"resolution_kind" text,
	"resolution_category" text,
	"resolution_reason" text,
	"resolution_evidence" jsonb,
	"resolution_evidence_sha256" text,
	"risk_breach_id" uuid,
	"resolved_by_admin_id" uuid,
	"resolution_idempotency_key" text,
	"resolved_at" timestamp with time zone,
	"reconciliation_attempts" integer DEFAULT 0 NOT NULL,
	"last_reconciliation_code" text,
	"last_reconciliation_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "account_risk_holds_source_unique" UNIQUE("source_scope","source_key","trading_account_id"),
	CONSTRAINT "account_risk_holds_kind_check" CHECK (
		("hold_kind" = 'EPOCH_SUPERSEDED_BREACH' AND "source_scope" = 'ENGINE_RISK_OBLIGATION'
			AND "continuity_epoch_id" IS NULL AND "affected_until" IS NULL)
		OR ("hold_kind" = 'RISK_INTERVAL_UNCERTAIN' AND "source_scope" = 'ENGINE_RISK_CONTINUITY'
			AND "continuity_epoch_id" IS NOT NULL AND "source_key" = "continuity_epoch_id"::text
			AND "affected_until" IS NOT NULL AND "affected_until" >= "affected_from")),
	CONSTRAINT "account_risk_holds_source_key_check" CHECK (length("source_key") BETWEEN 1 AND 300),
	CONSTRAINT "account_risk_holds_account_status_check" CHECK ("account_status_at_hold" IN ('PENDING', 'ACTIVE', 'LOCKED', 'BREACH_PROCESSING', 'FAILED', 'CLOSED', 'ARCHIVED')),
	CONSTRAINT "account_risk_holds_account_version_check" CHECK ("account_version_at_hold" >= 0),
	CONSTRAINT "account_risk_holds_evidence_object_check" CHECK (jsonb_typeof("evidence") = 'object'),
	-- The digest is bound to the stored content, so neither can be replaced independently.
	CONSTRAINT "account_risk_holds_evidence_sha256_check" CHECK ("evidence_sha256" = encode(sha256(convert_to("evidence"::text, 'UTF8')), 'hex')),
	CONSTRAINT "account_risk_holds_status_check" CHECK ("status" IN ('PENDING_RECONCILIATION', 'RESOLVED_CLAIMED', 'RESOLVED_NO_CLAIM')),
	CONSTRAINT "account_risk_holds_attempts_check" CHECK ("reconciliation_attempts" >= 0),
	CONSTRAINT "account_risk_holds_version_check" CHECK ("version" >= 0),
	CONSTRAINT "account_risk_holds_reason_check" CHECK ("resolution_reason" IS NULL OR length("resolution_reason") BETWEEN 20 AND 4000),
	CONSTRAINT "account_risk_holds_resolution_evidence_check" CHECK (
		("resolution_evidence" IS NULL AND "resolution_evidence_sha256" IS NULL)
		OR (jsonb_typeof("resolution_evidence") = 'object' AND "resolution_evidence_sha256"
			= encode(sha256(convert_to("resolution_evidence"::text, 'UTF8')), 'hex'))),
	CONSTRAINT "account_risk_holds_resolution_check" CHECK (
		("status" = 'PENDING_RECONCILIATION' AND "resolution_kind" IS NULL AND "resolution_category" IS NULL
			AND "resolution_reason" IS NULL AND "resolution_evidence" IS NULL AND "risk_breach_id" IS NULL
			AND "resolved_by_admin_id" IS NULL AND "resolution_idempotency_key" IS NULL AND "resolved_at" IS NULL)
		OR ("status" = 'RESOLVED_CLAIMED' AND "risk_breach_id" IS NOT NULL AND "resolved_at" IS NOT NULL
			AND "resolution_category" IS NULL
			AND (("resolution_kind" IN ('AUTOMATIC_LATE_CLAIM', 'AUTOMATIC_EXISTING_BREACH')
					AND "resolved_by_admin_id" IS NULL AND "resolution_idempotency_key" IS NULL)
				OR ("resolution_kind" = 'ADMIN_EXISTING_BREACH' AND "resolved_by_admin_id" IS NOT NULL
					AND "resolution_reason" IS NOT NULL AND "resolution_idempotency_key" IS NOT NULL)))
		OR ("status" = 'RESOLVED_NO_CLAIM' AND "resolution_kind" = 'ADMIN_NO_CLAIM'
			AND "risk_breach_id" IS NULL AND "resolved_at" IS NOT NULL AND "resolved_by_admin_id" IS NOT NULL
			AND "resolution_reason" IS NOT NULL AND "resolution_idempotency_key" IS NOT NULL
			AND "resolution_evidence" IS NOT NULL
			-- Captured, complete breach evidence can only be dismissed by proving it defective;
			-- a known valid breach is never waived.
			AND (("hold_kind" = 'EPOCH_SUPERSEDED_BREACH' AND "resolution_category" = 'EVIDENCE_INVALID')
				OR ("hold_kind" = 'RISK_INTERVAL_UNCERTAIN' AND "resolution_category" IN
					('EVIDENCE_INVALID', 'NO_THRESHOLD_CROSSING_PROVEN', 'NOT_EXPOSED_DURING_INTERVAL')))))
);
--> statement-breakpoint
ALTER TABLE "account_risk_holds" ADD CONSTRAINT "account_risk_holds_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_risk_holds" ADD CONSTRAINT "account_risk_holds_continuity_epoch_id_fk" FOREIGN KEY ("continuity_epoch_id") REFERENCES "public"."engine_risk_continuity_epochs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_risk_holds" ADD CONSTRAINT "account_risk_holds_risk_breach_id_risk_breaches_id_fk" FOREIGN KEY ("risk_breach_id") REFERENCES "public"."risk_breaches"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_risk_holds" ADD CONSTRAINT "account_risk_holds_resolved_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("resolved_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Every favorable writer probes this under its account lock: O(pending holds of one account).
CREATE INDEX "account_risk_holds_pending_account_idx" ON "account_risk_holds" USING btree ("trading_account_id") WHERE "status" = 'PENDING_RECONCILIATION';
--> statement-breakpoint
-- Keyset-paged operator queue, Engine fence load and reconciliation; resolved rows never enter it.
CREATE INDEX "account_risk_holds_pending_queue_idx" ON "account_risk_holds" USING btree ("created_at", "id") WHERE "status" = 'PENDING_RECONCILIATION';
--> statement-breakpoint
CREATE INDEX "account_risk_holds_account_history_idx" ON "account_risk_holds" USING btree ("trading_account_id", "created_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX "account_risk_holds_resolution_key_unique" ON "account_risk_holds" USING btree ("resolution_idempotency_key") WHERE "resolution_idempotency_key" IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_risk_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_RISK_HOLD_IMMUTABLE: holds are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.trading_account_id IS DISTINCT FROM OLD.trading_account_id
     OR NEW.hold_kind IS DISTINCT FROM OLD.hold_kind OR NEW.source_scope IS DISTINCT FROM OLD.source_scope
     OR NEW.source_key IS DISTINCT FROM OLD.source_key
     OR NEW.continuity_epoch_id IS DISTINCT FROM OLD.continuity_epoch_id
     OR NEW.account_version_at_hold IS DISTINCT FROM OLD.account_version_at_hold
     OR NEW.account_status_at_hold IS DISTINCT FROM OLD.account_status_at_hold
     OR NEW.affected_from IS DISTINCT FROM OLD.affected_from
     OR NEW.affected_until IS DISTINCT FROM OLD.affected_until
     OR NEW.evidence IS DISTINCT FROM OLD.evidence OR NEW.evidence_sha256 IS DISTINCT FROM OLD.evidence_sha256
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNT_RISK_HOLD_IMMUTABLE: original hold evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'PENDING_RECONCILIATION' THEN
    RAISE EXCEPTION 'ACCOUNT_RISK_HOLD_FINAL: a resolved hold is final' USING ERRCODE = '23514';
  END IF;
  IF NEW.reconciliation_attempts < OLD.reconciliation_attempts THEN
    RAISE EXCEPTION 'ACCOUNT_RISK_HOLD_VERSION: reconciliation history cannot regress' USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_RISK_HOLD_VERSION: version must advance by one' USING ERRCODE = '23514';
  END IF;
  -- A claim resolution must reference a breach of the same account that has not been corrected.
  IF NEW.status = 'RESOLVED_CLAIMED' AND NOT EXISTS (
       SELECT 1 FROM public.risk_breaches b
        WHERE b.id = NEW.risk_breach_id AND b.trading_account_id = NEW.trading_account_id
          AND b.status <> 'CORRECTED') THEN
    RAISE EXCEPTION 'ACCOUNT_RISK_HOLD_BREACH_MISMATCH: claim must reference this account''s breach' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER account_risk_holds_guard BEFORE UPDATE OR DELETE ON "account_risk_holds"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_risk_hold();
--> statement-breakpoint
-- New holds always begin pending; resolution is a separate audited transition.
CREATE FUNCTION public.guard_account_risk_hold_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status <> 'PENDING_RECONCILIATION' OR NEW.version <> 0 OR NEW.reconciliation_attempts <> 0 THEN
    RAISE EXCEPTION 'ACCOUNT_RISK_HOLD_INSERT: holds are created pending at version 0' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER account_risk_holds_insert_guard BEFORE INSERT ON "account_risk_holds"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_risk_hold_insert();
--> statement-breakpoint
CREATE FUNCTION public.guard_engine_risk_continuity_epoch_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status <> 'OPEN' OR NEW.version <> 0 THEN
    RAISE EXCEPTION 'ENGINE_RISK_CONTINUITY_INSERT: epochs are opened at version 0' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER engine_risk_continuity_epochs_insert_guard BEFORE INSERT ON "engine_risk_continuity_epochs"
FOR EACH ROW EXECUTE FUNCTION public.guard_engine_risk_continuity_epoch_insert();
--> statement-breakpoint
-- Same retention convention as the other evidence journals (0035, 0036, 0040).
REVOKE DELETE, TRUNCATE ON public.account_risk_holds, public.engine_risk_continuity_epochs FROM PUBLIC;
