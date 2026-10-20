-- LOCAL-CATALOG-COMPATIBILITY-001 / historical-retention-v1.
-- This is an explicit, separately checksummed precondition operation, not migration 0045.
-- Execute only in the runner's serialized, all-or-nothing transaction.
LOCK TABLE public.challenge_models, public.challenge_model_rule_versions,
  public.challenge_model_phase_rules, public.challenge_products IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.trading_accounts IN SHARE MODE;

-- 0040 performs funded policy adoption and may rewrite current funded risk/day state.
-- This deliberately narrow retention profile accepts the observed CHALLENGE-only
-- population. Funded populations require separately reviewed preservation semantics.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.trading_accounts WHERE purpose='FUNDED') THEN
    RAISE EXCEPTION 'COMPAT_FUNDED_PRESERVATION_REQUIRES_REVIEW' USING ERRCODE='23514';
  END IF;
END $$;

-- Reconstruct only the reviewed catalog seed manifest in TEMP tables. The copied
-- definitions below derive from 0020/0031/0032/0034/0037; no historical file is edited
-- or represented as executed. Full row comparisons reject identity/parameter drift.
CREATE TEMP TABLE compat_expected_challenge_models (LIKE public.challenge_models INCLUDING DEFAULTS) ON COMMIT DROP;
CREATE TEMP TABLE compat_expected_challenge_model_rule_versions (LIKE public.challenge_model_rule_versions INCLUDING DEFAULTS) ON COMMIT DROP;
CREATE TEMP TABLE compat_expected_challenge_model_phase_rules (LIKE public.challenge_model_phase_rules INCLUDING DEFAULTS) ON COMMIT DROP;
CREATE TEMP TABLE compat_expected_challenge_products (LIKE public.challenge_products INCLUDING DEFAULTS) ON COMMIT DROP;
-- Reviewed seed definition from 0020.
INSERT INTO pg_temp.compat_expected_challenge_models
  (id, model_code, model_number, model_name, challenge_type, status, created_at, updated_at)
VALUES
  (md5('pipzora:model:PIPZORA_PULSE')::uuid, 'PIPZORA_PULSE', 1, 'Pipzora Pulse', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_STRIKE')::uuid, 'PIPZORA_STRIKE', 2, 'Pipzora Strike', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_VECTOR')::uuid, 'PIPZORA_VECTOR', 3, 'Pipzora Vector', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_APEX')::uuid, 'PIPZORA_APEX', 4, 'Pipzora Apex', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_FLUX')::uuid, 'PIPZORA_FLUX', 5, 'Pipzora Flux', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_SURGE')::uuid, 'PIPZORA_SURGE', 6, 'Pipzora Surge', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_IGNITE')::uuid, 'PIPZORA_IGNITE', 7, 'Pipzora Ignite', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_PRECISION')::uuid, 'PIPZORA_PRECISION', 8, 'Pipzora Precision', 'ONE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_DELTA')::uuid, 'PIPZORA_DELTA', 9, 'Pipzora Delta', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_NEXUS')::uuid, 'PIPZORA_NEXUS', 10, 'Pipzora Nexus', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_PIVOT')::uuid, 'PIPZORA_PIVOT', 11, 'Pipzora Pivot', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_VERTEX')::uuid, 'PIPZORA_VERTEX', 12, 'Pipzora Vertex', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_PRIME')::uuid, 'PIPZORA_PRIME', 13, 'Pipzora Prime', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_MATRIX')::uuid, 'PIPZORA_MATRIX', 14, 'Pipzora Matrix', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_AXIS')::uuid, 'PIPZORA_AXIS', 15, 'Pipzora Axis', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_MOMENTUM')::uuid, 'PIPZORA_MOMENTUM', 16, 'Pipzora Momentum', 'TWO_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_ASCEND')::uuid, 'PIPZORA_ASCEND', 17, 'Pipzora Ascend', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_CASCADE')::uuid, 'PIPZORA_CASCADE', 18, 'Pipzora Cascade', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_HORIZON')::uuid, 'PIPZORA_HORIZON', 19, 'Pipzora Horizon', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_ODYSSEY')::uuid, 'PIPZORA_ODYSSEY', 20, 'Pipzora Odyssey', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_TRIAD')::uuid, 'PIPZORA_TRIAD', 21, 'Pipzora Triad', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_SUMMIT')::uuid, 'PIPZORA_SUMMIT', 22, 'Pipzora Summit', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_CONTINUUM')::uuid, 'PIPZORA_CONTINUUM', 23, 'Pipzora Continuum', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z'),
  (md5('pipzora:model:PIPZORA_LADDER')::uuid, 'PIPZORA_LADDER', 24, 'Pipzora Ladder', 'THREE_STEP', 'ACTIVE', '2026-09-20T00:00:00Z', '2026-09-20T00:00:00Z');

