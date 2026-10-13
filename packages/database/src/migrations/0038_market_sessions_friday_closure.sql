CREATE TABLE "instrument_session_schedules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"document" jsonb NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "instrument_session_symbol_check" CHECK ("instrument_session_schedules"."symbol" IN ('EURUSD','GBPUSD','USDJPY','USDCHF','AUDUSD','USDCAD','NZDUSD','EURGBP','EURJPY','GBPJPY','EURCHF','EURCAD','EURAUD','GBPAUD','GBPCAD','GBPCHF','AUDJPY','AUDCAD','CADJPY','CHFJPY','XAUUSD','XAGUSD','US30','US500','NAS100','GER40','UK100','JP225','FRA40','AUS200'))
);
--> statement-breakpoint
CREATE TABLE "friday_close_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"intent_id" uuid NOT NULL,
	"position_version" bigint NOT NULL,
	"volume" numeric(24, 8) NOT NULL,
	"command_id" text NOT NULL,
	"outcome" text DEFAULT 'PENDING' NOT NULL,
	"evidence" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friday_attempt_volume_check" CHECK ("friday_close_attempts"."volume">0)
);
--> statement-breakpoint
CREATE TABLE "friday_close_intents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"position_id" uuid NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"schedule_id" uuid NOT NULL,
	"symbol" text NOT NULL,
	"mandatory_close_at" timestamp with time zone NOT NULL,
	"market_close_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'PENDING' NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friday_close_state_check" CHECK ("friday_close_intents"."state" IN ('PENDING','PROCESSING','CLOSED','UNRESOLVED')),
	CONSTRAINT "friday_close_cutoff_check" CHECK ("friday_close_intents"."mandatory_close_at" = "friday_close_intents"."market_close_at" - interval '15 minutes')
);
--> statement-breakpoint
ALTER TABLE "trade_executions" DROP CONSTRAINT "trade_executions_close_reason_check";--> statement-breakpoint
ALTER TABLE "friday_close_attempts" ADD CONSTRAINT "friday_close_attempts_intent_id_friday_close_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."friday_close_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friday_close_intents" ADD CONSTRAINT "friday_close_intents_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friday_close_intents" ADD CONSTRAINT "friday_close_intents_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friday_close_intents" ADD CONSTRAINT "friday_close_intents_schedule_id_instrument_session_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."instrument_session_schedules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instrument_session_schedule_lookup" ON "instrument_session_schedules" USING btree ("symbol","verified_at");--> statement-breakpoint
CREATE UNIQUE INDEX "friday_attempt_version_unique" ON "friday_close_attempts" USING btree ("intent_id","position_version");--> statement-breakpoint
CREATE UNIQUE INDEX "friday_attempt_command_unique" ON "friday_close_attempts" USING btree ("command_id");--> statement-breakpoint
CREATE UNIQUE INDEX "friday_close_position_cutoff_unique" ON "friday_close_intents" USING btree ("position_id","mandatory_close_at");--> statement-breakpoint
CREATE INDEX "friday_close_work_queue" ON "friday_close_intents" USING btree ("state","available_at");--> statement-breakpoint
ALTER TABLE "trade_executions" ADD CONSTRAINT "trade_executions_close_reason_check" CHECK ("trade_executions"."close_reason" IS NULL OR "trade_executions"."close_reason" IN ('MANUAL', 'STOP_LOSS', 'TAKE_PROFIT', 'BREACH_LIQUIDATION', 'NEWS_WINDOW', 'COMPETITION_END', 'FRIDAY_SESSION_CLOSE'));
--> statement-breakpoint
CREATE FUNCTION protect_instrument_session_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Instrument session evidence is immutable' USING ERRCODE='23514'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('session:'||NEW.symbol));
 IF NEW.document->>'symbol' IS DISTINCT FROM NEW.symbol OR (NEW.document->>'verifiedAt')::timestamptz IS DISTINCT FROM NEW.verified_at THEN RAISE EXCEPTION 'Schedule identity mismatch' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER protect_instrument_session_schedule BEFORE INSERT OR UPDATE OR DELETE ON instrument_session_schedules FOR EACH ROW EXECUTE FUNCTION protect_instrument_session_schedule();

--> statement-breakpoint
CREATE FUNCTION protect_friday_close_attempt_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR ROW(OLD.id,OLD.intent_id,OLD.position_version,OLD.volume,OLD.command_id,OLD.created_at) IS DISTINCT FROM ROW(NEW.id,NEW.intent_id,NEW.position_version,NEW.volume,NEW.command_id,NEW.created_at) THEN
  RAISE EXCEPTION 'Friday close request identity is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER protect_friday_close_attempt_identity BEFORE UPDATE OR DELETE ON friday_close_attempts FOR EACH ROW EXECUTE FUNCTION protect_friday_close_attempt_identity();
