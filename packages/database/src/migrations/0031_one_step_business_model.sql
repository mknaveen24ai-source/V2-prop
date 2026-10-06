-- P0-002A: a separate model protects accounts that dynamically read their original model rules.
-- Retire sale eligibility only; retain rules, phase definitions, orders, trades, and risk evidence.
ALTER TABLE challenge_models DROP CONSTRAINT challenge_models_model_number_check;
--> statement-breakpoint
ALTER TABLE challenge_models ADD CONSTRAINT challenge_models_model_number_check CHECK (model_number BETWEEN 1 AND 25);
--> statement-breakpoint
ALTER TABLE challenge_inventory_windows DROP CONSTRAINT challenge_inventory_windows_size_check;
--> statement-breakpoint
ALTER TABLE challenge_inventory_windows ADD CONSTRAINT challenge_inventory_windows_size_check CHECK (account_size IN (5000,10000,25000,50000,100000,200000));
--> statement-breakpoint
ALTER TABLE challenge_inventory_reservation_items DROP CONSTRAINT challenge_inventory_reservation_items_size_check;
--> statement-breakpoint
ALTER TABLE challenge_inventory_reservation_items ADD CONSTRAINT challenge_inventory_reservation_items_size_check CHECK (account_size IN (5000,10000,25000,50000,100000,200000));
--> statement-breakpoint
ALTER TABLE coupon_account_sizes DROP CONSTRAINT coupon_account_sizes_account_size_check;
--> statement-breakpoint
ALTER TABLE coupon_account_sizes ADD CONSTRAINT coupon_account_sizes_account_size_check CHECK (account_size IN (1000,2000,4000,5000,8000,10000,16000,32000,25000,50000,100000,200000,64000,128000,256000,512000));
--> statement-breakpoint
UPDATE challenge_products SET status='RETIRED',updated_at='2026-10-06T00:00:00Z' WHERE status='ACTIVE';
--> statement-breakpoint
UPDATE challenge_models SET status='RETIRED',updated_at='2026-10-06T00:00:00Z' WHERE status='ACTIVE';
--> statement-breakpoint
INSERT INTO challenge_models (id,model_code,model_number,model_name,challenge_type,status,created_at,updated_at)
VALUES (md5('pipzora:model:PIPZORA_ONE_STEP')::uuid,'PIPZORA_ONE_STEP',25,'Pipzora One-Step','ONE_STEP','ACTIVE','2026-10-06T00:00:00Z','2026-10-06T00:00:00Z');
--> statement-breakpoint
INSERT INTO challenge_model_rule_versions
  (id,model_id,rule_version,status,effective_at,daily_loss_percent,overall_loss_percent,consistency_percent,
   duration_days,journey_minimum_trading_days,special_rule_type,ea_bots_allowed,scalping_allowed,swing_allowed,
   overnight_allowed,weekend_allowed,copy_trading_allowed,maximum_open_positions,news_provider,news_impact,
   news_window_minutes,news_strike_limit,created_at)
SELECT md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid,id,1,'ACTIVE','2026-10-06T00:00:00Z',2,4,50,
       30,0,'NONE',true,true,true,true,true,true,NULL,'FOREX_FACTORY','HIGH',3,2,'2026-10-06T00:00:00Z'
FROM challenge_models WHERE model_code='PIPZORA_ONE_STEP';
--> statement-breakpoint
INSERT INTO challenge_model_phase_rules
  (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,required_profitable_days,
   required_green_days,required_profitable_weeks)
VALUES (md5('pipzora:phase:PIPZORA_ONE_STEP:1')::uuid,md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid,1,12,0,0,0,0);
--> statement-breakpoint
INSERT INTO challenge_products
  (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
SELECT md5('pipzora:sku:PIPZORA_ONE_STEP:' || sizes.account_size)::uuid,
       md5('pipzora:model:PIPZORA_ONE_STEP')::uuid,md5('pipzora:rule:PIPZORA_ONE_STEP:1')::uuid,
       1,'ONE_STEP',sizes.account_size,sizes.base_price,'USD','ACTIVE','2026-10-06T00:00:00Z','2026-10-06T00:00:00Z'
FROM (VALUES (5000.00000000,10.00000000),(10000.00000000,20.00000000),
             (25000.00000000,50.00000000),(50000.00000000,100.00000000),
             (100000.00000000,200.00000000),(200000.00000000,400.00000000)) sizes(account_size,base_price);
