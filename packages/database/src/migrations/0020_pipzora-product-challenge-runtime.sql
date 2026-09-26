CREATE TABLE "challenge_model_phase_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"rule_version_id" uuid NOT NULL,
	"phase_number" integer NOT NULL,
	"profit_target_percent" numeric(12, 8) NOT NULL,
	"minimum_trading_days" integer DEFAULT 0 NOT NULL,
	"required_profitable_days" integer DEFAULT 0 NOT NULL,
	"required_green_days" integer DEFAULT 0 NOT NULL,
	"qualifying_day_percent" numeric(12, 8),
	"required_profitable_weeks" integer DEFAULT 0 NOT NULL,
	"qualifying_week_percent" numeric(12, 8),
	CONSTRAINT "challenge_model_phase_rules_version_phase_unique" UNIQUE("rule_version_id","phase_number"),
	CONSTRAINT "challenge_model_phase_rules_phase_check" CHECK ("challenge_model_phase_rules"."phase_number" BETWEEN 1 AND 3),
	CONSTRAINT "challenge_model_phase_rules_target_check" CHECK ("challenge_model_phase_rules"."profit_target_percent" > 0 AND "challenge_model_phase_rules"."profit_target_percent" <= 100),
	CONSTRAINT "challenge_model_phase_rules_counts_check" CHECK ("challenge_model_phase_rules"."minimum_trading_days" >= 0 AND "challenge_model_phase_rules"."required_profitable_days" >= 0 AND "challenge_model_phase_rules"."required_green_days" >= 0 AND "challenge_model_phase_rules"."required_profitable_weeks" >= 0),
	CONSTRAINT "challenge_model_phase_rules_day_pct_check" CHECK ("challenge_model_phase_rules"."qualifying_day_percent" IS NULL OR ("challenge_model_phase_rules"."qualifying_day_percent" > 0 AND "challenge_model_phase_rules"."qualifying_day_percent" <= 100)),
	CONSTRAINT "challenge_model_phase_rules_week_pct_check" CHECK ("challenge_model_phase_rules"."qualifying_week_percent" IS NULL OR ("challenge_model_phase_rules"."qualifying_week_percent" > 0 AND "challenge_model_phase_rules"."qualifying_week_percent" <= 100))
);
--> statement-breakpoint
CREATE TABLE "challenge_model_rule_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"model_id" uuid NOT NULL,
	"rule_version" integer NOT NULL,
	"status" text NOT NULL,
	"effective_at" timestamp with time zone NOT NULL,
	"daily_loss_percent" numeric(12, 8) NOT NULL,
	"overall_loss_percent" numeric(12, 8) NOT NULL,
	"consistency_percent" numeric(12, 8),
	"duration_days" integer,
	"journey_minimum_trading_days" integer DEFAULT 0 NOT NULL,
	"special_rule_type" text NOT NULL,
	"precision_required_score" integer,
	"precision_average_planned_risk_percent" numeric(12, 8),
	"precision_max_best_day_percent" numeric(12, 8),
	"precision_max_single_day_loss_percent" numeric(12, 8),
	"axis_max_combined_planned_risk_percent" numeric(12, 8),
	"ea_bots_allowed" boolean NOT NULL,
	"scalping_allowed" boolean NOT NULL,
	"swing_allowed" boolean NOT NULL,
	"overnight_allowed" boolean NOT NULL,
	"weekend_allowed" boolean NOT NULL,
	"copy_trading_allowed" boolean NOT NULL,
	"maximum_open_positions" integer,
	"news_provider" text NOT NULL,
	"news_impact" text NOT NULL,
	"news_window_minutes" integer NOT NULL,
	"news_strike_limit" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "challenge_model_rule_versions_model_version_unique" UNIQUE("model_id","rule_version"),
	CONSTRAINT "challenge_model_rule_versions_version_check" CHECK ("challenge_model_rule_versions"."rule_version" >= 1),
	CONSTRAINT "challenge_model_rule_versions_status_check" CHECK ("challenge_model_rule_versions"."status" IN ('DRAFT', 'ACTIVE', 'SUPERSEDED')),
	CONSTRAINT "challenge_model_rule_versions_daily_check" CHECK ("challenge_model_rule_versions"."daily_loss_percent" > 0 AND "challenge_model_rule_versions"."daily_loss_percent" <= 100),
	CONSTRAINT "challenge_model_rule_versions_overall_check" CHECK ("challenge_model_rule_versions"."overall_loss_percent" > 0 AND "challenge_model_rule_versions"."overall_loss_percent" <= 100),
	CONSTRAINT "challenge_model_rule_versions_consistency_check" CHECK ("challenge_model_rule_versions"."consistency_percent" IS NULL OR ("challenge_model_rule_versions"."consistency_percent" > 0 AND "challenge_model_rule_versions"."consistency_percent" <= 100)),
	CONSTRAINT "challenge_model_rule_versions_duration_check" CHECK ("challenge_model_rule_versions"."duration_days" IS NULL OR "challenge_model_rule_versions"."duration_days" > 0),
	CONSTRAINT "challenge_model_rule_versions_journey_check" CHECK ("challenge_model_rule_versions"."journey_minimum_trading_days" >= 0),
	CONSTRAINT "challenge_model_rule_versions_special_check" CHECK ("challenge_model_rule_versions"."special_rule_type" IN ('NONE', 'PRECISION_SCORE', 'AXIS_IDEA_RISK')),
	CONSTRAINT "challenge_model_rule_versions_special_fields_check" CHECK (("challenge_model_rule_versions"."special_rule_type" = 'PRECISION_SCORE' AND "challenge_model_rule_versions"."precision_required_score" IS NOT NULL AND "challenge_model_rule_versions"."precision_average_planned_risk_percent" IS NOT NULL AND "challenge_model_rule_versions"."precision_max_best_day_percent" IS NOT NULL AND "challenge_model_rule_versions"."precision_max_single_day_loss_percent" IS NOT NULL AND "challenge_model_rule_versions"."precision_required_score" BETWEEN 1 AND 100 AND "challenge_model_rule_versions"."precision_average_planned_risk_percent" > 0 AND "challenge_model_rule_versions"."precision_average_planned_risk_percent" <= 100 AND "challenge_model_rule_versions"."precision_max_best_day_percent" > 0 AND "challenge_model_rule_versions"."precision_max_best_day_percent" <= 100 AND "challenge_model_rule_versions"."precision_max_single_day_loss_percent" > 0 AND "challenge_model_rule_versions"."precision_max_single_day_loss_percent" <= 100 AND "challenge_model_rule_versions"."axis_max_combined_planned_risk_percent" IS NULL) OR ("challenge_model_rule_versions"."special_rule_type" = 'AXIS_IDEA_RISK' AND "challenge_model_rule_versions"."axis_max_combined_planned_risk_percent" IS NOT NULL AND "challenge_model_rule_versions"."axis_max_combined_planned_risk_percent" > 0 AND "challenge_model_rule_versions"."axis_max_combined_planned_risk_percent" <= 100 AND "challenge_model_rule_versions"."precision_required_score" IS NULL AND "challenge_model_rule_versions"."precision_average_planned_risk_percent" IS NULL AND "challenge_model_rule_versions"."precision_max_best_day_percent" IS NULL AND "challenge_model_rule_versions"."precision_max_single_day_loss_percent" IS NULL) OR ("challenge_model_rule_versions"."special_rule_type" = 'NONE' AND "challenge_model_rule_versions"."precision_required_score" IS NULL AND "challenge_model_rule_versions"."precision_average_planned_risk_percent" IS NULL AND "challenge_model_rule_versions"."precision_max_best_day_percent" IS NULL AND "challenge_model_rule_versions"."precision_max_single_day_loss_percent" IS NULL AND "challenge_model_rule_versions"."axis_max_combined_planned_risk_percent" IS NULL)),
	CONSTRAINT "challenge_model_rule_versions_max_positions_check" CHECK ("challenge_model_rule_versions"."maximum_open_positions" IS NULL OR "challenge_model_rule_versions"."maximum_open_positions" > 0),
	CONSTRAINT "challenge_model_rule_versions_news_check" CHECK ("challenge_model_rule_versions"."news_provider" = 'FOREX_FACTORY' AND "challenge_model_rule_versions"."news_impact" = 'HIGH' AND "challenge_model_rule_versions"."news_window_minutes" > 0 AND "challenge_model_rule_versions"."news_strike_limit" BETWEEN 1 AND 10)
);
--> statement-breakpoint
CREATE TABLE "challenge_models" (
	"id" uuid PRIMARY KEY NOT NULL,
	"model_code" text NOT NULL,
	"model_number" integer NOT NULL,
	"model_name" text NOT NULL,
	"challenge_type" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "challenge_models_model_code_unique" UNIQUE("model_code"),
	CONSTRAINT "challenge_models_model_number_unique" UNIQUE("model_number"),
	CONSTRAINT "challenge_models_model_number_check" CHECK ("challenge_models"."model_number" BETWEEN 1 AND 24),
	CONSTRAINT "challenge_models_challenge_type_check" CHECK ("challenge_models"."challenge_type" IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP')),
	CONSTRAINT "challenge_models_status_check" CHECK ("challenge_models"."status" IN ('ACTIVE', 'INACTIVE', 'RETIRED'))
);
--> statement-breakpoint
CREATE TABLE "rule_audit_history" (
	"id" uuid PRIMARY KEY NOT NULL,
	"admin_id" uuid NOT NULL,
	"target_entity" text NOT NULL,
	"attribute_name" text NOT NULL,
	"old_value" jsonb NOT NULL,
	"new_value" jsonb NOT NULL,
	"reason" text NOT NULL,
	"effective_timestamp" timestamp with time zone NOT NULL,
	"affected_scope" text NOT NULL,
	"rule_version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rule_audit_history_target_check" CHECK (length(btrim("rule_audit_history"."target_entity")) > 0),
	CONSTRAINT "rule_audit_history_attribute_check" CHECK (length(btrim("rule_audit_history"."attribute_name")) > 0),
	CONSTRAINT "rule_audit_history_reason_check" CHECK (length(btrim("rule_audit_history"."reason")) > 0),
	CONSTRAINT "rule_audit_history_scope_check" CHECK ("rule_audit_history"."affected_scope" IN ('FUTURE_ONLY', 'ACTIVE_AND_FUTURE', 'SPECIFIC_ACCOUNTS')),
	CONSTRAINT "rule_audit_history_version_check" CHECK ("rule_audit_history"."rule_version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "challenge_products" DROP CONSTRAINT "challenge_products_type_size_version_unique";--> statement-breakpoint
ALTER TABLE "challenge_products" ADD COLUMN "model_id" uuid;--> statement-breakpoint
ALTER TABLE "challenge_products" ADD COLUMN "model_rule_version_id" uuid;--> statement-breakpoint
ALTER TABLE "challenges" ADD COLUMN "challenge_model_id" uuid;--> statement-breakpoint
ALTER TABLE "challenges" ADD COLUMN "model_rule_version_id" uuid;--> statement-breakpoint
ALTER TABLE "challenge_model_phase_rules" ADD CONSTRAINT "challenge_model_phase_rules_rule_version_id_challenge_model_rule_versions_id_fk" FOREIGN KEY ("rule_version_id") REFERENCES "public"."challenge_model_rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_model_rule_versions" ADD CONSTRAINT "challenge_model_rule_versions_model_id_challenge_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."challenge_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_audit_history" ADD CONSTRAINT "rule_audit_history_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "challenge_model_rule_versions_one_active_idx" ON "challenge_model_rule_versions" USING btree ("model_id") WHERE "challenge_model_rule_versions"."status" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "rule_audit_history_target_created_idx" ON "rule_audit_history" USING btree ("target_entity","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "rule_audit_history_admin_created_idx" ON "rule_audit_history" USING btree ("admin_id","created_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "challenge_products" ADD CONSTRAINT "challenge_products_model_id_challenge_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."challenge_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_products" ADD CONSTRAINT "challenge_products_model_rule_version_id_challenge_model_rule_versions_id_fk" FOREIGN KEY ("model_rule_version_id") REFERENCES "public"."challenge_model_rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_challenge_model_id_challenge_models_id_fk" FOREIGN KEY ("challenge_model_id") REFERENCES "public"."challenge_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_model_rule_version_id_challenge_model_rule_versions_id_fk" FOREIGN KEY ("model_rule_version_id") REFERENCES "public"."challenge_model_rule_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_products" ADD CONSTRAINT "challenge_products_model_size_version_unique" UNIQUE("model_id","account_size","product_version");--> statement-breakpoint
ALTER TABLE "challenge_products" ADD CONSTRAINT "challenge_products_model_links_check" CHECK (("challenge_products"."model_id" IS NULL AND "challenge_products"."model_rule_version_id" IS NULL) OR ("challenge_products"."model_id" IS NOT NULL AND "challenge_products"."model_rule_version_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_model_links_check" CHECK (("challenges"."challenge_model_id" IS NULL AND "challenges"."model_rule_version_id" IS NULL) OR ("challenges"."challenge_model_id" IS NOT NULL AND "challenges"."model_rule_version_id" IS NOT NULL));
--> statement-breakpoint
INSERT INTO challenge_models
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
--> statement-breakpoint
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
INSERT INTO challenge_model_rule_versions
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
  FROM rules JOIN challenge_models models ON models.model_code=rules.model_code;
--> statement-breakpoint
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
INSERT INTO challenge_model_phase_rules
  (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,
   required_profitable_days,required_green_days,qualifying_day_percent,
   required_profitable_weeks,qualifying_week_percent)
SELECT md5('pipzora:phase:' || phases.model_code || ':' || phases.phase_number)::uuid,
       versions.id, phases.phase_number, phases.target, phases.min_days, phases.profitable_days,
       phases.green_days, phases.day_pct, phases.profitable_weeks, phases.week_pct
  FROM phases
  JOIN challenge_models models ON models.model_code=phases.model_code
  JOIN challenge_model_rule_versions versions ON versions.model_id=models.id AND versions.rule_version=1;
--> statement-breakpoint
INSERT INTO challenge_products
  (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,
   currency,status,created_at,updated_at)
SELECT md5('pipzora:sku:' || models.model_code || ':' || sizes.account_size)::uuid,
       models.id, versions.id, 1, models.challenge_type, sizes.account_size, sizes.base_price,
       'USD','ACTIVE','2026-09-20T00:00:00Z','2026-09-20T00:00:00Z'
  FROM challenge_models models
 JOIN challenge_model_rule_versions versions ON versions.model_id=models.id AND versions.status='ACTIVE'
 CROSS JOIN (VALUES (5000.00000000,10.00000000),(10000.00000000,15.00000000)) sizes(account_size,base_price);
--> statement-breakpoint
ALTER TABLE coupon_account_sizes DROP CONSTRAINT coupon_account_sizes_account_size_check;
--> statement-breakpoint
ALTER TABLE coupon_account_sizes ADD CONSTRAINT coupon_account_sizes_account_size_check
  CHECK (account_size IN (1000, 2000, 4000, 5000, 8000, 10000, 16000, 32000, 64000, 128000, 256000, 512000));
--> statement-breakpoint
ALTER TABLE news_rule_events DROP CONSTRAINT news_rule_events_violation_disposition_check;
--> statement-breakpoint
ALTER TABLE news_rule_events DROP CONSTRAINT news_rule_events_violation_number_check;
--> statement-breakpoint
ALTER TABLE news_rule_events ADD CONSTRAINT news_rule_events_violation_number_check
  CHECK (violation_number BETWEEN 1 AND 10);
