-- PV-ROLLING-MODEL-002 Phase 9 (U1): lifecycle adoption authority, owner generation and legacy billing barriers.
-- INERT on apply: the generation row is seeded PREPARING, so every barrier below is a no-op and the three
-- replaced guards behave exactly as before for any account that has no ADOPTED adoption row. No data is
-- flipped, no catalog row or price is touched and no existing row is rewritten. Forward-only: nothing here is
-- dropped by a later rollback; activation (PREPARING -> FROZEN -> LIVE) is a separate coordinator operation.
-- RV2-2: applying on a populated database takes SHARE ROW EXCLUSIVE locks (CREATE TRIGGER) on
-- billing_obligations, billing_periods, weekly_subscriptions, payments and risk_breaches. Run the migrator with
-- a session lock_timeout (for example 5s) and retry rather than queueing behind long writers.
CREATE TABLE "lifecycle_authority_state" (
	"singleton" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"generation" smallint NOT NULL,
	"phase" text NOT NULL,
	"manifest_sha256" text,
	"watermark" jsonb,
	"frozen_at" timestamp with time zone,
	"switched_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "lifecycle_authority_state_singleton_check" CHECK ("singleton"),
	CONSTRAINT "lifecycle_authority_state_version_check" CHECK ("version" >= 0),
	CONSTRAINT "lifecycle_authority_state_phase_check" CHECK (
		("phase" = 'PREPARING' AND "generation" = 0 AND "manifest_sha256" IS NULL AND "watermark" IS NULL
			AND "frozen_at" IS NULL AND "switched_at" IS NULL)
		OR ("phase" = 'FROZEN' AND "generation" = 0 AND "frozen_at" IS NOT NULL AND "switched_at" IS NULL
			AND ("manifest_sha256" IS NULL OR "manifest_sha256" ~ '^[0-9a-f]{64}$')
			AND ("watermark" IS NULL OR jsonb_typeof("watermark") = 'object'))
		OR ("phase" = 'LIVE' AND "generation" = 1 AND "frozen_at" IS NOT NULL AND "switched_at" IS NOT NULL
			AND "manifest_sha256" IS NOT NULL AND "manifest_sha256" ~ '^[0-9a-f]{64}$'
			AND "watermark" IS NOT NULL AND jsonb_typeof("watermark") = 'object')),
	CONSTRAINT "lifecycle_authority_state_phase_vocabulary_check" CHECK ("phase" IN ('PREPARING', 'FROZEN', 'LIVE'))
);
--> statement-breakpoint
CREATE FUNCTION public.guard_lifecycle_authority_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  observed timestamptz := public.prop_venturas_risk_now();
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'LIFECYCLE_AUTHORITY_IMMUTABLE: the authority generation row is never deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD.phase = 'LIVE' THEN
    RAISE EXCEPTION 'LIFECYCLE_AUTHORITY_FINAL: a LIVE authority generation is final' USING ERRCODE = '23514';
  END IF;
  IF NOT ((OLD.phase = 'PREPARING' AND NEW.phase = 'FROZEN')
       OR (OLD.phase = 'FROZEN' AND NEW.phase IN ('PREPARING', 'LIVE'))) THEN
    RAISE EXCEPTION 'LIFECYCLE_AUTHORITY_TRANSITION: % -> % is not allowed', OLD.phase, NEW.phase USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'LIFECYCLE_AUTHORITY_VERSION: version must advance by one' USING ERRCODE = '23514';
  END IF;
  IF NEW.phase = 'FROZEN' THEN NEW.frozen_at := observed; END IF;
  IF NEW.phase = 'LIVE' THEN NEW.switched_at := observed; END IF;
  NEW.updated_at := observed;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_lifecycle_authority_state() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER lifecycle_authority_state_guard BEFORE UPDATE OR DELETE ON public.lifecycle_authority_state
