CREATE TABLE "challenge_phase_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"challenge_phase_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"public_account_id" text NOT NULL,
	"base_public_number" bigint NOT NULL,
	"started_at" timestamp with time zone,
	"deadline_at" timestamp with time zone,
	"status" text NOT NULL,
	"failure_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_phase_attempts_trading_account_id_unique" UNIQUE("trading_account_id"),
	CONSTRAINT "challenge_phase_attempts_public_account_id_unique" UNIQUE("public_account_id"),
	CONSTRAINT "challenge_phase_attempts_phase_attempt_unique" UNIQUE("challenge_phase_id","attempt_number"),
	CONSTRAINT "challenge_phase_attempts_attempt_number_check" CHECK ("challenge_phase_attempts"."attempt_number" >= 1),
	CONSTRAINT "challenge_phase_attempts_base_public_number_check" CHECK ("challenge_phase_attempts"."base_public_number" > 0),
	CONSTRAINT "challenge_phase_attempts_status_check" CHECK ("challenge_phase_attempts"."status" IN ('PENDING', 'ACTIVE', 'PENDING_ADMIN_REVIEW', 'HELD', 'RESET_PENDING', 'PASSED', 'FAILED', 'EXPIRED')),
	CONSTRAINT "challenge_phase_attempts_version_check" CHECK ("challenge_phase_attempts"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "challenge_daily_profit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"challenge_phase_attempt_id" uuid NOT NULL,
	"broker_trading_day" date NOT NULL,
	"realized_net_pnl" numeric(24, 8) NOT NULL,
	"trade_count" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_daily_profit_attempt_broker_day_unique" UNIQUE("challenge_phase_attempt_id","broker_trading_day"),
	CONSTRAINT "challenge_daily_profit_trade_count_check" CHECK ("challenge_daily_profit"."trade_count" >= 0),
	CONSTRAINT "challenge_daily_profit_version_check" CHECK ("challenge_daily_profit"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "challenge_profit_aggregates" (
	"challenge_phase_attempt_id" uuid PRIMARY KEY NOT NULL,
	"total_net_profit" numeric(24, 8) DEFAULT 0 NOT NULL,
	"highest_profitable_day" numeric(24, 8) DEFAULT 0 NOT NULL,
	"consistency_pct" numeric(12, 8),
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_profit_aggregates_highest_profitable_day_check" CHECK ("challenge_profit_aggregates"."highest_profitable_day" >= 0),
	CONSTRAINT "challenge_profit_aggregates_consistency_check" CHECK (("challenge_profit_aggregates"."total_net_profit" <= 0 AND "challenge_profit_aggregates"."consistency_pct" IS NULL) OR ("challenge_profit_aggregates"."total_net_profit" > 0 AND "challenge_profit_aggregates"."consistency_pct" IS NOT NULL AND "challenge_profit_aggregates"."consistency_pct" >= 0)),
	CONSTRAINT "challenge_profit_aggregates_version_check" CHECK ("challenge_profit_aggregates"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "challenge_scalping_aggregates" (
	"challenge_phase_attempt_id" uuid PRIMARY KEY NOT NULL,
	"scalping_realized_net_profit" numeric(24, 8) DEFAULT 0 NOT NULL,
	"total_net_profit" numeric(24, 8) DEFAULT 0 NOT NULL,
	"scalping_pct" numeric(12, 8),
	"completion_hold" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_scalping_aggregates_percentage_check" CHECK (("challenge_scalping_aggregates"."total_net_profit" <= 0 AND "challenge_scalping_aggregates"."scalping_pct" IS NULL) OR ("challenge_scalping_aggregates"."total_net_profit" > 0 AND "challenge_scalping_aggregates"."scalping_pct" IS NOT NULL)),
	CONSTRAINT "challenge_scalping_aggregates_version_check" CHECK ("challenge_scalping_aggregates"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "daily_risk_states" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"broker_trading_day" date NOT NULL,
	"reference_balance" numeric(24, 8) NOT NULL,
	"reference_equity" numeric(24, 8) NOT NULL,
	"daily_reference" numeric(24, 8) NOT NULL,
	"daily_floor" numeric(24, 8) NOT NULL,
	"reference_source" text NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"rule_snapshot_version" integer NOT NULL,
	CONSTRAINT "daily_risk_states_account_broker_day_unique" UNIQUE("trading_account_id","broker_trading_day"),
	CONSTRAINT "daily_risk_states_reference_source_check" CHECK ("daily_risk_states"."reference_source" IN ('STARTING_BALANCE', 'EOD_MAX')),
	CONSTRAINT "daily_risk_states_rule_snapshot_version_check" CHECK ("daily_risk_states"."rule_snapshot_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "drawdown_states" (
	"trading_account_id" uuid PRIMARY KEY NOT NULL,
	"drawdown_type" text NOT NULL,
	"highest_balance" numeric(24, 8),
	"reference_balance" numeric(24, 8),
	"current_floor" numeric(24, 8) NOT NULL,
	"rule_percent" numeric(12, 8) NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "drawdown_states_drawdown_type_check" CHECK ("drawdown_states"."drawdown_type" IN ('TRAILING_BALANCE', 'STATIC')),
	CONSTRAINT "drawdown_states_subtype_check" CHECK (("drawdown_states"."drawdown_type" = 'TRAILING_BALANCE' AND "drawdown_states"."highest_balance" IS NOT NULL AND "drawdown_states"."reference_balance" IS NULL) OR ("drawdown_states"."drawdown_type" = 'STATIC' AND "drawdown_states"."reference_balance" IS NOT NULL AND "drawdown_states"."highest_balance" IS NULL)),
	CONSTRAINT "drawdown_states_rule_percent_check" CHECK ("drawdown_states"."rule_percent" > 0 AND "drawdown_states"."rule_percent" <= 100),
	CONSTRAINT "drawdown_states_version_check" CHECK ("drawdown_states"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"sequence" bigint NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "account_events_account_sequence_unique" UNIQUE("trading_account_id","sequence"),
	CONSTRAINT "account_events_sequence_check" CHECK ("account_events"."sequence" >= 1)
);
--> statement-breakpoint
ALTER TABLE "challenge_phase_attempts" ADD CONSTRAINT "challenge_phase_attempts_challenge_phase_id_challenge_phases_id_fk" FOREIGN KEY ("challenge_phase_id") REFERENCES "public"."challenge_phases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_phase_attempts" ADD CONSTRAINT "challenge_phase_attempts_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_daily_profit" ADD CONSTRAINT "challenge_daily_profit_challenge_phase_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_profit_aggregates" ADD CONSTRAINT "challenge_profit_aggregates_challenge_phase_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_scalping_aggregates" ADD CONSTRAINT "challenge_scalping_aggregates_challenge_phase_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD CONSTRAINT "daily_risk_states_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drawdown_states" ADD CONSTRAINT "drawdown_states_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_events" ADD CONSTRAINT "account_events_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenge_phase_attempts_status_deadline_idx" ON "challenge_phase_attempts" USING btree ("status","deadline_at");