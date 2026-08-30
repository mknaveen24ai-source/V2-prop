CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"client_command_id" text NOT NULL,
	"order_type" text NOT NULL,
	"side" text NOT NULL,
	"symbol" text NOT NULL,
	"requested_volume" numeric(24, 8) NOT NULL,
	"requested_price" numeric(24, 8),
	"stop_loss" numeric(24, 8),
	"take_profit" numeric(24, 8),
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"activated_at" timestamp with time zone,
	"triggered_at" timestamp with time zone,
	"filled_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"rejected_at" timestamp with time zone,
	"rejection_code" text,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "orders_account_client_command_unique" UNIQUE("trading_account_id","client_command_id"),
	CONSTRAINT "orders_order_type_check" CHECK ("orders"."order_type" IN ('MARKET', 'LIMIT', 'STOP')),
	CONSTRAINT "orders_side_check" CHECK ("orders"."side" IN ('BUY', 'SELL')),
	CONSTRAINT "orders_requested_volume_check" CHECK ("orders"."requested_volume" > 0),
	CONSTRAINT "orders_stop_loss_check" CHECK ("orders"."stop_loss" IS NULL OR "orders"."stop_loss" > 0),
	CONSTRAINT "orders_take_profit_check" CHECK ("orders"."take_profit" IS NULL OR "orders"."take_profit" > 0),
	CONSTRAINT "orders_status_check" CHECK ("orders"."status" IN ('PENDING', 'ACCEPTED', 'TRIGGERED', 'FILLED', 'CANCELLED', 'REJECTED', 'EXPIRED')),
	CONSTRAINT "orders_version_check" CHECK ("orders"."version" >= 0),
	CONSTRAINT "orders_type_requested_price_check" CHECK (("orders"."order_type" = 'MARKET' AND "orders"."requested_price" IS NULL) OR ("orders"."order_type" IN ('LIMIT', 'STOP') AND "orders"."requested_price" IS NOT NULL AND "orders"."requested_price" > 0))
);
--> statement-breakpoint
CREATE TABLE "positions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"side" text NOT NULL,
	"initial_volume" numeric(24, 8) NOT NULL,
	"open_volume" numeric(24, 8) NOT NULL,
	"entry_price" numeric(24, 8) NOT NULL,
	"stop_loss" numeric(24, 8),
	"take_profit" numeric(24, 8),
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"status" text NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "positions_side_check" CHECK ("positions"."side" IN ('BUY', 'SELL')),
	CONSTRAINT "positions_initial_volume_check" CHECK ("positions"."initial_volume" > 0),
	CONSTRAINT "positions_open_volume_nonnegative_check" CHECK ("positions"."open_volume" >= 0),
	CONSTRAINT "positions_open_volume_not_above_initial_check" CHECK ("positions"."open_volume" <= "positions"."initial_volume"),
	CONSTRAINT "positions_entry_price_check" CHECK ("positions"."entry_price" > 0),
	CONSTRAINT "positions_stop_loss_check" CHECK ("positions"."stop_loss" IS NULL OR "positions"."stop_loss" > 0),
	CONSTRAINT "positions_take_profit_check" CHECK ("positions"."take_profit" IS NULL OR "positions"."take_profit" > 0),
	CONSTRAINT "positions_status_check" CHECK ("positions"."status" IN ('OPEN', 'CLOSING', 'CLOSED')),
	CONSTRAINT "positions_version_check" CHECK ("positions"."version" >= 0),
	CONSTRAINT "positions_closed_state_check" CHECK ("positions"."status" <> 'CLOSED' OR ("positions"."open_volume" = 0 AND "positions"."closed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "trade_executions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"order_id" uuid,
	"position_id" uuid,
	"execution_type" text NOT NULL,
	"symbol" text NOT NULL,
	"side" text NOT NULL,
	"volume" numeric(24, 8) NOT NULL,
	"raw_provider_bid" numeric(24, 8),
	"raw_provider_ask" numeric(24, 8),
	"effective_bid" numeric(24, 8),
	"effective_ask" numeric(24, 8),
	"spread_markup_points" numeric(24, 8) DEFAULT 0 NOT NULL,
	"slippage_category" text,
	"slippage_points" numeric(24, 8) DEFAULT 0 NOT NULL,
	"base_execution_price" numeric(24, 8),
	"execution_price" numeric(24, 8) NOT NULL,
	"commission" numeric(24, 8) DEFAULT 0 NOT NULL,
	"swap" numeric(24, 8) DEFAULT 0 NOT NULL,
	"gross_realized_pnl" numeric(24, 8),
	"net_realized_pnl" numeric(24, 8),
	"provider" text,
	"provider_reference" text,
	"provider_timestamp" timestamp with time zone,
	"executed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"execution_config_version" integer,
	"rule_snapshot_version" integer,
	CONSTRAINT "trade_executions_execution_type_check" CHECK ("trade_executions"."execution_type" IN ('OPEN', 'CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION', 'PENDING_TRIGGER')),
	CONSTRAINT "trade_executions_side_check" CHECK ("trade_executions"."side" IN ('BUY', 'SELL')),
	CONSTRAINT "trade_executions_volume_check" CHECK ("trade_executions"."volume" > 0),
	CONSTRAINT "trade_executions_raw_provider_bid_check" CHECK ("trade_executions"."raw_provider_bid" IS NULL OR "trade_executions"."raw_provider_bid" > 0),
	CONSTRAINT "trade_executions_raw_provider_ask_check" CHECK ("trade_executions"."raw_provider_ask" IS NULL OR "trade_executions"."raw_provider_ask" > 0),
	CONSTRAINT "trade_executions_effective_bid_check" CHECK ("trade_executions"."effective_bid" IS NULL OR "trade_executions"."effective_bid" > 0),
	CONSTRAINT "trade_executions_effective_ask_check" CHECK ("trade_executions"."effective_ask" IS NULL OR "trade_executions"."effective_ask" > 0),
	CONSTRAINT "trade_executions_spread_markup_points_check" CHECK ("trade_executions"."spread_markup_points" >= 0),
	CONSTRAINT "trade_executions_slippage_category_check" CHECK ("trade_executions"."slippage_category" IS NULL OR "trade_executions"."slippage_category" IN ('MARKET', 'STOP_TRIGGER', 'STOP_LOSS', 'TAKE_PROFIT')),
	CONSTRAINT "trade_executions_base_execution_price_check" CHECK ("trade_executions"."base_execution_price" IS NULL OR "trade_executions"."base_execution_price" > 0),
	CONSTRAINT "trade_executions_execution_price_check" CHECK ("trade_executions"."execution_price" > 0)
);
--> statement-breakpoint
CREATE TABLE "trading_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"public_account_id" text NOT NULL,
	"purpose" text NOT NULL,
	"currency" text NOT NULL,
	"starting_balance" numeric(24, 8) NOT NULL,
	"balance" numeric(24, 8) NOT NULL,
	"equity_snapshot" numeric(24, 8) NOT NULL,
	"floating_pnl_snapshot" numeric(24, 8) NOT NULL,
	"realized_pnl_snapshot" numeric(24, 8) NOT NULL,
	"used_margin_snapshot" numeric(24, 8) DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"lock_reason" text,
	"rule_snapshot" jsonb NOT NULL,
	"rule_snapshot_version" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"activated_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "trading_accounts_public_account_id_unique" UNIQUE("public_account_id"),
	CONSTRAINT "trading_accounts_purpose_check" CHECK ("trading_accounts"."purpose" IN ('CHALLENGE', 'FUNDED', 'COMPETITION')),
	CONSTRAINT "trading_accounts_currency_check" CHECK ("trading_accounts"."currency" = 'USD'),
	CONSTRAINT "trading_accounts_starting_balance_check" CHECK ("trading_accounts"."starting_balance" > 0),
	CONSTRAINT "trading_accounts_used_margin_snapshot_check" CHECK ("trading_accounts"."used_margin_snapshot" >= 0),
	CONSTRAINT "trading_accounts_status_check" CHECK ("trading_accounts"."status" IN ('PENDING', 'ACTIVE', 'LOCKED', 'BREACH_PROCESSING', 'FAILED', 'CLOSED', 'ARCHIVED')),
	CONSTRAINT "trading_accounts_rule_snapshot_version_check" CHECK ("trading_accounts"."rule_snapshot_version" >= 1),
	CONSTRAINT "trading_accounts_version_check" CHECK ("trading_accounts"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_executions" ADD CONSTRAINT "trade_executions_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_executions" ADD CONSTRAINT "trade_executions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trade_executions" ADD CONSTRAINT "trade_executions_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_account_status_created_idx" ON "orders" USING btree ("trading_account_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "orders_pending_account_created_idx" ON "orders" USING btree ("trading_account_id","created_at") WHERE "orders"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "orders_pending_symbol_price_idx" ON "orders" USING btree ("symbol","requested_price") WHERE "orders"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "positions_account_status_idx" ON "positions" USING btree ("trading_account_id","status");--> statement-breakpoint
CREATE INDEX "positions_symbol_status_idx" ON "positions" USING btree ("symbol","status");--> statement-breakpoint
CREATE INDEX "positions_open_symbol_idx" ON "positions" USING btree ("symbol") WHERE "positions"."status" = 'OPEN';--> statement-breakpoint
CREATE INDEX "trade_executions_account_executed_idx" ON "trade_executions" USING btree ("trading_account_id","executed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "trade_executions_order_idx" ON "trade_executions" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "trade_executions_position_executed_idx" ON "trade_executions" USING btree ("position_id","executed_at");--> statement-breakpoint
CREATE INDEX "trade_executions_symbol_executed_idx" ON "trade_executions" USING btree ("symbol","executed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "trade_executions_provider_reference_idx" ON "trade_executions" USING btree ("provider","provider_reference");--> statement-breakpoint
CREATE INDEX "trading_accounts_user_status_idx" ON "trading_accounts" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "trading_accounts_purpose_status_idx" ON "trading_accounts" USING btree ("purpose","status");--> statement-breakpoint
CREATE INDEX "trading_accounts_status_updated_at_idx" ON "trading_accounts" USING btree ("status","updated_at");