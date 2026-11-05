-- D-77 boundary-day release schema on the EOD-equity reference (rolling model, design 3.2).
--
-- A boundary day the Engine could not verify leaves account_day_authorities BLOCKED. This migration adds the
-- append-only release record and the single SECURITY DEFINER routine that may release such a day. The Admin API
-- and UI that call it are a later phase.
--
--   * No typed reference number is ever accepted. The routine rebuilds the daily_risk_states row itself:
--       flat capture   -> reference equity = the captured closed balance (VERIFIED_FLAT), no number is accepted;
--       exposed capture -> refused until an independently verified durable equity proof is available.
--                          Quote IDs alone do not prove equity; caller-supplied arithmetic is not authority.
--     No evidence means no release: the account stays restricted.
--   * The row is inserted as UTC_FENCE_VERIFIED, so guard_daily_risk_evidence (0059) recomputes the floor
--     (R - S * pct / 100) from the durable capture; a release can never lower a floor below what that guard
--     computes. A release that would start the day at or below the daily or trailing floor is refused.
--   * Idempotent on the key; a replay with different arguments is refused.
--   * Lock order: trading_accounts, then account_day_authorities (as every other day routine).

CREATE TABLE "account_day_boundary_releases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"broker_trading_day" date NOT NULL,
	"authority_blocked_reason" text NOT NULL,
	"evidence_capture_id" uuid NOT NULL,
	"daily_risk_state_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"audit_event_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "account_day_boundary_releases_idempotency_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "account_day_boundary_releases_account_day_unique" UNIQUE("trading_account_id","broker_trading_day"),
	CONSTRAINT "account_day_boundary_releases_reason_check" CHECK (length("reason") BETWEEN 3 AND 1000),
	CONSTRAINT "account_day_boundary_releases_blocked_reason_check" CHECK (length("authority_blocked_reason") BETWEEN 1 AND 200),
	CONSTRAINT "account_day_boundary_releases_idempotency_check" CHECK (length("idempotency_key") BETWEEN 8 AND 200)
);
--> statement-breakpoint
ALTER TABLE "account_day_boundary_releases" ADD CONSTRAINT "account_day_boundary_releases_account_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_day_boundary_releases" ADD CONSTRAINT "account_day_boundary_releases_capture_fk" FOREIGN KEY ("evidence_capture_id") REFERENCES "public"."risk_boundary_captures"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_day_boundary_releases" ADD CONSTRAINT "account_day_boundary_releases_daily_state_fk" FOREIGN KEY ("daily_risk_state_id") REFERENCES "public"."daily_risk_states"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_day_boundary_releases" ADD CONSTRAINT "account_day_boundary_releases_admin_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_day_boundary_releases" ADD CONSTRAINT "account_day_boundary_releases_audit_fk" FOREIGN KEY ("audit_event_id") REFERENCES "public"."admin_audit_events"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "account_day_boundary_releases_account_idx" ON "account_day_boundary_releases" ("trading_account_id", "created_at" DESC);
--> statement-breakpoint
CREATE TRIGGER account_day_boundary_releases_append_only BEFORE UPDATE OR DELETE ON public.account_day_boundary_releases FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER account_day_boundary_releases_no_truncate BEFORE TRUNCATE ON public.account_day_boundary_releases FOR EACH STATEMENT EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
REVOKE ALL ON public.account_day_boundary_releases FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.release_blocked_boundary_day(
  p_account_id uuid, p_trading_day date, p_capture_id uuid, p_admin_id uuid, p_reason text,
  p_audit_event_id uuid, p_idempotency_key text, p_quote_ids uuid[] DEFAULT NULL, p_computed_equity numeric DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  t public.trading_accounts; a public.account_day_authorities; capture public.risk_boundary_captures;
  prior public.account_day_boundary_releases; dd public.drawdown_states;
  reference_mode text; pct numeric; principal numeric; equity numeric; floor_value numeric;
  evidence text; quotes jsonb; state_id uuid; release_id uuid; blocked_reason text;
BEGIN
  IF p_account_id IS NULL OR p_trading_day IS NULL OR p_capture_id IS NULL OR p_admin_id IS NULL OR p_audit_event_id IS NULL
     OR p_reason IS NULL OR length(p_reason) NOT BETWEEN 3 AND 1000
     OR p_idempotency_key IS NULL OR length(p_idempotency_key) NOT BETWEEN 8 AND 200 THEN
    RAISE EXCEPTION 'BOUNDARY_RELEASE_ARGUMENTS_INVALID' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO t FROM public.trading_accounts WHERE id = p_account_id FOR UPDATE;
  IF t.id IS NULL THEN RAISE EXCEPTION 'BOUNDARY_RELEASE_ACCOUNT_UNKNOWN' USING ERRCODE = '23514'; END IF;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id = p_account_id FOR UPDATE;
  SELECT * INTO prior FROM public.account_day_boundary_releases WHERE idempotency_key = p_idempotency_key;
  IF prior.id IS NOT NULL THEN
    IF prior.trading_account_id IS DISTINCT FROM p_account_id OR prior.broker_trading_day IS DISTINCT FROM p_trading_day
       OR prior.evidence_capture_id IS DISTINCT FROM p_capture_id OR prior.admin_id IS DISTINCT FROM p_admin_id
       OR prior.reason IS DISTINCT FROM p_reason OR prior.audit_event_id IS DISTINCT FROM p_audit_event_id THEN
      RAISE EXCEPTION 'BOUNDARY_RELEASE_IDEMPOTENCY_CONFLICT' USING ERRCODE = '23514';
    END IF;
    RETURN prior.id;
  END IF;
  IF a.trading_account_id IS NULL OR a.status <> 'BLOCKED' OR a.blocked_reason IS NULL THEN
    RAISE EXCEPTION 'BOUNDARY_DAY_NOT_BLOCKED' USING ERRCODE = '23514';
  END IF;
  IF COALESCE(a.diagnostic->>'permanent', 'false') = 'true' THEN
    RAISE EXCEPTION 'BOUNDARY_RELEASE_PERMANENT_BLOCK' USING ERRCODE = '23514';
  END IF;
  IF a.diagnostic->>'day' IS DISTINCT FROM p_trading_day::text THEN
    RAISE EXCEPTION 'BOUNDARY_RELEASE_DAY_MISMATCH' USING ERRCODE = '23514';
  END IF;
  blocked_reason := a.blocked_reason;
  SELECT * INTO capture FROM public.risk_boundary_captures WHERE id = p_capture_id;
  IF capture.id IS NULL OR capture.trading_account_id <> p_account_id OR capture.trading_day <> p_trading_day THEN
    RAISE EXCEPTION 'BOUNDARY_RELEASE_CAPTURE_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.daily_risk_states s WHERE s.trading_account_id = p_account_id AND s.broker_trading_day = p_trading_day) THEN
    RAISE EXCEPTION 'BOUNDARY_DAY_ALREADY_RECORDED' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.admin_audit_events e
      WHERE e.id = p_audit_event_id AND e.actor_id = p_admin_id AND e.action = 'RISK_BOUNDARY_DAY_RELEASE'
        AND e.target_type = 'TRADING_ACCOUNT' AND e.target_id = p_account_id::text AND e.recorded_in_transaction) THEN
    RAISE EXCEPTION 'BOUNDARY_RELEASE_AUDIT_REQUIRED' USING ERRCODE = '23514';
  END IF;
  reference_mode := t.rule_snapshot->>'dailyReferenceMode';
  IF reference_mode IS DISTINCT FROM 'EOD_EQUITY' THEN
    RAISE EXCEPTION 'BOUNDARY_RELEASE_MODE_UNSUPPORTED' USING ERRCODE = '23514';
  END IF;
  pct := (capture.rules->>'dailyLossPercent')::numeric;
  principal := (capture.rules->>'startingBalance')::numeric;
  IF pct IS NULL OR pct <= 0 OR pct > 100 THEN RAISE EXCEPTION 'BOUNDARY_RULE_PERCENT_INVALID' USING ERRCODE = '23514'; END IF;
  IF principal IS NULL OR principal <= 0 THEN RAISE EXCEPTION 'BOUNDARY_RULE_PRINCIPAL_INVALID' USING ERRCODE = '23514'; END IF;
  IF jsonb_array_length(capture.exposure->'positions') = 0 THEN
    -- Flat: the reference is the captured closed balance. No number may be supplied.
    IF p_computed_equity IS NOT NULL OR (p_quote_ids IS NOT NULL AND cardinality(p_quote_ids) > 0) THEN
      RAISE EXCEPTION 'BOUNDARY_RELEASE_REFERENCE_NOT_ACCEPTED' USING ERRCODE = '23514';
    END IF;
    equity := capture.closed_balance; evidence := 'VERIFIED_FLAT'; quotes := NULL;
  ELSE
    -- Exposed valuation requires the Engine's contract-size, conversion and rounding rules. Do not
    -- accept a typed reference or create a second, incomplete valuation authority in this routine.
    RAISE EXCEPTION 'BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE' USING ERRCODE = '23514';
  END IF;
  equity := round(equity, 8);
  floor_value := round(equity - principal * pct / 100, 8);
  SELECT * INTO dd FROM public.drawdown_states WHERE trading_account_id = p_account_id FOR UPDATE;
  IF equity <= floor_value OR (dd.trading_account_id IS NOT NULL AND dd.drawdown_type = 'TRAILING_BALANCE' AND equity <= dd.current_floor) THEN
    RAISE EXCEPTION 'BOUNDARY_RELEASE_BREACH_RECONCILIATION_REQUIRED' USING ERRCODE = '23514';
  END IF;
  state_id := gen_random_uuid();
  INSERT INTO public.daily_risk_states
    (id, trading_account_id, broker_trading_day, reference_balance, reference_equity, daily_reference, daily_floor, reference_source,
     captured_at, rule_snapshot_version, provenance, balance_version, boundary_capture_id, equity_evidence, quote_evidence)
  VALUES (state_id, p_account_id, p_trading_day, capture.closed_balance, equity, equity, floor_value, 'EOD_MAX',
     capture.captured_at, (capture.rules->>'ruleSnapshotVersion')::int, 'UTC_FENCE_VERIFIED', capture.balance_version,
     capture.id, evidence, quotes);
  release_id := gen_random_uuid();
  INSERT INTO public.account_day_boundary_releases
    (id, trading_account_id, broker_trading_day, authority_blocked_reason, evidence_capture_id, daily_risk_state_id,
     admin_id, reason, audit_event_id, idempotency_key, created_at)
  VALUES (release_id, p_account_id, p_trading_day, blocked_reason, capture.id, state_id, p_admin_id, p_reason,
     p_audit_event_id, p_idempotency_key, public.prop_venturas_risk_now());
  -- Hand the day back to the ordinary release routine; when its time conditions are not met the day stays
  -- BLOCKED and the Engine's next recovery pass finalizes it from the verified row.
  PERFORM public.release_account_day(p_account_id, a.fence_id, p_trading_day);
  RETURN release_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.release_blocked_boundary_day(uuid, date, uuid, uuid, text, uuid, text, uuid[], numeric) FROM PUBLIC;
