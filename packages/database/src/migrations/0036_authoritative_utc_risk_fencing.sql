CREATE TABLE "account_day_authorities" (
	"trading_account_id" uuid PRIMARY KEY NOT NULL,
	"starting_day" date,
	"effective_day" date,
	"status" text NOT NULL,
	"exposure_version" bigint DEFAULT 0 NOT NULL,
	"provisioning_balance" numeric(24, 8),
	"provisioned_at" timestamp with time zone,
	"fence_id" uuid,
	"fence_boundary" timestamp with time zone,
	"fence_transaction" text,
	"witnessed_at" timestamp with time zone,
	"witness_transaction" text,
	"frozen_balance_version" bigint,
	"frozen_exposure_version" bigint,
	"frozen_balance" numeric(24, 8),
	"frozen_exposure" jsonb,
	"frozen_rules" jsonb,
	"blocked_reason" text,
	"diagnostic" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_day_authorities_status_check" CHECK ("account_day_authorities"."status" IN ('OPEN','FROZEN','BLOCKED')),
	CONSTRAINT "account_day_authorities_exposure_version_check" CHECK ("account_day_authorities"."exposure_version" >= 0),
	CONSTRAINT "account_day_authorities_blocked_check" CHECK ("account_day_authorities"."status" <> 'BLOCKED' OR "account_day_authorities"."blocked_reason" IS NOT NULL),
	CONSTRAINT "account_day_authorities_witness_check" CHECK ("account_day_authorities"."witnessed_at" IS NULL OR ("account_day_authorities"."fence_id" IS NOT NULL AND "account_day_authorities"."fence_boundary" IS NOT NULL AND "account_day_authorities"."fence_transaction" IS NOT NULL AND "account_day_authorities"."witness_transaction" IS NOT NULL AND "account_day_authorities"."witnessed_at" < "account_day_authorities"."fence_boundary" AND "account_day_authorities"."fence_transaction" <> "account_day_authorities"."witness_transaction"))
);
--> statement-breakpoint
CREATE TABLE "risk_boundary_captures" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"trading_day" date NOT NULL,
	"boundary_at" timestamp with time zone NOT NULL,
	"fence_id" uuid NOT NULL,
	"witnessed_at" timestamp with time zone NOT NULL,
	"fence_transaction" text NOT NULL,
	"witness_transaction" text NOT NULL,
	"balance_version" bigint NOT NULL,
	"exposure_version" bigint NOT NULL,
	"closed_balance" numeric(24, 8) NOT NULL,
	"exposure" jsonb NOT NULL,
	"rules" jsonb NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	CONSTRAINT "risk_boundary_captures_account_day_unique" UNIQUE("trading_account_id","trading_day"),
	CONSTRAINT "risk_boundary_captures_utc_check" CHECK ("risk_boundary_captures"."boundary_at" = ("risk_boundary_captures"."trading_day"::timestamp AT TIME ZONE 'UTC') AND "risk_boundary_captures"."witnessed_at" < "risk_boundary_captures"."boundary_at" AND "risk_boundary_captures"."captured_at" >= "risk_boundary_captures"."boundary_at" AND "risk_boundary_captures"."fence_transaction" <> "risk_boundary_captures"."witness_transaction"),
	CONSTRAINT "risk_boundary_captures_version_check" CHECK ("risk_boundary_captures"."balance_version" >= 0 AND "risk_boundary_captures"."exposure_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "risk_boundary_quotes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"boundary_at" timestamp with time zone NOT NULL,
	"symbol" text NOT NULL,
	"bid" numeric(24, 8) NOT NULL,
	"ask" numeric(24, 8) NOT NULL,
	"provider" text NOT NULL,
	"feed_instance_id" text NOT NULL,
	"provider_timestamp" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"conflicted" boolean DEFAULT false NOT NULL,
	CONSTRAINT "risk_boundary_quotes_boundary_symbol_unique" UNIQUE("boundary_at","symbol"),
	CONSTRAINT "risk_boundary_quotes_exact_check" CHECK ("risk_boundary_quotes"."provider_timestamp" = "risk_boundary_quotes"."boundary_at" AND "risk_boundary_quotes"."boundary_at" = date_trunc('day', "risk_boundary_quotes"."boundary_at" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AND "risk_boundary_quotes"."bid" <> 'NaN'::numeric AND "risk_boundary_quotes"."ask" <> 'NaN'::numeric AND "risk_boundary_quotes"."bid" > 0 AND "risk_boundary_quotes"."ask" >= "risk_boundary_quotes"."bid" AND "risk_boundary_quotes"."accepted_at" >= "risk_boundary_quotes"."provider_timestamp" AND "risk_boundary_quotes"."received_at" >= "risk_boundary_quotes"."provider_timestamp")
);
--> statement-breakpoint
ALTER TABLE "daily_risk_states" ALTER COLUMN "reference_equity" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD COLUMN "provenance" text DEFAULT 'LEGACY_UNVERIFIED' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD COLUMN "balance_version" bigint;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD COLUMN "boundary_capture_id" uuid;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD COLUMN "equity_evidence" text DEFAULT 'UNAVAILABLE' NOT NULL;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD COLUMN "quote_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "account_day_authorities" ADD CONSTRAINT "account_day_authorities_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_boundary_captures" ADD CONSTRAINT "risk_boundary_captures_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD CONSTRAINT "daily_risk_states_boundary_capture_id_risk_boundary_captures_id_fk" FOREIGN KEY ("boundary_capture_id") REFERENCES "public"."risk_boundary_captures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD CONSTRAINT "daily_risk_states_provenance_check" CHECK ("daily_risk_states"."provenance" IN ('LEGACY_UNVERIFIED','PROVISIONING_VERIFIED','UTC_FENCE_VERIFIED'));--> statement-breakpoint
ALTER TABLE "daily_risk_states" ADD CONSTRAINT "daily_risk_states_evidence_check" CHECK (("daily_risk_states"."provenance" = 'LEGACY_UNVERIFIED' AND "daily_risk_states"."balance_version" IS NULL AND "daily_risk_states"."boundary_capture_id" IS NULL AND "daily_risk_states"."equity_evidence" = 'UNAVAILABLE' AND "daily_risk_states"."quote_evidence" IS NULL) OR ("daily_risk_states"."provenance" <> 'LEGACY_UNVERIFIED' AND "daily_risk_states"."balance_version" IS NOT NULL AND "daily_risk_states"."balance_version" >= 0 AND "daily_risk_states"."reference_balance" <> 'NaN'::numeric AND "daily_risk_states"."reference_equity" IS NOT NULL AND "daily_risk_states"."reference_equity" <> 'NaN'::numeric AND "daily_risk_states"."daily_reference" <> 'NaN'::numeric AND "daily_risk_states"."daily_floor" <> 'NaN'::numeric AND (("daily_risk_states"."provenance" = 'PROVISIONING_VERIFIED' AND "daily_risk_states"."balance_version" = 0 AND "daily_risk_states"."boundary_capture_id" IS NULL) OR ("daily_risk_states"."provenance" = 'UTC_FENCE_VERIFIED' AND "daily_risk_states"."boundary_capture_id" IS NOT NULL)) AND (("daily_risk_states"."equity_evidence" = 'VERIFIED_FLAT' AND "daily_risk_states"."reference_equity" = "daily_risk_states"."reference_balance" AND "daily_risk_states"."quote_evidence" IS NULL) OR ("daily_risk_states"."equity_evidence" = 'VERIFIED_MARKET' AND "daily_risk_states"."reference_equity" IS NOT NULL AND "daily_risk_states"."quote_evidence" IS NOT NULL AND "daily_risk_states"."provenance" = 'UTC_FENCE_VERIFIED'))));
--> statement-breakpoint
-- Production has no caller-controlled clock override. Tests replace this function
-- by DDL only inside factory-created databases. UTC/server-clock monitoring is a release gate.
CREATE FUNCTION public.pipzora_risk_now() RETURNS timestamptz
LANGUAGE sql VOLATILE SET search_path = pg_catalog, public AS $$ SELECT clock_timestamp() $$;
--> statement-breakpoint
-- Legacy rows receive no numeric anchor, starting day, or inferred history.
INSERT INTO public.account_day_authorities(trading_account_id,status,blocked_reason,diagnostic)
SELECT id,'BLOCKED','LEGACY_BOUNDARY_HISTORY_UNPROVEN',
       jsonb_build_object('action','Supply independently reviewed boundary evidence; current balance and journal timestamps are insufficient')
FROM public.trading_accounts;
--> statement-breakpoint
CREATE FUNCTION public.account_day_rules(account_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('purpose',t.purpose,'ruleSnapshotVersion',COALESCE(v.rule_version,t.rule_snapshot_version),
           'dailyLossPercent',COALESCE(v.daily_loss_percent::text,t.rule_snapshot->>'dailyLossPercent'),
           'overallLossPercent',COALESCE(v.overall_loss_percent::text,t.rule_snapshot->>'overallLossPercent',t.rule_snapshot->>'maxDrawdownPercent'),
           'startingBalance',t.starting_balance::text)
  FROM public.trading_accounts t
  LEFT JOIN LATERAL (
    SELECT r.rule_version,r.daily_loss_percent,r.overall_loss_percent
    FROM public.challenge_phase_attempts a
    JOIN public.challenge_phases p ON p.id=a.challenge_phase_id
    JOIN public.challenges c ON c.id=p.challenge_id
    JOIN public.challenge_model_rule_versions r ON r.id=c.model_rule_version_id AND r.model_id=c.challenge_model_id
    WHERE a.trading_account_id=t.id AND t.purpose='CHALLENGE'
  ) v ON true WHERE t.id=account_id
$$;
--> statement-breakpoint
CREATE FUNCTION public.provision_account_day() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE observed timestamptz := public.pipzora_risk_now();
BEGIN
  INSERT INTO public.account_day_authorities
    (trading_account_id,starting_day,effective_day,status,provisioning_balance,provisioned_at,diagnostic,updated_at)
  VALUES (NEW.id,(observed AT TIME ZONE 'UTC')::date,(observed AT TIME ZONE 'UTC')::date,
          'OPEN',NEW.balance,observed,jsonb_build_object('provisioningRules',NEW.rule_snapshot,
            'provisioningRuleSnapshotVersion',NEW.rule_snapshot_version),observed);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER trading_accounts_day_provisioning AFTER INSERT ON public.trading_accounts
FOR EACH ROW EXECUTE FUNCTION public.provision_account_day();
--> statement-breakpoint
-- All routines take trading_accounts before the dependent authority row. No global trading mutex.
CREATE FUNCTION public.assert_account_day_write(account_id uuid, effect_at timestamptz DEFAULT NULL, capital_write boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; observed timestamptz; today date;
BEGIN
  PERFORM id FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
  observed := public.pipzora_risk_now(); today := (observed AT TIME ZONE 'UTC')::date;
  IF a.trading_account_id IS NULL OR (a.status <> 'OPEN' AND NOT (capital_write AND a.status='BLOCKED' AND a.blocked_reason='CAPITAL_MOVEMENT_POLICY_UNRESOLVED')) OR a.effective_day IS DISTINCT FROM today
     OR observed<a.updated_at
     OR observed >= ((today+1)::timestamp AT TIME ZONE 'UTC') - interval '120 seconds' THEN
    RAISE EXCEPTION 'ACCOUNT_DAY_FENCED: %',COALESCE(a.blocked_reason,'UTC_BOUNDARY_AUTHORITY_REQUIRED') USING ERRCODE='23514';
  END IF;
  IF effect_at IS NOT NULL AND (effect_at AT TIME ZONE 'UTC')::date IS DISTINCT FROM today THEN
    RAISE EXCEPTION 'EXECUTION_DAY_CONFLICT: provider/execution time is preserved; retry cannot reassign the effect' USING ERRCODE='23514';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_day_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE source jsonb;
BEGIN
  IF NEW.balance IS DISTINCT FROM OLD.balance THEN
    source := NULLIF(current_setting('pipzora.balance_mutation_source',true),'')::jsonb;
    IF source IS NULL THEN RAISE EXCEPTION 'Balance change requires an account-bound business source' USING ERRCODE='23514'; END IF;
    IF current_setting('pipzora.terminal_reduction_account',true)=OLD.id::text AND OLD.status='BREACH_PROCESSING'
       AND source->>'sourceType' IN ('TRADE_SETTLEMENT','CHALLENGE_BREACH_FINALIZATION','COMPETITION_BREACH_FINALIZATION') THEN
      NULL; -- Restricted terminal reduction has already durably invalidated any unproven interval.
    ELSE
      PERFORM public.assert_account_day_write(OLD.id,NULL,COALESCE(source->>'sourceType' IN ('FUNDED_PAYOUT','ADMIN_BALANCE_ADJUSTMENT'),false));
    END IF;
    -- Preserve the purchased midnight baseline. Existing capital commands may
    -- settle, but no intraday cash-flow adjustment policy is invented here.
    -- Their SAME transaction durably blocks trading, before any risk evaluation.
    IF source->>'sourceType' IN ('FUNDED_PAYOUT','ADMIN_BALANCE_ADJUSTMENT') THEN
      UPDATE public.account_day_authorities SET status='BLOCKED',
        blocked_reason='CAPITAL_MOVEMENT_POLICY_UNRESOLVED',updated_at=public.pipzora_risk_now(),
        diagnostic=diagnostic || jsonb_build_object('sourceType',source->>'sourceType','sourceEventId',source->>'sourceEventId',
          'capitalPolicyUnresolved',true,'action','Supply an approved capital-movement risk contract; verified midnight capture alone does not resolve this policy')
      WHERE trading_account_id=OLD.id;
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER trading_accounts_00_day_balance BEFORE UPDATE ON public.trading_accounts
FOR EACH ROW EXECUTE FUNCTION public.guard_account_day_balance();
--> statement-breakpoint
CREATE FUNCTION public.guard_account_day_exposure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE account_id uuid;
BEGIN
  account_id := CASE WHEN TG_OP='DELETE' THEN OLD.trading_account_id ELSE NEW.trading_account_id END;
  -- Preserve native NOT NULL/FK diagnostics without granting a missing account authority.
  IF account_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.trading_accounts WHERE id=account_id) THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_OP='UPDATE' AND NEW.trading_account_id IS DISTINCT FROM OLD.trading_account_id THEN
    RAISE EXCEPTION 'Exposure account identity is immutable' USING ERRCODE='23514';
  END IF;
  IF current_setting('pipzora.terminal_reduction_account',true)=account_id::text
     AND EXISTS (SELECT 1 FROM public.trading_accounts WHERE id=account_id AND status='BREACH_PROCESSING') THEN
    IF TG_TABLE_NAME='positions' THEN
      IF TG_OP<>'UPDATE' OR NEW.open_volume>OLD.open_volume OR NEW.status NOT IN ('OPEN','CLOSING','CLOSED')
         OR NEW.symbol<>OLD.symbol OR NEW.side<>OLD.side OR NEW.entry_price<>OLD.entry_price
         OR NEW.initial_volume<>OLD.initial_volume OR NEW.stop_loss IS DISTINCT FROM OLD.stop_loss
         OR NEW.take_profit IS DISTINCT FROM OLD.take_profit THEN RAISE EXCEPTION 'TERMINAL_REDUCTION_ONLY' USING ERRCODE='23514'; END IF;
    ELSIF TG_TABLE_NAME='orders' THEN
      IF TG_OP<>'UPDATE' OR NEW.status NOT IN ('CANCELLED','REJECTED') OR OLD.status NOT IN ('PENDING','ACCEPTED','TRIGGERED') THEN
        RAISE EXCEPTION 'TERMINAL_REDUCTION_ONLY' USING ERRCODE='23514'; END IF;
    ELSE
      IF TG_OP<>'INSERT' OR NEW.execution_type NOT IN ('CLOSE','PARTIAL_CLOSE','STOP_LOSS','TAKE_PROFIT','LIQUIDATION')
         OR (NEW.executed_at AT TIME ZONE 'UTC')::date<>(public.pipzora_risk_now() AT TIME ZONE 'UTC')::date THEN
        RAISE EXCEPTION 'TERMINAL_REDUCTION_ONLY' USING ERRCODE='23514'; END IF;
    END IF;
  ELSE
    PERFORM public.assert_account_day_write(account_id);
  END IF;
  UPDATE public.account_day_authorities SET exposure_version=exposure_version+1,updated_at=public.pipzora_risk_now()
    WHERE trading_account_id=account_id;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
--> statement-breakpoint
CREATE TRIGGER positions_day_fence BEFORE INSERT OR UPDATE OR DELETE ON public.positions
FOR EACH ROW EXECUTE FUNCTION public.guard_account_day_exposure();
--> statement-breakpoint
CREATE TRIGGER orders_day_fence BEFORE INSERT OR UPDATE OR DELETE ON public.orders
FOR EACH ROW EXECUTE FUNCTION public.guard_account_day_exposure();
--> statement-breakpoint
-- Execution evidence cannot be committed through an independent service behind the fence.
CREATE TRIGGER executions_day_fence BEFORE INSERT OR UPDATE OR DELETE ON public.trade_executions
FOR EACH ROW EXECUTE FUNCTION public.guard_account_day_exposure();
--> statement-breakpoint
CREATE FUNCTION public.freeze_account_day(account_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; t public.trading_accounts;
  observed timestamptz; boundary timestamptz; exposure jsonb; fence uuid;
BEGIN
  SELECT * INTO t FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
  observed := public.pipzora_risk_now();
  boundary := (((observed AT TIME ZONE 'UTC')::date+1)::timestamp AT TIME ZONE 'UTC');
  IF a.fence_id IS NOT NULL AND a.status IN ('FROZEN','BLOCKED') THEN RETURN a.fence_id; END IF;
  IF a.effective_day IS DISTINCT FROM (observed AT TIME ZONE 'UTC')::date THEN
    UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason='MISSING_PREMIDNIGHT_FENCE',
      diagnostic=diagnostic || jsonb_build_object('action','No committed pre-boundary witness; journal timestamps cannot recover this interval'),updated_at=observed
      WHERE trading_account_id=account_id;
    RETURN NULL;
  END IF;
  IF observed < boundary-interval '120 seconds' THEN RETURN NULL; END IF;
  SELECT jsonb_build_object('positions',COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id',p.id,'symbol',p.symbol,'side',p.side,'openVolume',p.open_volume::text,
      'entryPrice',p.entry_price::text,'status',p.status,'version',p.version::text,
      'requiredMargin',e.required_margin::text,'openingExecutionCount',e.opening_count) ORDER BY p.id)
    FROM public.positions p LEFT JOIN LATERAL (
      SELECT min(required_margin) AS required_margin,count(*) AS opening_count FROM public.trade_executions
      WHERE position_id=p.id AND trading_account_id=p.trading_account_id AND execution_type='OPEN'
    ) e ON true WHERE p.trading_account_id=account_id AND p.status IN ('OPEN','CLOSING')),'[]'::jsonb),
    'orders',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'status',status,'version',version::text) ORDER BY id)
      FROM public.orders WHERE trading_account_id=account_id AND status IN ('PENDING','ACCEPTED','TRIGGERED')),'[]'::jsonb)) INTO exposure;
  fence := gen_random_uuid();
  UPDATE public.account_day_authorities SET status='FROZEN',fence_id=fence,fence_boundary=boundary,
    fence_transaction=pg_current_xact_id()::text,witnessed_at=NULL,witness_transaction=NULL,
    frozen_balance_version=t.balance_version,frozen_exposure_version=a.exposure_version,
    frozen_balance=t.balance,frozen_exposure=exposure,frozen_rules=public.account_day_rules(account_id),
    blocked_reason=NULL,updated_at=observed WHERE trading_account_id=account_id;
  RETURN fence;
