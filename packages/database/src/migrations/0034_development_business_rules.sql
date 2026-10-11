-- P0-BR-002: one current policy for the unlaunched development platform.
-- Applied migrations remain unchanged. No balances, executions or ledger entries are rewritten.
UPDATE challenge_model_rule_versions v
SET consistency_percent=35.00000000
FROM challenge_models m
WHERE v.model_id=m.id AND m.model_code='PIPZORA_ONE_STEP';
--> statement-breakpoint
CREATE TEMP TABLE p0_br002_policy ON COMMIT DROP AS
SELECT m.id AS model_id,v.id AS rule_id,v.rule_version,
       jsonb_build_object(
         'schemaVersion',2,'businessModel','ONE_STEP_2026_10',
         'challengeModelId',m.id,'modelRuleVersionId',v.id,
         'modelId',m.model_code,'modelNumber',m.model_number,'modelName',m.model_name,
         'challengeType','ONE_STEP','stepCount',1,'ruleVersion',v.rule_version,
         'dailyReferenceMode','EOD_CLOSED_BALANCE','brokerTimeZone','UTC',
         'maxDrawdownType','TRAILING_BALANCE_REFERENCE','maxDrawdownLock',false,
         'dailyLossPercent',v.daily_loss_percent::text,
         'overallLossPercent',v.overall_loss_percent::text,
         'consistencyPercent',v.consistency_percent::text,
         'durationDays',v.duration_days,'journeyMinimumTradingDays',v.journey_minimum_trading_days,
         'qualification',jsonb_build_object('specialRuleType',v.special_rule_type,
           'precisionRequiredScore',v.precision_required_score,
           'precisionAveragePlannedRiskPercent',v.precision_average_planned_risk_percent,
           'precisionMaxBestDayPercent',v.precision_max_best_day_percent,
           'precisionMaxSingleDayLossPercent',v.precision_max_single_day_loss_percent,
           'axisMaxCombinedPlannedRiskPercent',v.axis_max_combined_planned_risk_percent),
         'permissions',jsonb_build_object('eaBotsAllowed',v.ea_bots_allowed,
           'scalpingAllowed',v.scalping_allowed,'swingAllowed',v.swing_allowed,
           'overnightAllowed',v.overnight_allowed,'weekendAllowed',v.weekend_allowed,
           'copyTradingAllowed',v.copy_trading_allowed,'maximumOpenPositions',v.maximum_open_positions),
         'news',jsonb_build_object('provider',v.news_provider,'impact',v.news_impact,
           'windowMinutes',v.news_window_minutes,'strikeLimit',v.news_strike_limit),
         'phases',(SELECT jsonb_agg(jsonb_build_object(
           'phaseNumber',p.phase_number,'profitTargetPercent',p.profit_target_percent::text,
           'minimumTradingDays',p.minimum_trading_days,'requiredProfitableDays',p.required_profitable_days,
           'requiredGreenDays',p.required_green_days,'qualifyingDayPercent',p.qualifying_day_percent::text,
           'requiredProfitableWeeks',p.required_profitable_weeks,'qualifyingWeekPercent',p.qualifying_week_percent::text)
           ORDER BY p.phase_number) FROM challenge_model_phase_rules p WHERE p.rule_version_id=v.id)
       ) AS snapshot
FROM challenge_models m JOIN challenge_model_rule_versions v ON v.model_id=m.id
WHERE m.model_code='PIPZORA_ONE_STEP' AND v.status='ACTIVE';
--> statement-breakpoint
-- Includes retired One-Step development accounts, as explicitly approved by the founder.
UPDATE challenges c SET challenge_model_id=p.model_id,model_rule_version_id=p.rule_id,
                        product_version=p.rule_version,version=c.version+1
FROM p0_br002_policy p WHERE c.challenge_type='ONE_STEP';
--> statement-breakpoint
UPDATE challenge_phases phase
SET rule_snapshot=phase.rule_snapshot || p.snapshot,profit_target_pct=12.00000000
FROM challenges c,p0_br002_policy p
WHERE phase.challenge_id=c.id AND c.challenge_type='ONE_STEP';
--> statement-breakpoint
UPDATE trading_accounts t
SET rule_snapshot=t.rule_snapshot || p.snapshot,rule_snapshot_version=p.rule_version,
    updated_at=CURRENT_TIMESTAMP,version=t.version+1
