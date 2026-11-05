-- BR-D01 (founder decisions D-01, D-56, D-62, D-65; rolling-model decisions D1 to D3): the evaluation
-- daily and trailing floors become equity-based with a fixed offset from the original principal.
-- The mode is spelled EOD_EQUITY in an account's rule snapshot and applies to NEW sales only.
--
--   DailyFloor   = round_half_up_8dp(R - S * dailyLossPercent / 100)   R = verified equity at 00:00 UTC
--   TrailingFloor = round_half_up_8dp(H - S * overallLossPercent / 100) H = highest committed closed balance
--   S = original phase principal (capture.rules.startingBalance / trading_accounts.starting_balance)
--
-- Forward-only. Applied migrations are untouched and no daily_risk_states row is rewritten (D-56: a
-- day keeps the basis it was verified under). No trigger is disabled. Existing accounts keep
-- EOD_CLOSED_BALANCE: this migration does NOT switch any account snapshot (design OI-1); adopting
-- existing accounts is a separate, later, explicit step.
--
--   1. guard_daily_risk_evidence(): only the UTC_FENCE_VERIFIED branch changes, and only for an
--      account whose rule snapshot says dailyReferenceMode = 'EOD_EQUITY': reference_equity must be
--      present, daily_reference = round(reference_equity, 8) and
--      daily_floor = round(daily_reference - S * pct / 100, 8). Every other account keeps the
--      original closed-balance contract unchanged. The mode is read from the account's own rule
--      snapshot (not account_day_rules(), so frozen_rules stay comparable across this migration).
--      reference_source stays 'EOD_MAX' (it names the capture kind; no CHECK change).
--   2. Rule version 4 (D-62): the EOD_EQUITY generation, published for new sales exactly like 0047
--      published version 3. Version 3 becomes SUPERSEDED and keeps its rows; existing challenges keep
--      pointing at it.
--   3. guard_trailing_drawdown_state(): defense in depth for the settlement ratchet. For an EOD_EQUITY
--      account the trailing high-water mark never decreases and current_floor must equal
--      round(highest_balance - S * rule_percent / 100, 8).

