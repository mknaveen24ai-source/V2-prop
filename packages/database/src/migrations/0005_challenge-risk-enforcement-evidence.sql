CREATE TABLE "economic_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"provider_event_id" text NOT NULL,
	"title" text NOT NULL,
	"currency" text NOT NULL,
	"impact" text NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"source_payload_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "economic_events_provider_event_unique" UNIQUE("provider","provider_event_id")
);
--> statement-breakpoint
CREATE TABLE "news_rule_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"economic_event_id" uuid NOT NULL,
	"action_type" text NOT NULL,
	"related_order_id" uuid,
	"related_execution_id" uuid,
	"violation_number" integer NOT NULL,
	"disposition" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"event_key" text NOT NULL,
	CONSTRAINT "news_rule_events_event_key_unique" UNIQUE("event_key"),
	CONSTRAINT "news_rule_events_disposition_check" CHECK ("news_rule_events"."disposition" IN ('WARNING', 'BREACH')),
	CONSTRAINT "news_rule_events_violation_number_check" CHECK ("news_rule_events"."violation_number" IN (1, 2)),
	CONSTRAINT "news_rule_events_violation_disposition_check" CHECK (("news_rule_events"."violation_number" = 1 AND "news_rule_events"."disposition" = 'WARNING') OR ("news_rule_events"."violation_number" = 2 AND "news_rule_events"."disposition" = 'BREACH'))
);
--> statement-breakpoint
CREATE TABLE "risk_breaches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"lifecycle_version" bigint NOT NULL,
	"breach_key" text NOT NULL,
	"profile_type" text NOT NULL,
	"rule_type" text NOT NULL,
	"threshold" numeric(24, 8),
	"reference_value" numeric(24, 8),
	"observed_balance" numeric(24, 8) NOT NULL,
	"observed_equity" numeric(24, 8) NOT NULL,
	"previous_equity" numeric(24, 8),
	"evidence" jsonb NOT NULL,
	"status" text NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"finalized_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "risk_breaches_breach_key_unique" UNIQUE("breach_key"),
	CONSTRAINT "risk_breaches_lifecycle_version_check" CHECK ("risk_breaches"."lifecycle_version" >= 1),
	CONSTRAINT "risk_breaches_profile_type_check" CHECK ("risk_breaches"."profile_type" IN ('CHALLENGE', 'FUNDED', 'COMPETITION')),
	CONSTRAINT "risk_breaches_status_check" CHECK ("risk_breaches"."status" IN ('CLAIMED', 'PROCESSING', 'FINALIZED', 'CORRECTED'))
);
--> statement-breakpoint
CREATE TABLE "risk_warnings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"warning_type" text NOT NULL,
	"warning_key" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"cleared_at" timestamp with time zone,
	CONSTRAINT "risk_warnings_warning_key_unique" UNIQUE("warning_key")
);
--> statement-breakpoint
ALTER TABLE "news_rule_events" ADD CONSTRAINT "news_rule_events_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_rule_events" ADD CONSTRAINT "news_rule_events_economic_event_id_economic_events_id_fk" FOREIGN KEY ("economic_event_id") REFERENCES "public"."economic_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_rule_events" ADD CONSTRAINT "news_rule_events_related_order_id_orders_id_fk" FOREIGN KEY ("related_order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "news_rule_events" ADD CONSTRAINT "news_rule_events_related_execution_id_trade_executions_id_fk" FOREIGN KEY ("related_execution_id") REFERENCES "public"."trade_executions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_breaches" ADD CONSTRAINT "risk_breaches_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_warnings" ADD CONSTRAINT "risk_warnings_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "economic_events_currency_scheduled_idx" ON "economic_events" USING btree ("currency","scheduled_at");--> statement-breakpoint
CREATE INDEX "economic_events_impact_scheduled_idx" ON "economic_events" USING btree ("impact","scheduled_at");--> statement-breakpoint
CREATE INDEX "economic_events_status_scheduled_idx" ON "economic_events" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "news_rule_events_account_occurred_idx" ON "news_rule_events" USING btree ("trading_account_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "risk_breaches_account_detected_idx" ON "risk_breaches" USING btree ("trading_account_id","detected_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "risk_breaches_status_detected_idx" ON "risk_breaches" USING btree ("status","detected_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "risk_warnings_account_occurred_idx" ON "risk_warnings" USING btree ("trading_account_id","occurred_at" DESC NULLS LAST);