END $$;
--> statement-breakpoint
-- MUST execute in a transaction distinct from freeze_account_day. Seeing a row
-- with a different creating XID proves committed visibility, not a claimed commit timestamp.
CREATE FUNCTION public.witness_account_day_fence(account_id uuid, expected_fence uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; observed timestamptz;
BEGIN
  PERFORM id FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
  observed := public.pipzora_risk_now();
  IF a.fence_id IS DISTINCT FROM expected_fence THEN RAISE EXCEPTION 'FENCE_REPLAY_CONFLICT'; END IF;
  IF a.witnessed_at IS NOT NULL THEN RETURN true; END IF;
  IF a.fence_transaction=pg_current_xact_id()::text THEN RAISE EXCEPTION 'FENCE_COMMIT_NOT_OBSERVED'; END IF;
  IF observed >= a.fence_boundary THEN
    UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason='FENCE_NOT_WITNESSED_BEFORE_BOUNDARY',
      diagnostic=diagnostic || jsonb_build_object('action','Freeze commitment before midnight is unproven; retain containment'),updated_at=observed
      WHERE trading_account_id=account_id;
    RETURN false;
  END IF;
  UPDATE public.account_day_authorities SET witnessed_at=observed,witness_transaction=pg_current_xact_id()::text,
    updated_at=observed WHERE trading_account_id=account_id;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.capture_account_day_boundary(account_id uuid, target_day date) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; t public.trading_accounts; capture_id uuid;
  boundary timestamptz := target_day::timestamp AT TIME ZONE 'UTC'; observed timestamptz;
BEGIN
  SELECT * INTO t FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
  observed := public.pipzora_risk_now();
  SELECT id INTO capture_id FROM public.risk_boundary_captures WHERE trading_account_id=account_id AND trading_day=target_day;
  IF capture_id IS NOT NULL THEN RETURN capture_id; END IF;
  IF observed < boundary THEN RAISE EXCEPTION 'BOUNDARY_NOT_REACHED'; END IF;
  IF a.fence_id IS NULL OR a.witnessed_at IS NULL OR a.fence_boundary>boundary
     OR a.status NOT IN ('FROZEN','BLOCKED') OR t.balance_version IS DISTINCT FROM a.frozen_balance_version
     OR a.exposure_version IS DISTINCT FROM a.frozen_exposure_version OR t.balance IS DISTINCT FROM a.frozen_balance
     OR NOT public.trading_balance_history_complete(account_id) THEN
    UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason='BOUNDARY_EVIDENCE_UNPROVEN',
      diagnostic=diagnostic || jsonb_build_object('day',target_day,'action','Restore trustworthy committed fence, balance and exposure evidence; no numeric fallback'),updated_at=observed
      WHERE trading_account_id=account_id;
    RETURN NULL;
  END IF;
  IF public.account_day_rules(account_id) IS DISTINCT FROM a.frozen_rules THEN
    UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason='BOUNDARY_RULE_SNAPSHOT_CONFLICT',updated_at=observed
      WHERE trading_account_id=account_id; RETURN NULL;
  END IF;
  capture_id := gen_random_uuid();
  INSERT INTO public.risk_boundary_captures
    (id,trading_account_id,trading_day,boundary_at,fence_id,witnessed_at,fence_transaction,witness_transaction,
     balance_version,exposure_version,closed_balance,exposure,rules,captured_at)
  VALUES (capture_id,account_id,target_day,boundary,a.fence_id,a.witnessed_at,a.fence_transaction,a.witness_transaction,
          a.frozen_balance_version,a.frozen_exposure_version,a.frozen_balance,a.frozen_exposure,a.frozen_rules,observed);
  RETURN capture_id;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.guard_daily_risk_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; capture public.risk_boundary_captures; rule jsonb; pct numeric;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD.provenance <> 'LEGACY_UNVERIFIED' THEN RAISE EXCEPTION 'Verified daily risk evidence is immutable' USING ERRCODE='23514'; END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  END IF;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=NEW.trading_account_id;
  rule := public.account_day_rules(NEW.trading_account_id);
  IF NEW.provenance='LEGACY_UNVERIFIED' AND NEW.reference_source='STARTING_BALANCE'
     AND NEW.broker_trading_day=a.starting_day AND NEW.reference_balance=a.provisioning_balance
     AND NEW.reference_equity=a.provisioning_balance AND NEW.daily_reference=a.provisioning_balance
     AND EXISTS (SELECT 1 FROM public.balance_mutations WHERE trading_account_id=NEW.trading_account_id
                 AND balance_version=0 AND source_type='INITIAL_ACCOUNT' AND after_balance=a.provisioning_balance)
     AND rule->>'dailyLossPercent' IS NOT NULL
     AND NEW.rule_snapshot_version=(rule->>'ruleSnapshotVersion')::int
     AND NEW.daily_floor=round(NEW.daily_reference*(1-(rule->>'dailyLossPercent')::numeric/100),8) THEN
    NEW.provenance := 'PROVISIONING_VERIFIED'; NEW.balance_version := 0; NEW.equity_evidence := 'VERIFIED_FLAT';
  END IF;
  IF NEW.provenance='PROVISIONING_VERIFIED' THEN
    IF NEW.broker_trading_day IS DISTINCT FROM a.starting_day OR NEW.balance_version<>0
       OR NEW.reference_source<>'STARTING_BALANCE' OR NEW.reference_balance IS DISTINCT FROM a.provisioning_balance
       OR NEW.daily_reference IS DISTINCT FROM a.provisioning_balance
       OR NEW.reference_equity IS DISTINCT FROM a.provisioning_balance
       OR NEW.rule_snapshot_version IS DISTINCT FROM (a.diagnostic->>'provisioningRuleSnapshotVersion')::int
       OR NOT EXISTS (SELECT 1 FROM public.balance_mutations WHERE trading_account_id=NEW.trading_account_id
         AND balance_version=0 AND source_type='INITIAL_ACCOUNT' AND after_balance=a.provisioning_balance)
       OR (a.diagnostic->'provisioningRules'->>'dailyLossPercent') IS NULL
       OR NEW.daily_floor IS DISTINCT FROM round(a.provisioning_balance*(1-(a.diagnostic->'provisioningRules'->>'dailyLossPercent')::numeric/100),8)
       THEN RAISE EXCEPTION 'PROVISIONING_EVIDENCE_CONFLICT'; END IF;
  ELSIF NEW.provenance='UTC_FENCE_VERIFIED' THEN
    SELECT * INTO capture FROM public.risk_boundary_captures WHERE id=NEW.boundary_capture_id;
    IF capture.id IS NULL OR capture.trading_account_id<>NEW.trading_account_id OR capture.trading_day<>NEW.broker_trading_day
       OR capture.balance_version<>NEW.balance_version OR capture.closed_balance<>NEW.reference_balance
       OR NEW.daily_reference<>capture.closed_balance OR NEW.reference_source<>'EOD_MAX'
       OR NEW.rule_snapshot_version<>(capture.rules->>'ruleSnapshotVersion')::int THEN RAISE EXCEPTION 'BOUNDARY_DAILY_EVIDENCE_CONFLICT'; END IF;
    pct := (capture.rules->>'dailyLossPercent')::numeric;
    IF pct IS NULL OR pct<=0 OR pct>100 OR NEW.daily_floor<>round(capture.closed_balance*(1-pct/100),8) THEN RAISE EXCEPTION 'BOUNDARY_RULE_PERCENT_INVALID'; END IF;
    IF NEW.equity_evidence='VERIFIED_FLAT' AND jsonb_array_length(capture.exposure->'positions')<>0 THEN RAISE EXCEPTION 'BOUNDARY_NOT_FLAT'; END IF;
    IF NEW.equity_evidence='VERIFIED_MARKET' AND (jsonb_array_length(capture.exposure->'positions')=0
       OR jsonb_typeof(NEW.quote_evidence)<>'array' OR jsonb_array_length(NEW.quote_evidence)=0
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.quote_evidence) q WHERE NOT EXISTS (
         SELECT 1 FROM public.risk_boundary_quotes durable WHERE durable.id=(q->>'id')::uuid
         AND durable.boundary_at=capture.boundary_at AND durable.symbol=q->>'symbol'
         AND durable.bid=(q->>'bid')::numeric AND durable.ask=(q->>'ask')::numeric AND NOT durable.conflicted))) THEN RAISE EXCEPTION 'BOUNDARY_QUOTES_UNPROVEN'; END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER daily_risk_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON public.daily_risk_states