-- 1. Evidence trigger -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_daily_risk_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; capture public.risk_boundary_captures; rule jsonb; pct numeric;
  reference_mode text; expected_reference numeric; expected_floor numeric; principal numeric;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD.provenance <> 'LEGACY_UNVERIFIED' THEN RAISE EXCEPTION 'Verified daily risk evidence is immutable' USING ERRCODE='23514'; END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  END IF;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=NEW.trading_account_id;
  rule := public.account_day_rules(NEW.trading_account_id);
  IF NEW.provenance='LEGACY_UNVERIFIED' AND NEW.reference_source='STARTING_BALANCE'
     AND NEW.broker_trading_day=a.starting_day AND NEW.reference_balance=a.provisioning_balance
     AND NEW.reference_equity=a.provisioning_balance AND NEW.daily_reference=a.provisioning_balance
     AND EXISTS (SELECT 1 FROM public.balance_mutations WHERE trading_account_id=NEW.trading_account_id
                 AND balance_version=0 AND source_type='INITIAL_ACCOUNT' AND after_balance=a.provisioning_balance)
     AND rule->>'dailyLossPercent' IS NOT NULL
     AND NEW.rule_snapshot_version=(rule->>'ruleSnapshotVersion')::int
     AND NEW.daily_floor=round(NEW.daily_reference*(1-(rule->>'dailyLossPercent')::numeric/100),8) THEN
    NEW.provenance := 'PROVISIONING_VERIFIED'; NEW.balance_version := 0; NEW.equity_evidence := 'VERIFIED_FLAT';
  END IF;
  IF NEW.provenance='PROVISIONING_VERIFIED' THEN
    IF NEW.broker_trading_day IS DISTINCT FROM a.starting_day OR NEW.balance_version<>0
       OR NEW.reference_source<>'STARTING_BALANCE' OR NEW.reference_balance IS DISTINCT FROM a.provisioning_balance
       OR NEW.daily_reference IS DISTINCT FROM a.provisioning_balance
       OR NEW.reference_equity IS DISTINCT FROM a.provisioning_balance
       OR NEW.rule_snapshot_version IS DISTINCT FROM (a.diagnostic->>'provisioningRuleSnapshotVersion')::int
       OR NOT EXISTS (SELECT 1 FROM public.balance_mutations WHERE trading_account_id=NEW.trading_account_id
         AND balance_version=0 AND source_type='INITIAL_ACCOUNT' AND after_balance=a.provisioning_balance)
       OR (a.diagnostic->'provisioningRules'->>'dailyLossPercent') IS NULL
       OR NEW.daily_floor IS DISTINCT FROM round(a.provisioning_balance*(1-(a.diagnostic->'provisioningRules'->>'dailyLossPercent')::numeric/100),8)
       THEN RAISE EXCEPTION 'PROVISIONING_EVIDENCE_CONFLICT'; END IF;
  ELSIF NEW.provenance='UTC_FENCE_VERIFIED' THEN
    SELECT * INTO capture FROM public.risk_boundary_captures WHERE id=NEW.boundary_capture_id;
    IF capture.id IS NULL OR capture.trading_account_id<>NEW.trading_account_id OR capture.trading_day<>NEW.broker_trading_day
       OR capture.balance_version<>NEW.balance_version OR capture.closed_balance<>NEW.reference_balance
       OR NEW.reference_source<>'EOD_MAX'
       OR NEW.rule_snapshot_version<>(capture.rules->>'ruleSnapshotVersion')::int THEN RAISE EXCEPTION 'BOUNDARY_DAILY_EVIDENCE_CONFLICT'; END IF;
    -- The basis is the account's own rule snapshot. Only the explicit EOD_EQUITY mode changes the
    -- contract; a missing or any other value keeps the closed-balance reference.
    SELECT t.rule_snapshot->>'dailyReferenceMode' INTO reference_mode
      FROM public.trading_accounts t WHERE t.id=NEW.trading_account_id;
    IF reference_mode = 'EOD_EQUITY' THEN
      IF NEW.reference_equity IS NULL THEN RAISE EXCEPTION 'BOUNDARY_DAILY_EVIDENCE_CONFLICT'; END IF;
      expected_reference := round(NEW.reference_equity, 8);
    ELSE
      expected_reference := capture.closed_balance;
    END IF;
    IF NEW.daily_reference<>expected_reference THEN RAISE EXCEPTION 'BOUNDARY_DAILY_EVIDENCE_CONFLICT'; END IF;
    pct := (capture.rules->>'dailyLossPercent')::numeric;
    IF pct IS NULL OR pct<=0 OR pct>100 THEN RAISE EXCEPTION 'BOUNDARY_RULE_PERCENT_INVALID'; END IF;
    IF reference_mode = 'EOD_EQUITY' THEN
      principal := (capture.rules->>'startingBalance')::numeric;
      IF principal IS NULL OR principal<=0 THEN RAISE EXCEPTION 'BOUNDARY_RULE_PRINCIPAL_INVALID'; END IF;
      expected_floor := round(expected_reference - principal*pct/100, 8);
    ELSE
      expected_floor := round(capture.closed_balance*(1-pct/100), 8);
    END IF;
    IF NEW.daily_floor<>expected_floor THEN RAISE EXCEPTION 'BOUNDARY_RULE_PERCENT_INVALID'; END IF;
    IF NEW.equity_evidence='VERIFIED_FLAT' AND jsonb_array_length(capture.exposure->'positions')<>0 THEN RAISE EXCEPTION 'BOUNDARY_NOT_FLAT'; END IF;
    IF NEW.equity_evidence='VERIFIED_MARKET' AND (jsonb_array_length(capture.exposure->'positions')=0
       OR jsonb_typeof(NEW.quote_evidence)<>'array' OR jsonb_array_length(NEW.quote_evidence)=0
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.quote_evidence) q WHERE NOT EXISTS (
         SELECT 1 FROM public.risk_boundary_quotes durable WHERE durable.id=(q->>'id')::uuid
         AND durable.boundary_at=capture.boundary_at AND durable.symbol=q->>'symbol'
         AND durable.bid=(q->>'bid')::numeric AND durable.ask=(q->>'ask')::numeric
         AND durable.provider=q->>'provider'
         AND durable.provider_timestamp=(q->>'provider_timestamp')::timestamptz
         AND durable.provider_timestamp BETWEEN capture.boundary_at-interval '30 seconds' AND capture.boundary_at
         AND durable.provider_timestamp<=durable.received_at AND durable.received_at<=durable.accepted_at
         AND NOT durable.conflicted))) THEN RAISE EXCEPTION 'BOUNDARY_QUOTES_UNPROVEN'; END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint

