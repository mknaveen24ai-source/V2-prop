-- LOCAL-CATALOG-COMPATIBILITY-001 / historical-retention-v1.
-- Semantically supersedes original 0047 for retained historical catalogs.
-- The sole invariant change is canonical-model-scoped active-rule authority;
-- retired model rules remain historical and unchanged. The original file did not execute.
-- BR003: prospective catalog rules only. Existing evaluations are unchanged.
-- Historical version 2 retains its 30-day duration and all non-duration values.
-- Catalog authorities are locked for the atomic version switch; no account locks.
LOCK TABLE challenge_models, challenge_model_rule_versions, challenge_model_phase_rules,
  challenge_products IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  previous challenge_model_rule_versions%ROWTYPE;
  current_rule challenge_model_rule_versions%ROWTYPE;
  historical_after challenge_model_rule_versions%ROWTYPE;
  canonical_id uuid := md5('pipzora:model:PIPZORA_ONE_STEP')::uuid;
  next_id uuid := gen_random_uuid();
  authorized_fields text[] := ARRAY['id','rule_version','status','duration_days','effective_at','created_at'];
  previous_phases jsonb;
BEGIN
  IF (SELECT count(*) FROM challenge_models WHERE status='ACTIVE')<>1
    OR NOT EXISTS(SELECT 1 FROM challenge_models WHERE id=canonical_id
      AND model_code='PIPZORA_ONE_STEP' AND model_number=25 AND model_name='Pipzora One-Step'
      AND challenge_type='ONE_STEP' AND status='ACTIVE')
    OR (SELECT count(*) FROM challenge_model_rule_versions WHERE model_id=canonical_id AND status='ACTIVE')<>1
    OR NOT EXISTS(SELECT 1 FROM challenge_model_rule_versions
      WHERE model_id=canonical_id AND status='ACTIVE' AND rule_version IN (2,3)) THEN
    RAISE EXCEPTION 'BR003_CANONICAL_CATALOG_INVALID';
  END IF;
  SELECT * INTO STRICT current_rule FROM challenge_model_rule_versions
    WHERE model_id=canonical_id AND status='ACTIVE';
  SELECT * INTO previous FROM challenge_model_rule_versions
    WHERE model_id=canonical_id AND rule_version=2;
  -- Validate historical authority in both branches; never repair an unexpected predecessor.
  IF previous.id IS DISTINCT FROM md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid
    OR previous.duration_days IS DISTINCT FROM 30
    OR previous.status IS DISTINCT FROM (CASE WHEN current_rule.rule_version=2 THEN 'ACTIVE' ELSE 'SUPERSEDED' END)
    OR previous.effective_at IS DISTINCT FROM '2026-10-06T00:00:00Z'::timestamptz
    OR previous.created_at IS DISTINCT FROM '2026-10-06T00:00:00Z'::timestamptz
    OR (to_jsonb(previous)-authorized_fields-'model_id') IS DISTINCT FROM
      '{"daily_loss_percent":2,"overall_loss_percent":4,"consistency_percent":35,
        "journey_minimum_trading_days":0,"special_rule_type":"NONE",
        "precision_required_score":null,"precision_average_planned_risk_percent":null,
        "precision_max_best_day_percent":null,"precision_max_single_day_loss_percent":null,
        "axis_max_combined_planned_risk_percent":null,"ea_bots_allowed":true,
        "scalping_allowed":true,"swing_allowed":true,"overnight_allowed":true,
        "weekend_allowed":true,"copy_trading_allowed":true,"maximum_open_positions":null,
        "news_provider":"FOREX_FACTORY","news_impact":"HIGH","news_window_minutes":3,"news_strike_limit":2}'::jsonb
    OR (SELECT count(*) FROM challenge_model_phase_rules WHERE rule_version_id=previous.id)<>1
    OR NOT EXISTS(SELECT 1 FROM challenge_model_phase_rules p WHERE p.rule_version_id=previous.id
      AND p.id=md5('pipzora:phase:PIPZORA_ONE_STEP:2:1')::uuid
      AND (to_jsonb(p)-ARRAY['id','rule_version_id'])=
        '{"phase_number":1,"profit_target_percent":12,"minimum_trading_days":0,
          "required_profitable_days":0,"required_green_days":0,"qualifying_day_percent":null,
          "required_profitable_weeks":0,"qualifying_week_percent":null}'::jsonb) THEN
    RAISE EXCEPTION 'BR003_HISTORICAL_RULE_INVALID';
  END IF;
  SELECT jsonb_agg(to_jsonb(p) ORDER BY phase_number) INTO previous_phases
    FROM challenge_model_phase_rules p WHERE p.rule_version_id=previous.id;

  -- Exact identities, prices and links are checked before any writes, including on replay.
  IF (SELECT count(*) FROM challenge_products WHERE status='ACTIVE')<>5
    OR EXISTS(SELECT 1 FROM challenge_products p
      LEFT JOIN (VALUES (10000::numeric,9::numeric),(25000,19),(50000,29),(100000,49),(200000,99)) price(size,fee)
        ON p.account_size=price.size
      WHERE p.status='ACTIVE' AND (price.size IS NULL
        OR p.id IS DISTINCT FROM md5('P0-BIZ-001-WEEKLY-' || price.size::text)::uuid
        OR p.base_price IS DISTINCT FROM price.fee OR p.model_id IS DISTINCT FROM canonical_id
        OR p.model_rule_version_id IS DISTINCT FROM current_rule.id OR p.product_version<>3
        OR p.billing_kind<>'WEEKLY' OR p.currency<>'USD' OR p.challenge_type<>'ONE_STEP')) THEN
    RAISE EXCEPTION 'BR003_WEEKLY_PRODUCTS_INVALID';
  END IF;

  IF current_rule.rule_version=2 THEN
    IF EXISTS(SELECT 1 FROM challenge_model_rule_versions WHERE model_id=canonical_id AND rule_version=3) THEN
      RAISE EXCEPTION 'BR003_UNEXPECTED_VERSION_3';
    END IF;
    UPDATE challenge_model_rule_versions SET status='SUPERSEDED' WHERE id=previous.id;
    INSERT INTO challenge_model_rule_versions
    SELECT (jsonb_populate_record(NULL::challenge_model_rule_versions,
      to_jsonb(previous) || jsonb_build_object('id',next_id,'rule_version',3,
        'status','ACTIVE','duration_days',NULL,'effective_at',CURRENT_TIMESTAMP,
        'created_at',CURRENT_TIMESTAMP))).*;
    INSERT INTO challenge_model_phase_rules
    SELECT (jsonb_populate_record(NULL::challenge_model_phase_rules,
      to_jsonb(p) || jsonb_build_object('id',gen_random_uuid(),'rule_version_id',next_id))).*
    FROM challenge_model_phase_rules p WHERE p.rule_version_id=previous.id;
    UPDATE challenge_products SET model_rule_version_id=next_id,product_version=3,
      updated_at=CURRENT_TIMESTAMP
    WHERE model_id=canonical_id AND billing_kind='WEEKLY' AND status='ACTIVE';
  ELSE
    next_id := current_rule.id;
  END IF;

  -- Both a real upgrade and direct replay must prove the complete final state.
  SELECT * INTO STRICT current_rule FROM challenge_model_rule_versions WHERE id=next_id;
  SELECT * INTO STRICT historical_after FROM challenge_model_rule_versions WHERE id=previous.id;
  IF to_jsonb(historical_after) IS DISTINCT FROM (to_jsonb(previous)||'{"status":"SUPERSEDED"}'::jsonb)
    OR current_rule.rule_version<>3 OR current_rule.status<>'ACTIVE' OR current_rule.duration_days IS NOT NULL
    OR (to_jsonb(current_rule)-authorized_fields) IS DISTINCT FROM (to_jsonb(previous)-authorized_fields)
    OR current_rule.created_at IS DISTINCT FROM current_rule.effective_at
    OR current_rule.effective_at<previous.effective_at
    OR current_rule.effective_at>CURRENT_TIMESTAMP
    OR (SELECT count(*) FROM challenge_model_rule_versions WHERE model_id=canonical_id AND status='ACTIVE')<>1
    OR (SELECT jsonb_agg(to_jsonb(p) ORDER BY phase_number)
      FROM challenge_model_phase_rules p WHERE p.rule_version_id=previous.id) IS DISTINCT FROM previous_phases
    OR (SELECT jsonb_agg(to_jsonb(p)-ARRAY['id','rule_version_id'] ORDER BY phase_number)
      FROM challenge_model_phase_rules p WHERE p.rule_version_id=next_id) IS DISTINCT FROM
      (SELECT jsonb_agg(to_jsonb(p)-ARRAY['id','rule_version_id'] ORDER BY phase_number)
      FROM challenge_model_phase_rules p WHERE p.rule_version_id=previous.id)
    OR (SELECT count(*) FROM challenge_products WHERE status='ACTIVE')<>5
    OR EXISTS(SELECT 1 FROM challenge_products p
      LEFT JOIN (VALUES (10000::numeric,9::numeric),(25000,19),(50000,29),(100000,49),(200000,99)) price(size,fee)
        ON p.account_size=price.size
      WHERE p.status='ACTIVE' AND (price.size IS NULL
        OR p.id IS DISTINCT FROM md5('P0-BIZ-001-WEEKLY-' || price.size::text)::uuid
        OR p.base_price IS DISTINCT FROM price.fee OR p.model_id IS DISTINCT FROM canonical_id
        OR p.model_rule_version_id IS DISTINCT FROM next_id OR p.product_version<>3
        OR p.billing_kind<>'WEEKLY' OR p.currency<>'USD' OR p.challenge_type<>'ONE_STEP')) THEN
    RAISE EXCEPTION 'BR003_FINAL_CATALOG_INVALID';
  END IF;
END $$;
