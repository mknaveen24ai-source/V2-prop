-- P0-004B: purchased v1 rules and snapshots remain immutable; only new sales use v2.
UPDATE challenge_model_rule_versions
SET status='SUPERSEDED'
WHERE id=md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid AND status='ACTIVE';
--> statement-breakpoint
INSERT INTO challenge_model_rule_versions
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
FROM challenge_model_rule_versions WHERE id=md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid;
--> statement-breakpoint
INSERT INTO challenge_model_phase_rules
  (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,
   required_profitable_days,required_green_days,qualifying_day_percent,
   required_profitable_weeks,qualifying_week_percent)
SELECT md5('pipzora:phase:PIPZORA_ONE_STEP:2:' || phase_number)::uuid,
       md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid,phase_number,profit_target_percent,
       minimum_trading_days,required_profitable_days,required_green_days,
       qualifying_day_percent,required_profitable_weeks,qualifying_week_percent
FROM challenge_model_phase_rules WHERE rule_version_id=md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid;
--> statement-breakpoint
UPDATE challenge_products
SET model_rule_version_id=md5('pipzora:rule:PIPZORA_ONE_STEP:2')::uuid,
    product_version=product_version+1,updated_at='2026-10-06T00:00:00Z'
WHERE model_id=md5('pipzora:model:PIPZORA_ONE_STEP')::uuid AND status='ACTIVE';