-- 2. Rule version 4 for new sales (D-62), the 0047 pattern ---------------------------------------
-- Catalog authorities are locked for the atomic version switch; no account locks.
LOCK TABLE challenge_models, challenge_model_rule_versions, challenge_model_phase_rules,
  challenge_products IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  model_row challenge_models%ROWTYPE;
  current_rule challenge_model_rule_versions%ROWTYPE;
  next_id uuid := gen_random_uuid();
  authorized_fields text[] := ARRAY['id','rule_version','status','effective_at','created_at'];
  previous_phases jsonb;
BEGIN
  SELECT * INTO STRICT model_row FROM challenge_models
   WHERE model_code='PROP_VENTURAS_ONE_STEP' AND challenge_type='ONE_STEP' AND status='ACTIVE';
  IF (SELECT count(*) FROM challenge_models WHERE status='ACTIVE')<>1
    OR (SELECT count(*) FROM challenge_model_rule_versions WHERE status='ACTIVE')<>1 THEN
    RAISE EXCEPTION 'BRD01_CANONICAL_CATALOG_INVALID';
  END IF;
  SELECT * INTO STRICT current_rule FROM challenge_model_rule_versions
   WHERE model_id=model_row.id AND status='ACTIVE';
  IF current_rule.rule_version=4 THEN
    -- Direct replay: version 4 is already the single active version; prove it and stop.
    IF (SELECT count(*) FROM challenge_products WHERE status='ACTIVE' AND model_rule_version_id=current_rule.id AND product_version=4)<>5 THEN
      RAISE EXCEPTION 'BRD01_FINAL_CATALOG_INVALID';
    END IF;
    RETURN;
  END IF;
  -- Fail closed unless the predecessor is exactly the approved version 3 with no duration cap.
  IF current_rule.rule_version<>3 OR current_rule.duration_days IS NOT NULL
    OR current_rule.daily_loss_percent<>2 OR current_rule.overall_loss_percent<>4
    OR current_rule.consistency_percent<>35 OR current_rule.special_rule_type<>'NONE'
    OR (SELECT count(*) FROM challenge_model_phase_rules WHERE rule_version_id=current_rule.id)<>1
    OR (SELECT count(*) FROM challenge_products WHERE status='ACTIVE')<>5
    OR EXISTS(SELECT 1 FROM challenge_products WHERE status='ACTIVE'
      AND (model_id IS DISTINCT FROM model_row.id OR model_rule_version_id IS DISTINCT FROM current_rule.id
        OR product_version<>3 OR billing_kind<>'WEEKLY' OR challenge_type<>'ONE_STEP'))
    OR EXISTS(SELECT 1 FROM challenge_model_rule_versions WHERE model_id=model_row.id AND rule_version=4) THEN
    RAISE EXCEPTION 'BRD01_PREDECESSOR_RULE_INVALID';
  END IF;
  SELECT jsonb_agg(to_jsonb(p) ORDER BY phase_number) INTO previous_phases
    FROM challenge_model_phase_rules p WHERE p.rule_version_id=current_rule.id;

  UPDATE challenge_model_rule_versions SET status='SUPERSEDED' WHERE id=current_rule.id;
  INSERT INTO challenge_model_rule_versions
  SELECT (jsonb_populate_record(NULL::challenge_model_rule_versions,
    to_jsonb(current_rule) || jsonb_build_object('id',next_id,'rule_version',4,
      'status','ACTIVE','effective_at',CURRENT_TIMESTAMP,'created_at',CURRENT_TIMESTAMP))).*;
  INSERT INTO challenge_model_phase_rules
  SELECT (jsonb_populate_record(NULL::challenge_model_phase_rules,
    to_jsonb(p) || jsonb_build_object('id',gen_random_uuid(),'rule_version_id',next_id))).*
  FROM challenge_model_phase_rules p WHERE p.rule_version_id=current_rule.id;
  UPDATE challenge_products SET model_rule_version_id=next_id,product_version=4,
    updated_at=CURRENT_TIMESTAMP
  WHERE model_id=model_row.id AND billing_kind='WEEKLY' AND status='ACTIVE';

  -- Prove the complete final state: the predecessor is history only (status), version 4 differs
  -- from it in the authorized fields only, and its phase rules and the five products follow it.
  IF (SELECT count(*) FROM challenge_model_rule_versions WHERE status='ACTIVE')<>1
    OR NOT EXISTS(SELECT 1 FROM challenge_model_rule_versions v WHERE v.id=next_id AND v.rule_version=4
      AND v.status='ACTIVE' AND v.model_id=model_row.id
      AND (to_jsonb(v)-authorized_fields) IS NOT DISTINCT FROM (to_jsonb(current_rule)-authorized_fields))
    OR (SELECT to_jsonb(v) FROM challenge_model_rule_versions v WHERE v.id=current_rule.id)
       IS DISTINCT FROM (to_jsonb(current_rule)||'{"status":"SUPERSEDED"}'::jsonb)
    OR (SELECT jsonb_agg(to_jsonb(p) ORDER BY phase_number)
          FROM challenge_model_phase_rules p WHERE p.rule_version_id=current_rule.id) IS DISTINCT FROM previous_phases
    OR (SELECT jsonb_agg(to_jsonb(p)-ARRAY['id','rule_version_id'] ORDER BY phase_number)
          FROM challenge_model_phase_rules p WHERE p.rule_version_id=next_id) IS DISTINCT FROM
       (SELECT jsonb_agg(to_jsonb(p)-ARRAY['id','rule_version_id'] ORDER BY phase_number)
          FROM challenge_model_phase_rules p WHERE p.rule_version_id=current_rule.id)
    OR (SELECT count(*) FROM challenge_products WHERE status='ACTIVE' AND model_rule_version_id=next_id AND product_version=4)<>5 THEN
    RAISE EXCEPTION 'BRD01_FINAL_CATALOG_INVALID';
  END IF;