FOR EACH ROW EXECUTE FUNCTION public.guard_daily_risk_evidence();
--> statement-breakpoint
CREATE FUNCTION public.account_day_history_issue(account_id uuid, target_day date) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; missing date; purpose_name text;
BEGIN
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id;
  IF a.starting_day IS NULL THEN RETURN jsonb_build_object('reason','LEGACY_BOUNDARY_HISTORY_UNPROVEN','day',target_day); END IF;
  SELECT purpose INTO purpose_name FROM public.trading_accounts WHERE id=account_id;
  IF purpose_name='COMPETITION' THEN
    -- Competition's own daily reference/calendar remains independent. Its
    -- physical write authority still requires every elapsed UTC cutover.
    SELECT d::date INTO missing FROM generate_series((a.starting_day+1)::timestamp,target_day::timestamp,interval '1 day') d
      WHERE NOT EXISTS(SELECT 1 FROM public.risk_boundary_captures b
        WHERE b.trading_account_id=account_id AND b.trading_day=d::date)
      ORDER BY d LIMIT 1;
    IF missing IS NOT NULL THEN RETURN jsonb_build_object('reason','PHYSICAL_BOUNDARY_HISTORY_GAP','day',missing); END IF;
    IF a.status<>'OPEN' OR a.effective_day IS DISTINCT FROM target_day THEN
      RETURN jsonb_build_object('reason',COALESCE(a.blocked_reason,'ACCOUNT_DAY_FROZEN'),'day',target_day);
    END IF;
    RETURN NULL;
  END IF;
  SELECT d::date INTO missing FROM generate_series(a.starting_day::timestamp,target_day::timestamp,interval '1 day') d
    WHERE NOT EXISTS (SELECT 1 FROM public.daily_risk_states s WHERE s.trading_account_id=account_id
      AND s.broker_trading_day=d::date AND ((d::date=a.starting_day AND s.provenance='PROVISIONING_VERIFIED')
        OR (d::date>a.starting_day AND s.provenance='UTC_FENCE_VERIFIED')))
    ORDER BY d LIMIT 1;
  IF missing IS NOT NULL THEN RETURN jsonb_build_object('reason','DAILY_RISK_HISTORY_GAP','day',missing); END IF;
  IF EXISTS(SELECT 1 FROM public.daily_risk_states s CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.quote_evidence,'[]')) q
    JOIN public.risk_boundary_quotes quote ON quote.id=(q->>'id')::uuid
    WHERE s.trading_account_id=account_id AND s.provenance='UTC_FENCE_VERIFIED' AND quote.conflicted) THEN
    RETURN jsonb_build_object('reason','BOUNDARY_QUOTE_CONFLICT','day',target_day);
  END IF;
  IF a.status<>'OPEN' OR a.effective_day IS DISTINCT FROM target_day THEN
    RETURN jsonb_build_object('reason',COALESCE(a.blocked_reason,'ACCOUNT_DAY_FROZEN'),'day',target_day);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.guard_immutable_boundary_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_TABLE_NAME='risk_boundary_quotes' AND TG_OP='UPDATE' THEN
    IF NEW.conflicted AND NOT OLD.conflicted AND (to_jsonb(NEW)-'conflicted')=(to_jsonb(OLD)-'conflicted') THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Boundary evidence is immutable' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER risk_boundary_captures_immutable BEFORE UPDATE OR DELETE ON public.risk_boundary_captures
