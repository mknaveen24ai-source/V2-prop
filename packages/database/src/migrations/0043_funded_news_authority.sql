CREATE TABLE "calendar_authority" (
	"provider" text PRIMARY KEY NOT NULL,
	"verified" boolean NOT NULL,
	"last_verified_at" timestamp with time zone,
	"coverage_from" timestamp with time zone,
	"coverage_until" timestamp with time zone,
	"last_run_id" uuid,
	"last_error" text
);
--> statement-breakpoint
CREATE TABLE "calendar_sync_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"verified" boolean NOT NULL,
	"coverage_from" timestamp with time zone,
	"coverage_until" timestamp with time zone,
	"evidence" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "economic_event_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_id" uuid NOT NULL,
	"source_payload_hash" text NOT NULL,
	"publication_order" bigserial NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"discovered_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"publication_run_id" uuid,
	"status" text NOT NULL,
	"evidence" jsonb NOT NULL,
	CONSTRAINT "economic_revision_effective_interval" CHECK ("superseded_at" IS NULL OR "superseded_at">="discovered_at"),
	CONSTRAINT "economic_revision_window" CHECK ("economic_event_revisions"."window_start"="economic_event_revisions"."scheduled_at"-interval '3 minutes' AND "economic_event_revisions"."window_end"="economic_event_revisions"."scheduled_at"+interval '3 minutes')
);
--> statement-breakpoint
CREATE TABLE "funded_news_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"intent_id" uuid NOT NULL,
	"position_version" bigint NOT NULL,
	"volume" numeric(24, 8) NOT NULL,
	"command_id" text NOT NULL,
	"outcome" text DEFAULT 'PENDING' NOT NULL,
	"evidence" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "funded_news_volume" CHECK ("funded_news_attempts"."volume">0)
);
--> statement-breakpoint
CREATE TABLE "funded_news_intents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"restriction_id" uuid NOT NULL,
	"position_id" uuid,
	"order_id" uuid,
	"state" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"last_error" text,
	"completed_at" timestamp with time zone,
	"evidence" jsonb,
	CONSTRAINT "funded_news_intent_target" CHECK (("funded_news_intents"."position_id" IS NULL) <> ("funded_news_intents"."order_id" IS NULL)),
	CONSTRAINT "funded_news_intent_state" CHECK ("funded_news_intents"."state" IN ('PENDING','COMPLETED'))
);
--> statement-breakpoint
CREATE TABLE "funded_news_restrictions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"state" text DEFAULT 'LOCKED' NOT NULL,
	"discovered_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "funded_news_restriction_state" CHECK ("funded_news_restrictions"."state" IN ('LOCKED','COMPLETED'))
);
--> statement-breakpoint
ALTER TABLE "calendar_authority" ADD CONSTRAINT "calendar_authority_last_run_id_calendar_sync_runs_id_fk" FOREIGN KEY ("last_run_id") REFERENCES "public"."calendar_sync_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economic_event_revisions" ADD CONSTRAINT "economic_event_revisions_event_id_economic_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."economic_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "economic_event_revisions" ADD CONSTRAINT "economic_event_revisions_publication_run_id_calendar_sync_runs_id_fk" FOREIGN KEY ("publication_run_id") REFERENCES "public"."calendar_sync_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_news_attempts" ADD CONSTRAINT "funded_news_attempts_intent_id_funded_news_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."funded_news_intents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_news_intents" ADD CONSTRAINT "funded_news_intents_restriction_id_funded_news_restrictions_id_fk" FOREIGN KEY ("restriction_id") REFERENCES "public"."funded_news_restrictions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_news_intents" ADD CONSTRAINT "funded_news_intents_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_news_intents" ADD CONSTRAINT "funded_news_intents_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_news_restrictions" ADD CONSTRAINT "funded_news_restrictions_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_news_restrictions" ADD CONSTRAINT "funded_news_restrictions_revision_id_economic_event_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."economic_event_revisions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "economic_revision_current" ON "economic_event_revisions" USING btree ("event_id") WHERE "superseded_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "funded_news_attempt_version" ON "funded_news_attempts" USING btree ("intent_id","position_version");--> statement-breakpoint
CREATE UNIQUE INDEX "funded_news_command" ON "funded_news_attempts" USING btree ("command_id");--> statement-breakpoint
CREATE UNIQUE INDEX "funded_news_position_intent" ON "funded_news_intents" USING btree ("restriction_id","position_id");--> statement-breakpoint
CREATE UNIQUE INDEX "funded_news_order_intent" ON "funded_news_intents" USING btree ("restriction_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "funded_news_account_revision" ON "funded_news_restrictions" USING btree ("trading_account_id","revision_id");--> statement-breakpoint
CREATE INDEX "funded_news_restriction_queue" ON "funded_news_restrictions" USING btree ("state","trading_account_id");
--> statement-breakpoint
-- Pre-existing schedules are known at adoption; elapsed historical windows do not
-- manufacture retroactive liquidations. Provider synchronization is still required.
INSERT INTO economic_event_revisions(id,event_id,source_payload_hash,scheduled_at,window_start,window_end,discovered_at,status,evidence)
SELECT gen_random_uuid(),id,source_payload_hash,scheduled_at,scheduled_at-interval '3 minutes',scheduled_at+interval '3 minutes',public.pipzora_risk_now(),status,
 jsonb_build_object('adoptedAtMigration',true,'provider',provider,'providerEventId',provider_event_id)
FROM economic_events WHERE provider='FOREX_FACTORY' AND impact='HIGH';
--> statement-breakpoint
-- Verified publication intervals, not the mutable current payload, determine due
-- obligations. Equivalent event/schedule revisions share the first due identity.
-- NULL publication_run_id is adoption evidence, never historical verification.
CREATE FUNCTION public.funded_news_due_revisions(observed timestamptz)
RETURNS SETOF public.economic_event_revisions LANGUAGE sql STABLE
SET search_path=pg_catalog,public AS $$
 SELECT DISTINCT ON (r.event_id,r.scheduled_at) r.*
 FROM public.economic_event_revisions r
 JOIN public.calendar_sync_runs s ON s.id=r.publication_run_id
 JOIN public.economic_events e ON e.id=r.event_id
 WHERE e.provider='FOREX_FACTORY' AND s.provider='FOREX_FACTORY' AND s.verified
 AND r.status='SCHEDULED' AND r.discovered_at=s.finished_at
 AND r.discovered_at<r.window_end AND r.discovered_at<=observed AND r.window_start<=observed
 AND (r.superseded_at IS NULL OR r.superseded_at>=GREATEST(r.window_start,r.discovered_at))
 ORDER BY r.event_id,r.scheduled_at,r.discovered_at,r.publication_order
$$;
--> statement-breakpoint
-- Durable position state plus ledger/order linkage handles an old pending order
-- which genuinely filled before recovery. Never reverse an actual execution.
CREATE FUNCTION public.funded_news_position_due(position_id uuid, account_id uuid, window_end timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.positions p
 WHERE p.id=position_id AND p.trading_account_id=account_id AND p.status IN ('OPEN','CLOSING')
 AND (p.opened_at<window_end OR EXISTS(
   SELECT 1 FROM public.trade_executions x JOIN public.orders o ON o.id=x.order_id
   WHERE x.position_id=p.id AND x.trading_account_id=account_id AND o.trading_account_id=account_id
   AND x.execution_type IN ('OPEN','PENDING_TRIGGER') AND o.created_at<window_end)))
$$;
--> statement-breakpoint
CREATE FUNCTION public.funded_news_account_obligations(account_id uuid, observed timestamptz)
RETURNS SETOF public.economic_event_revisions LANGUAGE sql STABLE
SET search_path=pg_catalog,public AS $$
 SELECT r.* FROM public.funded_news_due_revisions(observed) r WHERE
 EXISTS(SELECT 1 FROM public.positions p WHERE p.trading_account_id=account_id
   AND public.funded_news_position_due(p.id,account_id,r.window_end))
 OR EXISTS(SELECT 1 FROM public.orders o WHERE o.trading_account_id=account_id
   AND o.status IN ('PENDING','ACCEPTED','TRIGGERED') AND o.created_at<r.window_end)
$$;
--> statement-breakpoint
CREATE FUNCTION public.funded_news_entry_code(account_id uuid) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE purpose_name text; observed timestamptz; authority public.calendar_authority;
BEGIN
  SELECT purpose INTO purpose_name FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  IF purpose_name IS DISTINCT FROM 'FUNDED' THEN RETURN NULL; END IF;
  -- Publication never acquires financial parents. All exposure writers acquire
  -- account first, then this shared calendar fence, until their transaction ends.
  PERFORM pg_advisory_xact_lock_shared(hashtext('funded-news-calendar'));
  observed:=public.pipzora_risk_now();
  SELECT * INTO authority FROM public.calendar_authority WHERE provider='FOREX_FACTORY';
  IF authority.verified IS DISTINCT FROM true OR authority.last_verified_at IS NULL
    OR authority.last_verified_at>observed OR observed-authority.last_verified_at>interval '30 minutes'
    OR authority.coverage_from>observed-interval '3 minutes'
    OR authority.coverage_until<=observed+interval '3 minutes'
    OR authority.coverage_from IS NULL OR authority.coverage_until IS NULL THEN
    RETURN 'NEWS_CALENDAR_UNAVAILABLE';
  END IF;
  IF EXISTS(SELECT 1 FROM public.economic_events WHERE provider='FOREX_FACTORY' AND impact='HIGH'
    AND status<>'CANCELLED' AND scheduled_at-interval '3 minutes'<=observed
    AND observed<scheduled_at+interval '3 minutes') THEN RETURN 'NEWS_RESTRICTED'; END IF;
  IF EXISTS(SELECT 1 FROM public.funded_news_restrictions WHERE trading_account_id=account_id AND state='LOCKED')
    -- Recover known windows missed during Engine downtime, including stale
    -- pre-onset pending orders. Newly discovered elapsed windows are audit only.
    OR EXISTS(SELECT 1 FROM public.funded_news_account_obligations(account_id,observed))
    THEN RETURN 'NEWS_LIQUIDATION_PENDING'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.guard_funded_news_exposure() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE reason text;
BEGIN
  IF TG_TABLE_NAME='orders' THEN
    IF NEW.status NOT IN ('PENDING','ACCEPTED','TRIGGERED') THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND NEW.status=OLD.status AND NEW.requested_volume<=OLD.requested_volume AND NEW.requested_price IS NOT DISTINCT FROM OLD.requested_price THEN RETURN NEW; END IF;
  ELSE
    IF NEW.status NOT IN ('OPEN','CLOSING','PENDING_TRIGGER') OR NEW.open_volume<=0 THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND NEW.open_volume<=OLD.open_volume THEN RETURN NEW; END IF;
  END IF;
  reason:=public.funded_news_entry_code(NEW.trading_account_id);
  IF reason IS NOT NULL THEN RAISE EXCEPTION '%',reason USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER funded_news_order_exposure BEFORE INSERT OR UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION public.guard_funded_news_exposure();
--> statement-breakpoint
CREATE TRIGGER funded_news_position_exposure BEFORE INSERT OR UPDATE ON positions
FOR EACH ROW EXECUTE FUNCTION public.guard_funded_news_exposure();
