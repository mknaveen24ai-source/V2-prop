CREATE TABLE "challenge_idea_position_evidence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_idea_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"entry_price" numeric(24, 8) NOT NULL,
	"stop_loss" numeric(24, 8),
	"initial_volume" numeric(24, 8) NOT NULL,
	"planned_loss" numeric(24, 8) NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "challenge_idea_position_evidence_position_unique" UNIQUE("position_id"),
	CONSTRAINT "challenge_idea_position_evidence_entry_check" CHECK ("challenge_idea_position_evidence"."entry_price" > 0),
	CONSTRAINT "challenge_idea_position_evidence_volume_check" CHECK ("challenge_idea_position_evidence"."initial_volume" > 0),
	CONSTRAINT "challenge_idea_position_evidence_loss_check" CHECK ("challenge_idea_position_evidence"."planned_loss" >= 0)
);
--> statement-breakpoint
CREATE TABLE "challenge_trading_ideas" (
	"id" uuid PRIMARY KEY NOT NULL,
	"challenge_phase_attempt_id" uuid NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"direction" text NOT NULL,
	"lifecycle_number" integer NOT NULL,
	"status" text NOT NULL,
	"planned_loss" numeric(24, 8) NOT NULL,
	"planned_risk_percent" numeric(12, 8),
	"valid_stop_loss" boolean NOT NULL,
	"open_exposure" numeric(24, 8) NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "challenge_trading_ideas_direction_check" CHECK ("challenge_trading_ideas"."direction" IN ('BUY','SELL')),
	CONSTRAINT "challenge_trading_ideas_status_check" CHECK ("challenge_trading_ideas"."status" IN ('ACTIVE','CLOSED')),
	CONSTRAINT "challenge_trading_ideas_lifecycle_check" CHECK ("challenge_trading_ideas"."lifecycle_number" >= 1),
	CONSTRAINT "challenge_trading_ideas_planned_loss_check" CHECK ("challenge_trading_ideas"."planned_loss" >= 0),
	CONSTRAINT "challenge_trading_ideas_risk_check" CHECK ("challenge_trading_ideas"."planned_risk_percent" IS NULL OR "challenge_trading_ideas"."planned_risk_percent" >= 0),
	CONSTRAINT "challenge_trading_ideas_exposure_check" CHECK ("challenge_trading_ideas"."open_exposure" >= 0),
	CONSTRAINT "challenge_trading_ideas_lifecycle_state_check" CHECK (("challenge_trading_ideas"."status"='ACTIVE' AND "challenge_trading_ideas"."open_exposure">0 AND "challenge_trading_ideas"."closed_at" IS NULL) OR ("challenge_trading_ideas"."status"='CLOSED' AND "challenge_trading_ideas"."open_exposure"=0 AND "challenge_trading_ideas"."closed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "news_symbol_mappings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"currency" text NOT NULL,
	"symbol" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "news_symbol_mappings_provider_currency_symbol_unique" UNIQUE("provider","currency","symbol"),
	CONSTRAINT "news_symbol_mappings_provider_check" CHECK ("news_symbol_mappings"."provider" = 'FOREX_FACTORY'),
	CONSTRAINT "news_symbol_mappings_currency_check" CHECK (length(btrim("news_symbol_mappings"."currency")) = 3),
	CONSTRAINT "news_symbol_mappings_symbol_check" CHECK (length(btrim("news_symbol_mappings"."symbol")) > 0)
);
--> statement-breakpoint
ALTER TABLE "challenge_idea_position_evidence" ADD CONSTRAINT "challenge_idea_position_evidence_trading_idea_id_challenge_trading_ideas_id_fk" FOREIGN KEY ("trading_idea_id") REFERENCES "public"."challenge_trading_ideas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_idea_position_evidence" ADD CONSTRAINT "challenge_idea_position_evidence_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_trading_ideas" ADD CONSTRAINT "challenge_trading_ideas_challenge_phase_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_trading_ideas" ADD CONSTRAINT "challenge_trading_ideas_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "challenge_trading_ideas_active_symbol_direction_unique" ON "challenge_trading_ideas" USING btree ("trading_account_id","symbol","direction") WHERE "challenge_trading_ideas"."status" = 'ACTIVE';--> statement-breakpoint
CREATE UNIQUE INDEX "challenge_trading_ideas_lifecycle_unique" ON "challenge_trading_ideas" USING btree ("trading_account_id","symbol","direction","lifecycle_number");--> statement-breakpoint
CREATE INDEX "challenge_trading_ideas_attempt_status_idx" ON "challenge_trading_ideas" USING btree ("challenge_phase_attempt_id","status");