FOR EACH ROW EXECUTE FUNCTION public.guard_lifecycle_authority_state();
--> statement-breakpoint
CREATE TRIGGER lifecycle_authority_state_no_truncate BEFORE TRUNCATE ON public.lifecycle_authority_state
FOR EACH STATEMENT EXECUTE FUNCTION public.guard_lifecycle_authority_state();
--> statement-breakpoint
INSERT INTO "lifecycle_authority_state" ("singleton", "generation", "phase") VALUES (true, 0, 'PREPARING');
--> statement-breakpoint
CREATE FUNCTION public.rolling_authority_live() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT COALESCE((SELECT s.phase = 'LIVE' FROM public.lifecycle_authority_state s WHERE s.singleton), false)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.rolling_authority_live() FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "legacy_billing_dispositions" (
	"obligation_id" uuid PRIMARY KEY NOT NULL,
	"subscription_id" uuid NOT NULL,
	"disposition" text NOT NULL,
	"bound_amount" numeric(24, 8),
	"invoice_id" text,
	"evidence" jsonb NOT NULL,
	"evidence_sha256" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "legacy_billing_dispositions_disposition_check" CHECK ("disposition" IN ('NOT_ISSUED_RETIRED', 'ISSUED_UNPAID_RETAIN_IF_PAID', 'SETTLED_NO_ACTION', 'WAIVED_NO_ACTION', 'REVIEW_RETAINED')),
	CONSTRAINT "legacy_billing_dispositions_amount_check" CHECK ("bound_amount" IS NULL OR ("bound_amount" >= 0 AND "bound_amount" <> 'NaN'::numeric)),
	CONSTRAINT "legacy_billing_dispositions_invoice_check" CHECK ("invoice_id" IS NULL OR length("invoice_id") BETWEEN 1 AND 200),
	CONSTRAINT "legacy_billing_dispositions_retained_check" CHECK ("disposition" <> 'ISSUED_UNPAID_RETAIN_IF_PAID' OR ("bound_amount" IS NOT NULL AND "invoice_id" IS NOT NULL)),
	CONSTRAINT "legacy_billing_dispositions_evidence_check" CHECK (
		jsonb_typeof("evidence") = 'object'
		AND "evidence_sha256" = encode(sha256(convert_to("evidence"::text, 'UTF8')), 'hex'))
);
--> statement-breakpoint
ALTER TABLE "legacy_billing_dispositions" ADD CONSTRAINT "legacy_billing_dispositions_obligation_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "legacy_billing_dispositions" ADD CONSTRAINT "legacy_billing_dispositions_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."weekly_subscriptions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "legacy_billing_dispositions_subscription_idx" ON "legacy_billing_dispositions" USING btree ("subscription_id");
--> statement-breakpoint
CREATE FUNCTION public.guard_legacy_billing_disposition_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.billing_obligations o
                  WHERE o.id = NEW.obligation_id AND o.subscription_id = NEW.subscription_id AND o.purchased_weeks IS NULL) THEN
    RAISE EXCEPTION 'LEGACY_DISPOSITION_OBLIGATION: a disposition binds a legacy obligation of the named subscription' USING ERRCODE = '23514';
  END IF;
  NEW.recorded_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_legacy_billing_disposition_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER legacy_billing_dispositions_insert_guard BEFORE INSERT ON public.legacy_billing_dispositions
FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_billing_disposition_insert();
--> statement-breakpoint
CREATE TRIGGER legacy_billing_dispositions_append_only BEFORE UPDATE OR DELETE ON public.legacy_billing_dispositions
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER legacy_billing_dispositions_no_truncate BEFORE TRUNCATE ON public.legacy_billing_dispositions
FOR EACH STATEMENT EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON public.legacy_billing_dispositions FROM PUBLIC;
--> statement-breakpoint
-- Replaced guard 1 of 3 (0061 text; the only change is the marked adoption branch). A historical qualifying
-- source of an ADOPTED account takes its own timestamp as effective_at (never a caller value); any other event keeps
-- the database clock.
CREATE OR REPLACE FUNCTION public.guard_account_activity_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  observed timestamptz := public.prop_venturas_risk_now();
  lc public.account_lifecycles%ROWTYPE;
  src_order public.orders%ROWTYPE;
  src_exec public.trade_executions%ROWTYPE;
  eff timestamptz := observed;
  historical boolean := false;
  v_adopted_at timestamptz;
  v_source_at timestamptz;