-- Reviewed seed definition from 0020.
WITH rules(model_code, daily_loss, overall_loss, consistency, duration_days, journey_days, special_rule) AS (VALUES
  ('PIPZORA_PULSE',2.0,4.0,20.0,30,0,'NONE'), ('PIPZORA_STRIKE',2.0,4.0,20.0,30,0,'NONE'),
  ('PIPZORA_VECTOR',2.5,5.0,25.0,45,0,'NONE'), ('PIPZORA_APEX',2.5,5.0,25.0,30,0,'NONE'),
  ('PIPZORA_FLUX',3.0,6.0,30.0,45,0,'NONE'), ('PIPZORA_SURGE',3.0,6.0,15.0,30,0,'NONE'),
  ('PIPZORA_IGNITE',2.5,5.0,25.0,35,0,'NONE'), ('PIPZORA_PRECISION',2.0,5.0,NULL,NULL,0,'PRECISION_SCORE'),
  ('PIPZORA_DELTA',2.0,4.0,20.0,30,0,'NONE'), ('PIPZORA_NEXUS',3.0,6.0,35.0,30,0,'NONE'),
  ('PIPZORA_PIVOT',2.5,5.0,30.0,30,0,'NONE'), ('PIPZORA_VERTEX',2.0,5.0,20.0,45,0,'NONE'),
  ('PIPZORA_PRIME',2.5,5.0,25.0,30,0,'NONE'), ('PIPZORA_MATRIX',2.0,4.0,25.0,30,0,'NONE'),
  ('PIPZORA_AXIS',3.0,6.0,30.0,30,0,'AXIS_IDEA_RISK'), ('PIPZORA_MOMENTUM',2.0,5.0,20.0,30,0,'NONE'),
  ('PIPZORA_ASCEND',2.0,4.0,20.0,30,0,'NONE'), ('PIPZORA_CASCADE',3.0,6.0,30.0,30,0,'NONE'),
  ('PIPZORA_HORIZON',2.5,5.0,25.0,30,15,'NONE'), ('PIPZORA_ODYSSEY',2.0,4.0,20.0,45,21,'NONE'),
  ('PIPZORA_TRIAD',3.0,6.0,30.0,30,0,'NONE'), ('PIPZORA_SUMMIT',2.5,5.0,25.0,30,0,'NONE'),
  ('PIPZORA_CONTINUUM',2.5,5.0,25.0,30,0,'NONE'), ('PIPZORA_LADDER',2.5,5.0,25.0,30,0,'NONE')
)
INSERT INTO pg_temp.compat_expected_challenge_model_rule_versions
  (id, model_id, rule_version, status, effective_at, daily_loss_percent, overall_loss_percent,
   consistency_percent, duration_days, journey_minimum_trading_days, special_rule_type,
   precision_required_score, precision_average_planned_risk_percent, precision_max_best_day_percent,
   precision_max_single_day_loss_percent, axis_max_combined_planned_risk_percent,
   ea_bots_allowed, scalping_allowed, swing_allowed, overnight_allowed, weekend_allowed,
   copy_trading_allowed, maximum_open_positions, news_provider, news_impact, news_window_minutes,
   news_strike_limit, created_at)