FOR EACH ROW EXECUTE FUNCTION public.guard_immutable_boundary_evidence();
--> statement-breakpoint
CREATE TRIGGER risk_boundary_quotes_immutable BEFORE UPDATE OR DELETE ON public.risk_boundary_quotes
FOR EACH ROW EXECUTE FUNCTION public.guard_immutable_boundary_evidence();
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.account_day_authorities, public.risk_boundary_captures, public.risk_boundary_quotes FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.begin_account_terminal_reduction(account_id uuid, effect_at timestamptz DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t public.trading_accounts; a public.account_day_authorities; observed timestamptz := public.pipzora_risk_now();
BEGIN
  SELECT * INTO t FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
  IF t.status IS DISTINCT FROM 'BREACH_PROCESSING' THEN RAISE EXCEPTION 'TERMINAL_REDUCTION_ACCOUNT_REQUIRED' USING ERRCODE='23514'; END IF;
  IF effect_at IS NOT NULL AND (effect_at AT TIME ZONE 'UTC')::date<>(observed AT TIME ZONE 'UTC')::date THEN
    RAISE EXCEPTION 'EXECUTION_DAY_CONFLICT' USING ERRCODE='23514';
  END IF;
  IF a.status<>'OPEN' OR a.effective_day IS DISTINCT FROM (observed AT TIME ZONE 'UTC')::date
     OR observed>=(((observed AT TIME ZONE 'UTC')::date+1)::timestamp AT TIME ZONE 'UTC')-interval '120 seconds' THEN
    UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason='HISTORY_UNPROVEN_TERMINAL_REDUCTION',
      diagnostic=diagnostic || jsonb_build_object('permanent',true,'action','Terminal liquidation is permitted; general trading and historical recovery remain blocked'),
      updated_at=observed WHERE trading_account_id=account_id;
  END IF;
  PERFORM set_config('pipzora.terminal_reduction_account',account_id::text,true);
END $$;
--> statement-breakpoint
CREATE FUNCTION public.block_account_day(account_id uuid, reason text, target_day date, detail jsonb DEFAULT '{}') RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM id FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason=reason,
    diagnostic=diagnostic || jsonb_build_object('day',target_day,'action','Supply the missing authoritative evidence or retain containment') || detail,
    updated_at=public.pipzora_risk_now() WHERE trading_account_id=account_id;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.release_account_day(account_id uuid, expected_fence uuid, target_day date) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE a public.account_day_authorities; t public.trading_accounts; issue jsonb; observed timestamptz;
BEGIN
  SELECT * INTO t FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
  observed:=public.pipzora_risk_now();
  IF a.status='OPEN' AND a.effective_day=target_day THEN RETURN true; END IF;
  IF a.diagnostic->>'permanent'='true' OR a.fence_id IS DISTINCT FROM expected_fence
    OR (observed AT TIME ZONE 'UTC')::date<>target_day
    OR observed>=( (target_day+1)::timestamp AT TIME ZONE 'UTC')-interval '120 seconds'
    OR a.frozen_balance_version IS DISTINCT FROM t.balance_version OR a.frozen_exposure_version IS DISTINCT FROM a.exposure_version THEN RETURN false; END IF;
  IF public.account_day_rules(account_id) IS DISTINCT FROM a.frozen_rules THEN
    PERFORM public.block_account_day(account_id,'BOUNDARY_RULE_SNAPSHOT_CONFLICT',target_day);RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM generate_series((a.effective_day+1)::timestamp,target_day::timestamp,interval '1 day') d
    WHERE NOT EXISTS(SELECT 1 FROM public.risk_boundary_captures b WHERE b.trading_account_id=account_id
      AND b.trading_day=d::date AND b.fence_id=expected_fence)) THEN RETURN false; END IF;
  UPDATE public.account_day_authorities SET effective_day=target_day,status='OPEN',blocked_reason=NULL
    WHERE trading_account_id=account_id;
  issue:=public.account_day_history_issue(account_id,target_day);
  IF issue IS NOT NULL THEN
    PERFORM public.block_account_day(account_id,'DAILY_RISK_HISTORY_GAP',target_day,issue);RETURN false;
  END IF;
  UPDATE public.account_day_authorities SET fence_id=NULL,fence_boundary=NULL,fence_transaction=NULL,
    witnessed_at=NULL,witness_transaction=NULL,frozen_balance_version=NULL,frozen_exposure_version=NULL,
    frozen_balance=NULL,frozen_exposure=NULL,frozen_rules=NULL,updated_at=observed WHERE trading_account_id=account_id;
  IF a.diagnostic->>'capitalPolicyUnresolved'='true' THEN
    PERFORM public.block_account_day(account_id,'CAPITAL_MOVEMENT_POLICY_UNRESOLVED',target_day,
      jsonb_build_object('capitalPolicyUnresolved',true,'action','Midnight evidence is verified; an approved capital-movement risk contract is still required'));
    RETURN false;
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
CREATE FUNCTION public.record_risk_boundary_quote(boundary timestamptz,symbol_name text,bid_value numeric,ask_value numeric,
  provider_name text,feed_id text,received timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE quote public.risk_boundary_quotes; affected_id uuid;
BEGIN
  INSERT INTO public.risk_boundary_quotes(id,boundary_at,symbol,bid,ask,provider,feed_instance_id,provider_timestamp,received_at,accepted_at)
    VALUES(gen_random_uuid(),boundary,symbol_name,bid_value,ask_value,provider_name,feed_id,boundary,received,public.pipzora_risk_now())
    ON CONFLICT(boundary_at,symbol) DO NOTHING;
  SELECT * INTO quote FROM public.risk_boundary_quotes WHERE boundary_at=boundary AND symbol=symbol_name FOR UPDATE;
  IF quote.bid<>bid_value OR quote.ask<>ask_value OR quote.provider<>provider_name THEN
    UPDATE public.risk_boundary_quotes SET conflicted=true WHERE id=quote.id AND NOT conflicted;
    FOR affected_id IN SELECT t.id FROM public.trading_accounts t JOIN public.account_day_authorities a ON a.trading_account_id=t.id
        WHERE t.status IN ('ACTIVE','LOCKED','BREACH_PROCESSING') AND (
          (a.fence_boundary=boundary AND jsonb_array_length(a.frozen_exposure->'positions')>0) OR EXISTS (
            SELECT 1 FROM public.daily_risk_states s WHERE s.trading_account_id=t.id AND s.quote_evidence @> jsonb_build_array(jsonb_build_object('id',quote.id::text))))
        ORDER BY t.id LOOP
      PERFORM public.block_account_day(affected_id,'BOUNDARY_QUOTE_CONFLICT',(boundary AT TIME ZONE 'UTC')::date,
        jsonb_build_object('permanent',true,'quoteId',quote.id,'symbol',symbol_name));
    END LOOP;
    RETURN jsonb_build_object('id',quote.id,'conflicted',true);
  END IF;
  RETURN jsonb_build_object('id',quote.id,'conflicted',quote.conflicted);
END $$;
--> statement-breakpoint
-- Grant only the necessary entry points to reviewed non-owner runtime roles at
-- deployment. Table owners/DDL administrators are outside this enforcement boundary.
REVOKE EXECUTE ON FUNCTION public.assert_account_day_write(uuid,timestamptz,boolean),
  public.freeze_account_day(uuid), public.witness_account_day_fence(uuid,uuid),
  public.capture_account_day_boundary(uuid,date), public.begin_account_terminal_reduction(uuid,timestamptz),
  public.block_account_day(uuid,text,date,jsonb), public.release_account_day(uuid,uuid,date),
  public.record_risk_boundary_quote(timestamptz,text,numeric,numeric,text,text,timestamptz) FROM PUBLIC;