BEGIN
  NEW.effective_at := observed;
  IF EXISTS (SELECT 1 FROM public.account_activity_events e
              WHERE e.trading_account_id = NEW.trading_account_id AND e.source_type = NEW.source_type
                AND e.source_id = NEW.source_id AND e.event_kind = NEW.event_kind) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF lc.state <> 'OPEN' THEN
    RAISE EXCEPTION 'ACCOUNT_ACTIVITY_LIFECYCLE_NOT_OPEN: activity is recorded only on an OPEN lifecycle' USING ERRCODE = '23514';
  END IF;
  -- 0066 adoption branch: only an ADOPTED account, only a source stamped at or before its adoption instant.
  SELECT a.adopted_at INTO v_adopted_at FROM public.account_lifecycle_adoptions a
   WHERE a.trading_account_id = NEW.trading_account_id AND a.lifecycle_id = NEW.lifecycle_id AND a.disposition = 'ADOPTED';
  IF FOUND THEN
    IF NEW.source_type = 'ORDER' THEN
      SELECT o.created_at INTO v_source_at FROM public.orders o
       WHERE o.id = NEW.source_id AND o.trading_account_id = NEW.trading_account_id;
    ELSE
      SELECT x.executed_at INTO v_source_at FROM public.trade_executions x
       WHERE x.id = NEW.source_id AND x.trading_account_id = NEW.trading_account_id;
    END IF;
    IF v_source_at IS NOT NULL AND v_source_at <= v_adopted_at THEN
      eff := v_source_at;
      historical := true;
      NEW.effective_at := v_source_at;
    END IF;
  END IF;
  IF eff < lc.activated_at THEN
    RAISE EXCEPTION 'ACCOUNT_ACTIVITY_BEFORE_ACTIVATION: activity cannot precede activation' USING ERRCODE = '23514';
  END IF;
  IF NOT historical AND observed >= lc.inactivity_deadline_at THEN
    RAISE EXCEPTION 'ACCOUNT_ACTIVITY_AFTER_DEADLINE: activity at or after the deadline never revives' USING ERRCODE = '23514';
  END IF;
  IF NEW.source_type = 'ORDER' THEN
    SELECT * INTO src_order FROM public.orders WHERE id = NEW.source_id;
    IF NOT FOUND OR src_order.trading_account_id <> NEW.trading_account_id
       OR src_order.status = 'REJECTED' OR NEW.reason_code <> src_order.order_type THEN
      RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the order is missing, foreign, rejected or mislabelled' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT * INTO src_exec FROM public.trade_executions WHERE id = NEW.source_id;
    IF NOT FOUND OR src_exec.trading_account_id <> NEW.trading_account_id THEN
      RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the execution is missing or foreign' USING ERRCODE = '23514';
    END IF;
    IF NEW.event_kind = 'TRADE_OPENED' THEN
      IF src_exec.execution_type <> 'OPEN' OR src_exec.close_reason IS NOT NULL OR NEW.reason_code <> 'OPEN' THEN
        RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the execution is not a trader opening fill' USING ERRCODE = '23514';
      END IF;
    ELSIF src_exec.execution_type NOT IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP')
       OR COALESCE(src_exec.close_reason, '') NOT IN ('MANUAL', 'STOP_LOSS', 'TAKE_PROFIT')
       OR NEW.reason_code <> src_exec.close_reason THEN
      RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the execution is not a trader-authored close' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Replaced guard 2 of 3 (0061 text; the only change is the marked ACTIVITY_LATE exemption). The late check is