SELECT md5('pipzora:rule:' || rules.model_code || ':1')::uuid, models.id, 1, 'ACTIVE',
       '2026-09-20T00:00:00Z', rules.daily_loss, rules.overall_loss, rules.consistency,
       rules.duration_days, rules.journey_days, rules.special_rule,
       CASE WHEN rules.special_rule='PRECISION_SCORE' THEN 100 END,
       CASE WHEN rules.special_rule='PRECISION_SCORE' THEN 0.75 END,
       CASE WHEN rules.special_rule='PRECISION_SCORE' THEN 20 END,
       CASE WHEN rules.special_rule='PRECISION_SCORE' THEN 1.5 END,
       CASE WHEN rules.special_rule='AXIS_IDEA_RISK' THEN 1 END,
       true,true,true,true,true,true,NULL,'FOREX_FACTORY','HIGH',3,2,'2026-09-20T00:00:00Z'
  FROM rules JOIN pg_temp.compat_expected_challenge_models models ON models.model_code=rules.model_code;

-- Reviewed seed definition from 0020.
WITH phases(model_code, phase_number, target, min_days, profitable_days, green_days, day_pct, profitable_weeks, week_pct) AS (VALUES
  ('PIPZORA_PULSE',1,15.0,0,0,0,NULL,0,NULL), ('PIPZORA_STRIKE',1,8.0,7,4,0,NULL,0,NULL),
  ('PIPZORA_VECTOR',1,8.0,20,0,12,0.30,0,NULL), ('PIPZORA_APEX',1,12.0,7,4,0,NULL,0,NULL),
  ('PIPZORA_FLUX',1,8.0,0,0,10,0.30,0,NULL), ('PIPZORA_SURGE',1,10.0,8,5,0,NULL,0,NULL),
  ('PIPZORA_IGNITE',1,8.0,0,0,0,NULL,3,0.75), ('PIPZORA_PRECISION',1,7.0,8,5,0,NULL,0,NULL),
  ('PIPZORA_DELTA',1,7.5,0,0,0,NULL,0,NULL), ('PIPZORA_DELTA',2,7.5,0,0,0,NULL,0,NULL),
  ('PIPZORA_NEXUS',1,10.0,5,3,0,NULL,0,NULL), ('PIPZORA_NEXUS',2,6.0,5,3,0,NULL,0,NULL),
  ('PIPZORA_PIVOT',1,8.0,5,0,0,NULL,0,NULL), ('PIPZORA_PIVOT',2,6.0,5,0,0,NULL,0,NULL),
  ('PIPZORA_VERTEX',1,12.0,8,5,0,NULL,0,NULL), ('PIPZORA_VERTEX',2,8.0,8,5,0,NULL,0,NULL),
  ('PIPZORA_PRIME',1,12.0,5,0,0,NULL,0,NULL), ('PIPZORA_PRIME',2,4.0,5,0,0,NULL,0,NULL),
  ('PIPZORA_MATRIX',1,7.0,0,5,0,0.25,0,NULL), ('PIPZORA_MATRIX',2,5.0,0,5,0,0.25,0,NULL),
  ('PIPZORA_AXIS',1,9.0,5,0,0,NULL,0,NULL), ('PIPZORA_AXIS',2,5.0,5,0,0,NULL,0,NULL),
  ('PIPZORA_MOMENTUM',1,6.0,7,4,0,NULL,0,NULL), ('PIPZORA_MOMENTUM',2,6.0,7,4,0,NULL,0,NULL),
  ('PIPZORA_ASCEND',1,6.0,0,0,0,NULL,0,NULL), ('PIPZORA_ASCEND',2,6.0,0,0,0,NULL,0,NULL), ('PIPZORA_ASCEND',3,6.0,0,0,0,NULL,0,NULL),
  ('PIPZORA_CASCADE',1,7.0,4,3,0,NULL,0,NULL), ('PIPZORA_CASCADE',2,5.0,4,3,0,NULL,0,NULL), ('PIPZORA_CASCADE',3,4.0,4,3,0,NULL,0,NULL),
  ('PIPZORA_HORIZON',1,6.0,5,0,0,NULL,0,NULL), ('PIPZORA_HORIZON',2,5.0,5,0,0,NULL,0,NULL), ('PIPZORA_HORIZON',3,4.0,5,0,0,NULL,0,NULL),
  ('PIPZORA_ODYSSEY',1,8.0,7,5,0,NULL,0,NULL), ('PIPZORA_ODYSSEY',2,6.0,7,5,0,NULL,0,NULL), ('PIPZORA_ODYSSEY',3,5.0,7,5,0,NULL,0,NULL),
  ('PIPZORA_TRIAD',1,5.0,4,0,0,NULL,0,NULL), ('PIPZORA_TRIAD',2,5.0,4,0,0,NULL,0,NULL), ('PIPZORA_TRIAD',3,5.0,4,0,0,NULL,0,NULL),
  ('PIPZORA_SUMMIT',1,8.0,5,0,0,NULL,0,NULL), ('PIPZORA_SUMMIT',2,5.0,5,0,0,NULL,0,NULL), ('PIPZORA_SUMMIT',3,3.0,5,0,0,NULL,0,NULL),
  ('PIPZORA_CONTINUUM',1,9.0,5,0,0,NULL,0,NULL), ('PIPZORA_CONTINUUM',2,6.0,5,0,0,NULL,0,NULL), ('PIPZORA_CONTINUUM',3,3.0,5,0,0,NULL,0,NULL),
  ('PIPZORA_LADDER',1,7.0,5,3,0,NULL,0,NULL), ('PIPZORA_LADDER',2,7.0,5,3,0,NULL,0,NULL), ('PIPZORA_LADDER',3,7.0,5,3,0,NULL,0,NULL)
)
INSERT INTO pg_temp.compat_expected_challenge_model_phase_rules
  (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,
   required_profitable_days,required_green_days,qualifying_day_percent,
   required_profitable_weeks,qualifying_week_percent)