FROM challenge_phase_attempts a,challenge_phases phase,challenges c,p0_br002_policy p
WHERE a.trading_account_id=t.id AND a.challenge_phase_id=phase.id
  AND phase.challenge_id=c.id AND c.challenge_type='ONE_STEP' AND t.purpose='CHALLENGE';
--> statement-breakpoint
UPDATE drawdown_states d
SET drawdown_type='TRAILING_BALANCE',
    highest_balance=COALESCE(d.highest_balance,d.reference_balance,t.starting_balance),
    reference_balance=NULL,
    current_floor=COALESCE(d.highest_balance,d.reference_balance,t.starting_balance)*0.96,
    rule_percent=4.00000000,updated_at=CURRENT_TIMESTAMP,version=d.version+1
FROM trading_accounts t
WHERE d.trading_account_id=t.id AND t.purpose='CHALLENGE'
  AND t.rule_snapshot->>'modelId'='PIPZORA_ONE_STEP';
--> statement-breakpoint
UPDATE daily_risk_states d
SET daily_reference=d.reference_balance,daily_floor=d.reference_balance*0.98,
    rule_snapshot_version=t.rule_snapshot_version
FROM trading_accounts t
WHERE d.trading_account_id=t.id AND t.purpose='CHALLENGE'
  AND t.rule_snapshot->>'modelId'='PIPZORA_ONE_STEP';
--> statement-breakpoint
-- Keep pending development fulfillment snapshots aligned without changing purchase prices.
UPDATE challenge_checkouts o
SET product_snapshot=o.product_snapshot || jsonb_build_object(
      'ruleSnapshot',p.snapshot,'ruleSnapshotVersion',p.rule_version,
      'challengeModelId',p.model_id,'modelRuleVersionId',p.rule_id,'modelId','PIPZORA_ONE_STEP')
FROM challenge_products product,p0_br002_policy p
WHERE o.challenge_product_id=product.id AND product.challenge_type='ONE_STEP';
--> statement-breakpoint
UPDATE challenge_orders o
SET product_snapshot=o.product_snapshot || jsonb_build_object(
      'ruleSnapshot',p.snapshot,'ruleSnapshotVersion',p.rule_version,
      'challengeModelId',p.model_id,'modelRuleVersionId',p.rule_id,'modelId','PIPZORA_ONE_STEP')
FROM challenge_products product,p0_br002_policy p
WHERE o.challenge_product_id=product.id AND product.challenge_type='ONE_STEP';
--> statement-breakpoint
UPDATE challenge_checkout_items o
SET product_snapshot=o.product_snapshot || jsonb_build_object(
      'ruleSnapshot',p.snapshot,'ruleSnapshotVersion',p.rule_version,
      'challengeModelId',p.model_id,'modelRuleVersionId',p.rule_id,'modelId','PIPZORA_ONE_STEP')
FROM challenge_products product,p0_br002_policy p
WHERE o.challenge_product_id=product.id AND product.challenge_type='ONE_STEP';
--> statement-breakpoint
UPDATE challenge_order_items o
SET product_snapshot=o.product_snapshot || jsonb_build_object(
      'ruleSnapshot',p.snapshot,'ruleSnapshotVersion',p.rule_version,
      'challengeModelId',p.model_id,'modelRuleVersionId',p.rule_id,'modelId','PIPZORA_ONE_STEP')
FROM challenge_products product,p0_br002_policy p
WHERE o.challenge_product_id=product.id AND product.challenge_type='ONE_STEP';
--> statement-breakpoint
UPDATE trading_accounts t
SET rule_snapshot=t.rule_snapshot || jsonb_build_object(
      'payoutSplitSequence',jsonb_build_array('50.00000000','60.00000000','70.00000000',
        '80.00000000','90.00000000','100.00000000'),
      'minimumPayoutPercent','2.00000000',
      'minimumPayout',(f.original_funded_size*0.02)::numeric(24,8)::text),
    updated_at=CURRENT_TIMESTAMP,version=t.version+1
FROM funded_account_instances i,funded_accounts f
WHERE i.trading_account_id=t.id AND i.funded_account_id=f.id AND f.mode='UNIVERSAL';