-- skipped only for an event stamped at or before the ADOPTED instant of this lifecycle.
CREATE OR REPLACE FUNCTION public.guard_account_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  observed timestamptz := public.prop_venturas_risk_now();
  ev public.account_activity_events%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_IMMUTABLE: lifecycles are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.challenge_id IS DISTINCT FROM OLD.challenge_id
     OR NEW.funded_account_id IS DISTINCT FROM OLD.funded_account_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_IMMUTABLE: lifecycle identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state IN ('COMPLETED', 'PERMANENTLY_CLOSED') THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_FINAL: a % lifecycle is final', OLD.state USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_VERSION: version must advance by one' USING ERRCODE = '23514';
  END IF;
  IF NOT ((OLD.state = 'PENDING_ACTIVATION' AND NEW.state IN ('PENDING_ACTIVATION', 'OPEN'))
       OR (OLD.state = 'OPEN' AND NEW.state IN ('OPEN', 'COMPLETED', 'PERMANENTLY_CLOSED'))) THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TRANSITION: % -> % is not allowed', OLD.state, NEW.state USING ERRCODE = '23514';
  END IF;
  IF OLD.activated_at IS NOT NULL AND NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_IMMUTABLE: the activation instant is write-once' USING ERRCODE = '23514';
  END IF;
  -- Activity facts move only through an OPEN -> OPEN update that names a newer event of this lifecycle.
  IF NOT (OLD.state = 'OPEN' AND NEW.state = 'OPEN')
     AND (NEW.last_qualifying_activity_event_id IS DISTINCT FROM OLD.last_qualifying_activity_event_id
          OR NEW.last_qualifying_activity_at IS DISTINCT FROM OLD.last_qualifying_activity_at) THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY: only an OPEN lifecycle records qualifying activity' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'PENDING_ACTIVATION' AND NEW.state = 'OPEN' THEN
    IF NEW.activated_at IS NULL OR NEW.activated_at > observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVATION: the activation instant must be set and not in the future' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.account_lifecycle_accounts m WHERE m.lifecycle_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVATION: activation requires a mapped trading account' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD.state = 'OPEN' AND NEW.state = 'OPEN' THEN
    IF NEW.last_qualifying_activity_event_id IS DISTINCT FROM OLD.last_qualifying_activity_event_id THEN
      SELECT * INTO ev FROM public.account_activity_events WHERE id = NEW.last_qualifying_activity_event_id;
      IF NOT FOUND OR ev.lifecycle_id <> NEW.id OR ev.effective_at IS DISTINCT FROM NEW.last_qualifying_activity_at THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY: activity must name an event of this lifecycle at its exact instant' USING ERRCODE = '23514';
      END IF;
      IF ev.effective_at <= COALESCE(OLD.last_qualifying_activity_at, OLD.activated_at) THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY_REGRESSION: activity must be later than the recorded activity' USING ERRCODE = '23514';
      END IF;
      IF ev.effective_at >= OLD.inactivity_deadline_at
         AND NOT EXISTS (SELECT 1 FROM public.account_lifecycle_adoptions ad
                          WHERE ad.lifecycle_id = NEW.id AND ad.disposition = 'ADOPTED' AND ev.effective_at <= ad.adopted_at) THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY_LATE: activity at or after the deadline cannot move it' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT 1 FROM public.account_activity_events later
                  WHERE later.lifecycle_id = NEW.id AND later.effective_at > ev.effective_at) THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY_STALE: a later activity event exists' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.last_qualifying_activity_at IS DISTINCT FROM OLD.last_qualifying_activity_at THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY: the activity instant cannot change without its event' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.state = 'COMPLETED' THEN
    IF NEW.completed_at IS NULL OR NEW.completed_at > observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_COMPLETION: the completion instant must be set and not in the future' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.account_liquidation_intents i WHERE i.lifecycle_id = NEW.id AND i.state <> 'RECONCILED') THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_COMPLETION: an unreconciled liquidation remains' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.state = 'PERMANENTLY_CLOSED' THEN
    IF NEW.terminal_effective_at IS NULL OR NEW.terminal_reasons IS NULL THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: a terminal instant and reasons are required' USING ERRCODE = '23514';
    END IF;
    IF NEW.terminal_effective_at > observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: the terminal instant cannot be in the future' USING ERRCODE = '23514';
    END IF;
    IF NEW.terminal_reasons IS DISTINCT FROM ARRAY(
         SELECT d.reason FROM (SELECT DISTINCT r AS reason FROM unnest(NEW.terminal_reasons) AS r) d
          ORDER BY d.reason COLLATE "C") THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL_REASONS: reasons must be distinct and sorted' USING ERRCODE = '23514';
    END IF;
    IF 'INACTIVITY' = ANY (NEW.terminal_reasons) THEN
      IF OLD.inactivity_deadline_at > observed THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_INACTIVITY_NOT_DUE: the inactivity deadline has not been reached' USING ERRCODE = '23514';
      END IF;
      IF NEW.terminal_effective_at > OLD.inactivity_deadline_at THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: inactivity cannot be effective after its deadline' USING ERRCODE = '23514';
      END IF;
      IF cardinality(NEW.terminal_reasons) = 1 AND NEW.terminal_effective_at <> OLD.inactivity_deadline_at THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: an inactivity-only closure is effective exactly at its deadline' USING ERRCODE = '23514';
      END IF;
    END IF;
    NEW.terminal_recorded_at := observed;
  END IF;
  NEW.updated_at := observed;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Replaced guard 3 of 3 (0063 text; the only change is the marked adoption upgrade). Exactly scope NULL ->