SELECT md5('pipzora:phase:' || phases.model_code || ':' || phases.phase_number)::uuid,
       versions.id, phases.phase_number, phases.target, phases.min_days, phases.profitable_days,
       phases.green_days, phases.day_pct, phases.profitable_weeks, phases.week_pct
  FROM phases
  JOIN pg_temp.compat_expected_challenge_models models ON models.model_code=phases.model_code
  JOIN pg_temp.compat_expected_challenge_model_rule_versions versions ON versions.model_id=models.id AND versions.rule_version=1;

-- Reviewed seed definition from 0020.
INSERT INTO pg_temp.compat_expected_challenge_products
  (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,
   currency,status,created_at,updated_at)
SELECT md5('pipzora:sku:' || models.model_code || ':' || sizes.account_size)::uuid,
       models.id, versions.id, 1, models.challenge_type, sizes.account_size, sizes.base_price,
       'USD','ACTIVE','2026-09-20T00:00:00Z','2026-09-20T00:00:00Z'
  FROM pg_temp.compat_expected_challenge_models models
 JOIN pg_temp.compat_expected_challenge_model_rule_versions versions ON versions.model_id=models.id AND versions.status='ACTIVE'
 CROSS JOIN (VALUES (5000.00000000,10.00000000),(10000.00000000,15.00000000)) sizes(account_size,base_price);

-- Reviewed seed definition from 0031.
UPDATE pg_temp.compat_expected_challenge_products SET status='RETIRED',updated_at='2026-10-06T00:00:00Z' WHERE status='ACTIVE';

-- Reviewed seed definition from 0031.
UPDATE pg_temp.compat_expected_challenge_models SET status='RETIRED',updated_at='2026-10-06T00:00:00Z' WHERE status='ACTIVE';

-- Reviewed seed definition from 0031.
INSERT INTO pg_temp.compat_expected_challenge_models (id,model_code,model_number,model_name,challenge_type,status,created_at,updated_at)
VALUES (md5('pipzora:model:PIPZORA_ONE_STEP')::uuid,'PIPZORA_ONE_STEP',25,'Pipzora One-Step','ONE_STEP','ACTIVE','2026-10-06T00:00:00Z','2026-10-06T00:00:00Z');

-- Reviewed seed definition from 0031.
INSERT INTO pg_temp.compat_expected_challenge_model_rule_versions
  (id,model_id,rule_version,status,effective_at,daily_loss_percent,overall_loss_percent,consistency_percent,
   duration_days,journey_minimum_trading_days,special_rule_type,ea_bots_allowed,scalping_allowed,swing_allowed,
   overnight_allowed,weekend_allowed,copy_trading_allowed,maximum_open_positions,news_provider,news_impact,
   news_window_minutes,news_strike_limit,created_at)