END $$;
--> statement-breakpoint

-- 3. Trailing drawdown guard (design D3) ------------------------------------------------------------
-- Only TRAILING_BALANCE rows of EOD_EQUITY accounts are constrained; legacy modes are untouched.
CREATE OR REPLACE FUNCTION public.guard_trailing_drawdown_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE principal numeric; reference_mode text;
BEGIN
  IF NEW.drawdown_type <> 'TRAILING_BALANCE' THEN RETURN NEW; END IF;
  SELECT t.starting_balance, t.rule_snapshot->>'dailyReferenceMode' INTO principal, reference_mode
    FROM public.trading_accounts t WHERE t.id = NEW.trading_account_id;
  IF reference_mode IS DISTINCT FROM 'EOD_EQUITY' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.drawdown_type = 'TRAILING_BALANCE' AND NEW.highest_balance < OLD.highest_balance THEN
    RAISE EXCEPTION 'TRAILING_HIGH_WATER_DECREASED' USING ERRCODE = '23514';
  END IF;
  IF principal IS NULL OR principal <= 0 OR NEW.highest_balance IS NULL
     OR NEW.current_floor IS DISTINCT FROM round(NEW.highest_balance - principal * NEW.rule_percent / 100, 8) THEN
    RAISE EXCEPTION 'TRAILING_FLOOR_FORMULA_VIOLATED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_trailing_drawdown_state() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS drawdown_states_trailing_guard ON public.drawdown_states;
--> statement-breakpoint
CREATE TRIGGER drawdown_states_trailing_guard BEFORE INSERT OR UPDATE ON public.drawdown_states
FOR EACH ROW EXECUTE FUNCTION public.guard_trailing_drawdown_state();