-- EVALUATION, plan NULL -> value and activated_at NULL -> value on a non-shared evaluation row that an ADOPTED
-- adoption row of this same transaction names, with paid_through unchanged and price_version_id still NULL.
CREATE OR REPLACE FUNCTION public.prop_venturas_subscription_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE adopting boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    adopting := OLD.scope IS NULL AND NEW.scope = 'EVALUATION' AND OLD.plan IS NULL AND NEW.plan IS NOT NULL
      AND OLD.activated_at IS NULL AND NEW.activated_at IS NOT NULL
      AND OLD.price_version_id IS NULL AND NEW.price_version_id IS NULL
      AND OLD.evaluation_challenge_id IS NOT NULL AND OLD.funded_account_id IS NULL
      AND NEW.paid_through IS NOT DISTINCT FROM OLD.paid_through
      AND EXISTS (SELECT 1 FROM public.account_lifecycle_adoptions a
                   WHERE a.subscription_id = OLD.id AND a.disposition = 'ADOPTED'
                     AND a.xmin::text::bigint = (txid_current() % 4294967296));
  END IF;
  IF TG_OP = 'DELETE'
     OR ROW(OLD.id, OLD.user_id, OLD.initial_checkout_id, OLD.account_size, OLD.weekly_fee, OLD.unlock_fee, OLD.renewal_anchor, OLD.created_at)
        IS DISTINCT FROM ROW(NEW.id, NEW.user_id, NEW.initial_checkout_id, NEW.account_size, NEW.weekly_fee, NEW.unlock_fee, NEW.renewal_anchor, NEW.created_at)
     OR (OLD.evaluation_challenge_id IS NOT NULL AND OLD.evaluation_challenge_id IS DISTINCT FROM NEW.evaluation_challenge_id)
     OR (OLD.funded_account_id IS NOT NULL AND OLD.funded_account_id IS DISTINCT FROM NEW.funded_account_id)
     OR (OLD.paid_through IS NOT NULL AND (NEW.paid_through IS NULL OR NEW.paid_through < OLD.paid_through))
     OR (NOT adopting AND ROW(OLD.scope, OLD.plan, OLD.price_version_id) IS DISTINCT FROM ROW(NEW.scope, NEW.plan, NEW.price_version_id))
     OR (OLD.activated_at IS NOT NULL AND OLD.activated_at IS DISTINCT FROM NEW.activated_at) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_SNAPSHOT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW.evaluation_challenge_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.challenges c WHERE c.id = NEW.evaluation_challenge_id AND c.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_ACCOUNT_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF NEW.funded_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.funded_accounts f
       WHERE f.id = NEW.funded_account_id AND f.user_id = NEW.user_id
         AND (NEW.scope IS NOT NULL OR f.source_challenge_id = NEW.evaluation_challenge_id)) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_FUNDED_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF NEW.scope IS NOT NULL AND NEW.paid_through IS DISTINCT FROM OLD.paid_through THEN
    IF NEW.paid_through IS NULL OR NOT EXISTS (SELECT 1 FROM public.billing_periods b
         WHERE b.subscription_id = NEW.id AND b.kind IS NOT NULL AND b.period_end = NEW.paid_through
           AND b.previous_paid_through IS NOT DISTINCT FROM OLD.paid_through
           AND (OLD.activated_at IS NOT NULL OR b.activated_at = NEW.activated_at)
           AND b.xmin::text::bigint = (txid_current() % 4294967296)) THEN
      RAISE EXCEPTION 'SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Legacy billing barriers B1 to B5. Each is a no-op until the generation row is LIVE; at LIVE a stale legacy