SELECT md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid,id,1,'ACTIVE','2026-10-06T00:00:00Z',2,4,50,
       30,0,'NONE',true,true,true,true,true,true,NULL,'FOREX_FACTORY','HIGH',3,2,'2026-10-06T00:00:00Z'
FROM pg_temp.compat_expected_challenge_models WHERE model_code='PIPZORA_ONE_STEP';

-- Reviewed seed definition from 0031.
INSERT INTO pg_temp.compat_expected_challenge_model_phase_rules
  (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,required_profitable_days,
   required_green_days,required_profitable_weeks)
VALUES (md5('pipzora:phase:PIPZORA_ONE_STEP:1')::uuid,md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid,1,12,0,0,0,0);

-- Reviewed seed definition from 0031.
INSERT INTO pg_temp.compat_expected_challenge_products
  (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
SELECT md5('pipzora:sku:PIPZORA_ONE_STEP:' || sizes.account_size)::uuid,
       md5('pipzora:model:PIPZORA_ONE_STEP')::uuid,md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid,
       1,'ONE_STEP',sizes.account_size,sizes.base_price,'USD','ACTIVE','2026-10-06T00:00:00Z','2026-10-06T00:00:00Z'
FROM (VALUES (5000.00000000,10.00000000),(10000.00000000,20.00000000),
             (25000.00000000,50.00000000),(50000.00000000,100.00000000),
             (100000.00000000,200.00000000),(200000.00000000,400.00000000)) sizes(account_size,base_price);

-- Reviewed seed definition from 0032.
UPDATE pg_temp.compat_expected_challenge_model_rule_versions
SET status='SUPERSEDED'
WHERE id=md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid AND status='ACTIVE';

-- Reviewed seed definition from 0032.
INSERT INTO pg_temp.compat_expected_challenge_model_rule_versions
  (id,model_id,rule_version,status,effective_at,daily_loss_percent,overall_loss_percent,
   consistency_percent,duration_days,journey_minimum_trading_days,special_rule_type,
   precision_required_score,precision_average_planned_risk_percent,
   precision_max_best_day_percent,precision_max_single_day_loss_percent,
   axis_max_combined_planned_risk_percent,ea_bots_allowed,scalping_allowed,swing_allowed,
   overnight_allowed,weekend_allowed,copy_trading_allowed,maximum_open_positions,
   news_provider,news_impact,news_window_minutes,news_strike_limit,created_at)
SELECT md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid,model_id,2,'ACTIVE',
       '2026-10-06T00:00:00Z',daily_loss_percent,overall_loss_percent,40.00000000,
       duration_days,journey_minimum_trading_days,special_rule_type,
       precision_required_score,precision_average_planned_risk_percent,
       precision_max_best_day_percent,precision_max_single_day_loss_percent,
       axis_max_combined_planned_risk_percent,ea_bots_allowed,scalping_allowed,swing_allowed,
       overnight_allowed,weekend_allowed,copy_trading_allowed,maximum_open_positions,
       news_provider,news_impact,news_window_minutes,news_strike_limit,'2026-10-06T00:00:00Z'
FROM pg_temp.compat_expected_challenge_model_rule_versions WHERE id=md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid;

-- Reviewed seed definition from 0032.
INSERT INTO pg_temp.compat_expected_challenge_model_phase_rules
  (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,
   required_profitable_days,required_green_days,qualifying_day_percent,
   required_profitable_weeks,qualifying_week_percent)
SELECT md5('pipzora:phase:PIPZORA_ONE_STEP:2:' || phase_number)::uuid,
       md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid,phase_number,profit_target_percent,
       minimum_trading_days,required_profitable_days,required_green_days,
       qualifying_day_percent,required_profitable_weeks,qualifying_week_percent
FROM pg_temp.compat_expected_challenge_model_phase_rules WHERE rule_version_id=md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid;

-- Reviewed seed definition from 0032.
UPDATE pg_temp.compat_expected_challenge_products
SET model_rule_version_id=md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid,
    product_version=product_version+1,updated_at='2026-10-06T00:00:00Z'
WHERE model_id=md5('pipzora:model:PIPZORA_ONE_STEP')::uuid AND status='ACTIVE';

-- Reviewed seed definition from 0034.
UPDATE pg_temp.compat_expected_challenge_model_rule_versions v
SET consistency_percent=35.00000000
FROM pg_temp.compat_expected_challenge_models m
WHERE v.model_id=m.id AND m.model_code='PIPZORA_ONE_STEP';

-- Reviewed seed definition from 0037.
UPDATE pg_temp.compat_expected_challenge_products SET status='RETIRED',updated_at=clock_timestamp() WHERE billing_kind='ONE_TIME';

-- Reviewed seed definition from 0037.
INSERT INTO pg_temp.compat_expected_challenge_products(id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,billing_kind,currency,status,created_at,updated_at)
SELECT md5('P0-BIZ-001-WEEKLY-' || size::text)::uuid,m.id,v.id,
       COALESCE((SELECT max(p.product_version) FROM pg_temp.compat_expected_challenge_products p WHERE p.model_id=m.id AND p.account_size=price.size),0)+1,
       'ONE_STEP',size,fee,'WEEKLY','USD','ACTIVE',clock_timestamp(),clock_timestamp()
FROM pg_temp.compat_expected_challenge_models m JOIN pg_temp.compat_expected_challenge_model_rule_versions v ON v.model_id=m.id AND v.status='ACTIVE'
CROSS JOIN (VALUES (10000::numeric,9::numeric),(25000,19),(50000,29),(100000,49),(200000,99)) price(size,fee)
WHERE m.model_code='PIPZORA_ONE_STEP' AND m.status='ACTIVE';

DO $$
DECLARE item record; mismatch boolean; ignored text[];
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('challenge_models',25),('challenge_model_rule_versions',26),
    ('challenge_model_phase_rules',50),('challenge_products',59)) manifest(name,total)
  LOOP
    -- Retirement timestamps were intentionally generated at 0037 execution time.
    -- They are protected by the actual-row snapshot below rather than guessed.
    ignored := CASE WHEN item.name='challenge_products'
      THEN ARRAY['updated_at','created_at']::text[] ELSE ARRAY[]::text[] END;
    EXECUTE format('SELECT (SELECT count(*) FROM public.%1$I)<>$1 OR EXISTS (
      SELECT 1 FROM public.%1$I actual FULL JOIN pg_temp.compat_expected_%1$I expected USING (id)
      WHERE (to_jsonb(actual)-$2) IS DISTINCT FROM (to_jsonb(expected)-$2))',item.name)
      INTO mismatch USING item.total,ignored;
    IF mismatch THEN
      RAISE EXCEPTION 'COMPAT_UNREVIEWED_CATALOG_STATE: %',item.name USING ERRCODE='23514';
    END IF;
  END LOOP;