-- writer is refused (SQLSTATE 23514, LEGACY_BILLING_RETIRED). Rolling-shaped writes are never touched.
CREATE FUNCTION public.guard_legacy_billing_barrier() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE legacy boolean := false;
BEGIN
  IF NOT public.rolling_authority_live() THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'billing_obligations' THEN
    legacy := NEW.purchased_weeks IS NULL;
  ELSIF TG_TABLE_NAME = 'billing_periods' THEN
    legacy := NEW.kind IS NULL;
  ELSIF TG_TABLE_NAME = 'weekly_subscriptions' THEN
    legacy := (TG_OP = 'INSERT' AND NEW.scope IS NULL)
      OR (TG_OP = 'UPDATE' AND OLD.scope IS NULL AND NEW.paid_through IS DISTINCT FROM OLD.paid_through);
  ELSIF TG_TABLE_NAME = 'payments' THEN
    legacy := NEW.billing_obligation_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.billing_obligations o
               WHERE o.id = NEW.billing_obligation_id AND o.purchased_weeks IS NULL);
  ELSIF TG_TABLE_NAME = 'risk_breaches' THEN
    legacy := NEW.rule_type = 'FUNDED_INACTIVITY';
  END IF;
  IF legacy THEN
    RAISE EXCEPTION 'LEGACY_BILLING_RETIRED: % writes of the legacy calendar model are retired', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_legacy_billing_barrier() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER lifecycle_authority_b1_billing_obligations BEFORE INSERT ON public.billing_obligations
FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_billing_barrier();
--> statement-breakpoint
CREATE TRIGGER lifecycle_authority_b2_billing_periods BEFORE INSERT ON public.billing_periods
FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_billing_barrier();
--> statement-breakpoint
CREATE TRIGGER lifecycle_authority_b3_weekly_subscriptions BEFORE INSERT OR UPDATE OF paid_through ON public.weekly_subscriptions
FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_billing_barrier();
--> statement-breakpoint
CREATE TRIGGER lifecycle_authority_b4_payments BEFORE INSERT ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_billing_barrier();
--> statement-breakpoint
CREATE TRIGGER lifecycle_authority_b5_risk_breaches BEFORE INSERT ON public.risk_breaches
FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_billing_barrier();