END $$;

-- Hold every pre-existing public base table against concurrent writers. Snapshot
-- original columns so later schema additions cannot hide changes or manufacture drift.
-- Business JSON remains private inside this transaction; nothing is emitted or persisted.
CREATE TEMP TABLE compat_preserved_rows (
  table_name text PRIMARY KEY, original_columns text[] NOT NULL, rows jsonb NOT NULL
) ON COMMIT DROP;
DO $$
DECLARE item record; columns text[]; original_rows jsonb;
BEGIN
  FOR item IN SELECT c.relname,c.oid FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') ORDER BY c.relname
  LOOP
    EXECUTE format('LOCK TABLE public.%I IN SHARE MODE',item.relname);
    SELECT array_agg(a.attname::text ORDER BY a.attnum) INTO columns
      FROM pg_catalog.pg_attribute a WHERE a.attrelid=item.oid AND a.attnum>0 AND NOT a.attisdropped;
    EXECUTE format('SELECT COALESCE(jsonb_agg(to_jsonb(row) ORDER BY to_jsonb(row)::text),''[]''::jsonb)
      FROM public.%I row',item.relname) INTO original_rows;
    INSERT INTO pg_temp.compat_preserved_rows VALUES(item.relname,columns,original_rows);
  END LOOP;
END $$;
