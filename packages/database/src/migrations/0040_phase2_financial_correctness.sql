-- Phase 2 financial policy adoption. Run under the migrator's serialized transaction.
-- Preserve all purchased rule snapshots, executions, balances and historical daily/capture evidence.
LOCK TABLE public.trading_accounts,public.funded_accounts,public.funded_account_instances IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE "funded_risk_policy_adoptions" (
	"trading_account_id" uuid PRIMARY KEY NOT NULL,
	"funded_account_id" uuid,
	"policy_version" text NOT NULL,
	"original_funded_size" numeric(24, 8),
	"fixed_floor" numeric(24, 8),
	"previous_rule_snapshot" jsonb NOT NULL,
	"previous_rule_snapshot_version" integer NOT NULL,
	"previous_drawdown" jsonb,
	"disposition" text NOT NULL,
	"reason" text,
	"adopted_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "funded_risk_policy_adoptions_policy_check" CHECK ("funded_risk_policy_adoptions"."policy_version"='FUNDED_STATIC_ONLY_2026_10'),
	CONSTRAINT "funded_risk_policy_adoptions_disposition_check" CHECK ("funded_risk_policy_adoptions"."disposition" IN ('ADOPTED','QUARANTINED')),
	CONSTRAINT "funded_risk_policy_adoptions_evidence_check" CHECK (("funded_risk_policy_adoptions"."disposition"='ADOPTED' AND "funded_risk_policy_adoptions"."original_funded_size" IS NOT NULL AND "funded_risk_policy_adoptions"."fixed_floor" IS NOT NULL AND "funded_risk_policy_adoptions"."original_funded_size">0 AND "funded_risk_policy_adoptions"."original_funded_size"<>'NaN'::numeric AND "funded_risk_policy_adoptions"."fixed_floor"=round("funded_risk_policy_adoptions"."original_funded_size"*0.98,8) AND "funded_risk_policy_adoptions"."reason" IS NULL) OR ("funded_risk_policy_adoptions"."disposition"='QUARANTINED' AND "funded_risk_policy_adoptions"."reason" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "risk_boundary_quotes" DROP CONSTRAINT "risk_boundary_quotes_boundary_symbol_unique";--> statement-breakpoint
ALTER TABLE "risk_boundary_quotes" DROP CONSTRAINT "risk_boundary_quotes_exact_check";--> statement-breakpoint
ALTER TABLE "funded_risk_policy_adoptions" ADD CONSTRAINT "funded_risk_policy_adoptions_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_risk_policy_adoptions" ADD CONSTRAINT "funded_risk_policy_adoptions_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_boundary_quotes" ADD CONSTRAINT "risk_boundary_quotes_boundary_symbol_timestamp_unique" UNIQUE("boundary_at","symbol","provider_timestamp");--> statement-breakpoint
ALTER TABLE "risk_boundary_quotes" ADD CONSTRAINT "risk_boundary_quotes_window_check" CHECK ("risk_boundary_quotes"."provider_timestamp" BETWEEN "risk_boundary_quotes"."boundary_at"-interval '30 seconds' AND "risk_boundary_quotes"."boundary_at" AND "risk_boundary_quotes"."boundary_at" = date_trunc('day', "risk_boundary_quotes"."boundary_at" AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AND "risk_boundary_quotes"."bid" <> 'NaN'::numeric AND "risk_boundary_quotes"."ask" <> 'NaN'::numeric AND "risk_boundary_quotes"."bid" > 0 AND "risk_boundary_quotes"."ask" >= "risk_boundary_quotes"."bid" AND "risk_boundary_quotes"."accepted_at" >= "risk_boundary_quotes"."provider_timestamp" AND "risk_boundary_quotes"."received_at" >= "risk_boundary_quotes"."provider_timestamp" AND "risk_boundary_quotes"."received_at" <= "risk_boundary_quotes"."accepted_at");
--> statement-breakpoint
CREATE TRIGGER funded_risk_policy_adoptions_immutable BEFORE UPDATE OR DELETE
ON public.funded_risk_policy_adoptions FOR EACH ROW
EXECUTE FUNCTION public.guard_immutable_boundary_evidence();
--> statement-breakpoint
REVOKE UPDATE,DELETE,TRUNCATE ON public.funded_risk_policy_adoptions FROM PUBLIC;
--> statement-breakpoint
INSERT INTO public.funded_risk_policy_adoptions
 (trading_account_id,funded_account_id,policy_version,original_funded_size,fixed_floor,
  previous_rule_snapshot,previous_rule_snapshot_version,previous_drawdown,disposition,reason)
SELECT t.id,f.id,'FUNDED_STATIC_ONLY_2026_10',f.original_funded_size,
  round(f.original_funded_size*0.98,8),t.rule_snapshot,t.rule_snapshot_version,to_jsonb(d),
  CASE WHEN f.id IS NOT NULL AND f.original_funded_size>0 AND f.original_funded_size<>'NaN'::numeric
    AND t.starting_balance=f.original_funded_size AND d.drawdown_type='STATIC'
    AND d.highest_balance IS NULL AND d.rule_percent=2
    THEN 'ADOPTED' ELSE 'QUARANTINED' END,
  CASE WHEN f.id IS NOT NULL AND f.original_funded_size>0 AND f.original_funded_size<>'NaN'::numeric
    AND t.starting_balance=f.original_funded_size AND d.drawdown_type='STATIC'
    AND d.highest_balance IS NULL AND d.rule_percent=2
    THEN NULL ELSE 'FUNDED_ORIGINAL_PRINCIPAL_UNPROVEN' END
FROM public.trading_accounts t
LEFT JOIN public.funded_account_instances i ON i.trading_account_id=t.id
LEFT JOIN public.funded_accounts f ON f.id=i.funded_account_id
LEFT JOIN public.drawdown_states d ON d.trading_account_id=t.id
WHERE t.purpose='FUNDED';
--> statement-breakpoint
-- Only mutable current risk state is reconciled. The exact superseded state is
-- retained above, including legacy scaled floors and optional daily snapshots.
UPDATE public.drawdown_states d
SET reference_balance=a.original_funded_size,current_floor=a.fixed_floor,
  updated_at=clock_timestamp(),version=d.version+1
FROM public.funded_risk_policy_adoptions a
JOIN public.funded_account_instances i ON i.trading_account_id=a.trading_account_id
JOIN public.trading_accounts t ON t.id=a.trading_account_id
WHERE d.trading_account_id=a.trading_account_id AND a.disposition='ADOPTED'
  AND i.status='ACTIVE' AND i.ended_at IS NULL
  AND t.status NOT IN ('FAILED','CLOSED')
  AND (d.reference_balance IS DISTINCT FROM a.original_funded_size
    OR d.current_floor IS DISTINCT FROM a.fixed_floor);
--> statement-breakpoint
UPDATE public.account_day_authorities day
SET status='BLOCKED',blocked_reason='FUNDED_ORIGINAL_PRINCIPAL_UNPROVEN',
  diagnostic=day.diagnostic || jsonb_build_object('permanent',true,
    'fundedStaticPolicy','FUNDED_STATIC_ONLY_2026_10',
    'action','Reconcile original funded principal against immutable evidence before reopening'),
  updated_at=clock_timestamp()
FROM public.funded_risk_policy_adoptions a
WHERE a.trading_account_id=day.trading_account_id AND a.disposition='QUARANTINED';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.account_day_rules(account_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('purpose',t.purpose,'ruleSnapshotVersion',COALESCE(v.rule_version,t.rule_snapshot_version),
           'dailyLossPercent',CASE WHEN t.purpose='FUNDED' THEN NULL ELSE COALESCE(v.daily_loss_percent::text,t.rule_snapshot->>'dailyLossPercent') END,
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
CREATE OR REPLACE FUNCTION public.account_day_history_issue(account_id uuid, target_day date) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE a public.account_day_authorities; missing date; purpose_name text;
BEGIN
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id;
  IF a.starting_day IS NULL THEN RETURN jsonb_build_object('reason','LEGACY_BOUNDARY_HISTORY_UNPROVEN','day',target_day); END IF;
  SELECT purpose INTO purpose_name FROM public.trading_accounts WHERE id=account_id;
  IF purpose_name IN ('COMPETITION','FUNDED') THEN
    -- Competition retains its own daily calendar. Funded has no daily-loss
    -- contract. Both still require physical write/exposure boundary continuity.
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
-- Only funded capital movements have an approved static-only risk policy.
-- No midnight reference, original principal or fixed maximum floor is rebased.
CREATE OR REPLACE FUNCTION public.guard_account_day_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE source jsonb;
BEGIN
  IF NEW.balance IS DISTINCT FROM OLD.balance THEN
    source := NULLIF(current_setting('pipzora.balance_mutation_source',true),'')::jsonb;
    IF source IS NULL THEN RAISE EXCEPTION 'Balance change requires an account-bound business source' USING ERRCODE='23514'; END IF;
    IF current_setting('pipzora.terminal_reduction_account',true)=OLD.id::text AND OLD.status='BREACH_PROCESSING'
       AND source->>'sourceType' IN ('TRADE_SETTLEMENT','CHALLENGE_BREACH_FINALIZATION','COMPETITION_BREACH_FINALIZATION') THEN
      NULL;
    ELSE
      PERFORM public.assert_account_day_write(OLD.id,NULL,OLD.purpose<>'FUNDED' AND COALESCE(source->>'sourceType' IN ('ADMIN_BALANCE_ADJUSTMENT','FUNDED_PAYOUT'),false));
    END IF;
    IF source->>'sourceType' IN ('FUNDED_PAYOUT','ADMIN_BALANCE_ADJUSTMENT') THEN
      IF OLD.purpose='FUNDED' THEN
        IF NEW.equity_snapshot IS DISTINCT FROM NEW.balance OR NEW.floating_pnl_snapshot<>0 OR NEW.used_margin_snapshot<>0
           OR NEW.balance<=round(OLD.starting_balance*0.98,8)
           OR EXISTS(SELECT 1 FROM public.positions WHERE trading_account_id=OLD.id AND status IN ('OPEN','CLOSING'))
           OR EXISTS(SELECT 1 FROM public.orders WHERE trading_account_id=OLD.id AND status IN ('PENDING','ACCEPTED','TRIGGERED')) THEN
          RAISE EXCEPTION 'FUNDED_CAPITAL_STATIC_FLOOR_OR_FLATNESS_UNPROVEN' USING ERRCODE='23514';
        END IF;
        IF source->>'sourceType'='FUNDED_PAYOUT' AND NEW.balance<OLD.starting_balance THEN
          RAISE EXCEPTION 'PAYOUT_PRINCIPAL_PROTECTED' USING ERRCODE='23514';
        END IF;
      ELSE
        -- Historical direct writers remain contained. Public admin commands reject
        -- these purposes before writing, because no loss-offset economics is approved.
        UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason='CAPITAL_MOVEMENT_POLICY_UNRESOLVED',
          updated_at=public.pipzora_risk_now(),diagnostic=diagnostic || jsonb_build_object('sourceType',source->>'sourceType',
            'sourceEventId',source->>'sourceEventId','capitalPolicyUnresolved',true)
          WHERE trading_account_id=OLD.id;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.guard_funded_principal() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_TABLE_NAME='funded_accounts' THEN
    IF NEW.original_funded_size IS DISTINCT FROM OLD.original_funded_size THEN
      RAISE EXCEPTION 'Original funded principal is immutable' USING ERRCODE='23514';
    END IF;
  ELSIF OLD.purpose='FUNDED' AND (NEW.starting_balance IS DISTINCT FROM OLD.starting_balance OR NEW.purpose IS DISTINCT FROM OLD.purpose) THEN
    RAISE EXCEPTION 'Original funded starting balance is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER funded_accounts_original_principal_immutable BEFORE UPDATE ON public.funded_accounts
FOR EACH ROW EXECUTE FUNCTION public.guard_funded_principal();
--> statement-breakpoint
CREATE TRIGGER trading_accounts_funded_principal_immutable BEFORE UPDATE ON public.trading_accounts
FOR EACH ROW EXECUTE FUNCTION public.guard_funded_principal();
--> statement-breakpoint
-- Deferred validation lets the existing atomic writers insert the POSTED header
-- before its entries. Applied history is neither rewritten nor retroactively declared balanced.
CREATE FUNCTION public.assert_capital_ledger_balanced() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE ledger_id uuid; ledger public.ledger_transactions;
BEGIN
  IF TG_TABLE_NAME='ledger_transactions' THEN ledger_id:=NEW.id; ELSE ledger_id:=NEW.ledger_transaction_id; END IF;
  SELECT * INTO ledger FROM public.ledger_transactions WHERE id=ledger_id;
  IF ledger.id IS NULL OR ledger.transaction_type NOT IN ('PAYOUT_DEBIT','ADMIN_FORCE_BALANCE_ADJUSTMENT') OR ledger.status<>'POSTED' THEN RETURN NULL; END IF;
  IF (SELECT count(*) FROM public.ledger_entries WHERE ledger_transaction_id=ledger_id)<2
     OR EXISTS(SELECT 1 FROM public.ledger_entries WHERE ledger_transaction_id=ledger_id
               AND (amount='NaN'::numeric OR amount<=0))
     OR EXISTS(SELECT currency FROM public.ledger_entries WHERE ledger_transaction_id=ledger_id GROUP BY currency
               HAVING sum(CASE direction WHEN 'DEBIT' THEN amount ELSE -amount END)<>0) THEN
    RAISE EXCEPTION 'CAPITAL_LEDGER_UNBALANCED: %',ledger_id USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER capital_ledger_header_balanced AFTER INSERT OR UPDATE ON public.ledger_transactions
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_capital_ledger_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER capital_ledger_entries_balanced AFTER INSERT OR UPDATE ON public.ledger_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_capital_ledger_balanced();
--> statement-breakpoint
CREATE FUNCTION public.guard_posted_capital_ledger() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE ledger public.ledger_transactions; posting_xid text;
BEGIN
  IF TG_TABLE_NAME='ledger_transactions' THEN
    IF OLD.transaction_type IN ('PAYOUT_DEBIT','ADMIN_FORCE_BALANCE_ADJUSTMENT') AND OLD.status='POSTED' THEN
      RAISE EXCEPTION 'Posted capital ledger is immutable; append a correction' USING ERRCODE='23514';
    END IF;
  ELSE
    SELECT * INTO ledger FROM public.ledger_transactions WHERE id=CASE WHEN TG_OP='INSERT' THEN NEW.ledger_transaction_id ELSE OLD.ledger_transaction_id END;
    IF TG_OP='UPDATE' AND NEW.ledger_transaction_id IS DISTINCT FROM OLD.ledger_transaction_id AND EXISTS(
      SELECT 1 FROM public.ledger_transactions WHERE id=NEW.ledger_transaction_id AND status='POSTED'
        AND transaction_type IN ('PAYOUT_DEBIT','ADMIN_FORCE_BALANCE_ADJUSTMENT')) THEN
      RAISE EXCEPTION 'Posted capital ledger entries are immutable' USING ERRCODE='23514';
    END IF;
    IF ledger.transaction_type IN ('PAYOUT_DEBIT','ADMIN_FORCE_BALANCE_ADJUSTMENT') AND ledger.status='POSTED' THEN
      SELECT xmin::text INTO posting_xid FROM public.ledger_transactions WHERE id=ledger.id;
      IF TG_OP<>'INSERT' OR posting_xid IS DISTINCT FROM mod(pg_current_xact_id()::text::numeric,4294967296)::text THEN
        RAISE EXCEPTION 'Posted capital ledger entries are immutable' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
--> statement-breakpoint
CREATE TRIGGER posted_capital_ledger_immutable BEFORE UPDATE OR DELETE ON public.ledger_transactions
FOR EACH ROW EXECUTE FUNCTION public.guard_posted_capital_ledger();
--> statement-breakpoint
CREATE TRIGGER posted_capital_entries_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ledger_entries
FOR EACH ROW EXECUTE FUNCTION public.guard_posted_capital_ledger();

--> statement-breakpoint
CREATE FUNCTION public.guard_funded_static_drawdown() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE t public.trading_accounts;
BEGIN
  SELECT * INTO t FROM public.trading_accounts WHERE id=NEW.trading_account_id;
  IF t.purpose='FUNDED' AND (NEW.drawdown_type<>'STATIC' OR NEW.reference_balance IS DISTINCT FROM t.starting_balance
    OR NEW.highest_balance IS NOT NULL OR NEW.rule_percent<>2 OR NEW.current_floor IS DISTINCT FROM round(t.starting_balance*0.98,8)) THEN
    RAISE EXCEPTION 'Funded maximum loss floor is permanently original principal * 0.98' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER funded_static_drawdown_immutable BEFORE INSERT OR UPDATE ON public.drawdown_states
FOR EACH ROW EXECUTE FUNCTION public.guard_funded_static_drawdown();

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.record_risk_boundary_quote(boundary timestamptz,symbol_name text,bid_value numeric,ask_value numeric,
 provider_name text,feed_id text,provider_time timestamptz,received timestamptz) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE quote public.risk_boundary_quotes; affected_id uuid; observed timestamptz;
BEGIN
 observed:=public.pipzora_risk_now();
 IF boundary IS NULL OR symbol_name IS NULL OR provider_name IS NULL OR feed_id IS NULL OR provider_time IS NULL OR received IS NULL
    OR boundary<>date_trunc('day',boundary AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    OR provider_time<boundary-interval '30 seconds' OR provider_time>boundary
    OR provider_time>received OR received>observed THEN RAISE EXCEPTION 'BOUNDARY_QUOTE_TIMESTAMP_INVALID'; END IF;
 INSERT INTO public.risk_boundary_quotes(id,boundary_at,symbol,bid,ask,provider,feed_instance_id,provider_timestamp,received_at,accepted_at)
 VALUES(gen_random_uuid(),boundary,symbol_name,bid_value,ask_value,provider_name,feed_id,provider_time,received,observed)
 ON CONFLICT(boundary_at,symbol,provider_timestamp) DO NOTHING;
 SELECT * INTO quote FROM public.risk_boundary_quotes WHERE boundary_at=boundary AND symbol=symbol_name AND provider_timestamp=provider_time FOR UPDATE;
 IF quote.bid<>bid_value OR quote.ask<>ask_value OR quote.provider<>provider_name THEN
   UPDATE public.risk_boundary_quotes SET conflicted=true WHERE id=quote.id AND NOT conflicted;
   -- A boundary transaction may have inserted its daily evidence without
   -- committing yet. Discover its committed fence as well as prior quote users,
   -- then wait for the account lock and recheck actual usage in a fresh snapshot.
   -- Boundary writers read quotes without row locks, so this wait has no cycle.
   FOR affected_id IN SELECT t.id FROM public.trading_accounts t
    JOIN public.account_day_authorities a ON a.trading_account_id=t.id
    WHERE t.status IN ('ACTIVE','LOCKED','BREACH_PROCESSING') AND (
     (a.fence_boundary=boundary AND jsonb_array_length(a.frozen_exposure->'positions')>0)
     OR EXISTS(SELECT 1 FROM public.daily_risk_states s WHERE s.trading_account_id=t.id
       AND s.quote_evidence @> jsonb_build_array(jsonb_build_object('id',quote.id::text))))
    ORDER BY t.id LOOP
      PERFORM id FROM public.trading_accounts WHERE id=affected_id
       AND status IN ('ACTIVE','LOCKED','BREACH_PROCESSING') FOR UPDATE;
      IF NOT FOUND THEN CONTINUE; END IF;
      IF EXISTS(SELECT 1 FROM public.daily_risk_states s WHERE s.trading_account_id=affected_id
         AND s.quote_evidence @> jsonb_build_array(jsonb_build_object('id',quote.id::text)))
         AND NOT EXISTS(SELECT 1 FROM public.account_day_authorities a WHERE a.trading_account_id=affected_id AND a.status='BLOCKED') THEN
       PERFORM public.block_account_day(affected_id,'BOUNDARY_QUOTE_CONFLICT',(boundary AT TIME ZONE 'UTC')::date,
        jsonb_build_object('permanent',true,'quoteId',quote.id,'symbol',symbol_name));
      END IF;
   END LOOP;
   RETURN jsonb_build_object('id',quote.id,'conflicted',true);
 END IF;
 RETURN jsonb_build_object('id',quote.id,'conflicted',quote.conflicted);
END $$;
--> statement-breakpoint
-- The old signature lacks provider time and could fabricate midnight evidence.
-- No current callers use it; require the explicit timestamp-preserving signature.
DROP FUNCTION public.record_risk_boundary_quote(timestamptz,text,numeric,numeric,text,text,timestamptz);
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION public.record_risk_boundary_quote(timestamptz,text,numeric,numeric,text,text,timestamptz,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.guard_daily_risk_evidence() RETURNS trigger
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
         AND durable.bid=(q->>'bid')::numeric AND durable.ask=(q->>'ask')::numeric
         AND durable.provider=q->>'provider'
         AND durable.provider_timestamp=(q->>'provider_timestamp')::timestamptz
         AND durable.provider_timestamp BETWEEN capture.boundary_at-interval '30 seconds' AND capture.boundary_at
         AND durable.provider_timestamp<=durable.received_at AND durable.received_at<=durable.accepted_at
         AND NOT durable.conflicted))) THEN RAISE EXCEPTION 'BOUNDARY_QUOTES_UNPROVEN'; END IF;
  END IF;
  RETURN NEW;
END $$;


--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.release_account_day(account_id uuid, expected_fence uuid, target_day date) RETURNS boolean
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
  IF a.diagnostic->>'capitalPolicyUnresolved'='true' AND t.purpose<>'FUNDED' THEN
    PERFORM public.block_account_day(account_id,'CAPITAL_MOVEMENT_POLICY_UNRESOLVED',target_day,
      jsonb_build_object('capitalPolicyUnresolved',true,'action','Midnight evidence is verified; an approved capital-movement risk contract is still required'));
    RETURN false;
  END IF;
  RETURN true;
END $$;

--> statement-breakpoint
-- Resolve ONLY the superseded funded cashflow containment after independently
-- checking current physical-boundary and balance histories. Other quarantine
-- reasons, missing anchors, old fences and permanent evidence defects stay closed.
DO $$
DECLARE row record; issue jsonb;
BEGIN
 FOR row IN SELECT t.id FROM public.trading_accounts t
   JOIN public.account_day_authorities day ON day.trading_account_id=t.id
   JOIN public.funded_risk_policy_adoptions adoption ON adoption.trading_account_id=t.id AND adoption.disposition='ADOPTED'
   WHERE t.purpose='FUNDED' AND day.status='BLOCKED' AND day.blocked_reason='CAPITAL_MOVEMENT_POLICY_UNRESOLVED'
     AND day.effective_day=(public.pipzora_risk_now() AT TIME ZONE 'UTC')::date
     AND day.fence_id IS NULL AND COALESCE(day.diagnostic->>'permanent','false')<>'true'
     AND t.balance>adoption.fixed_floor AND t.equity_snapshot=t.balance AND t.floating_pnl_snapshot=0 AND t.used_margin_snapshot=0
     AND public.trading_balance_history_complete(t.id)
     AND NOT EXISTS(SELECT 1 FROM public.positions WHERE trading_account_id=t.id AND status IN ('OPEN','CLOSING'))
     AND NOT EXISTS(SELECT 1 FROM public.orders WHERE trading_account_id=t.id AND status IN ('PENDING','ACCEPTED','TRIGGERED'))
   ORDER BY t.id LOOP
   UPDATE public.account_day_authorities SET status='OPEN',blocked_reason=NULL WHERE trading_account_id=row.id;
   issue:=public.account_day_history_issue(row.id,(public.pipzora_risk_now() AT TIME ZONE 'UTC')::date);
   IF issue IS NOT NULL THEN
     PERFORM public.block_account_day(row.id,'FUNDED_CAPITAL_HISTORY_UNPROVEN',(public.pipzora_risk_now() AT TIME ZONE 'UTC')::date,issue);
   ELSE
     UPDATE public.account_day_authorities SET diagnostic=diagnostic || jsonb_build_object(
       'capitalPolicyUnresolved',false,'capitalPolicyResolvedBy','FUNDED_STATIC_ONLY_2026_10',
       'previousBlockedReason','CAPITAL_MOVEMENT_POLICY_UNRESOLVED'),updated_at=public.pipzora_risk_now()
       WHERE trading_account_id=row.id;
     INSERT INTO public.outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at,attempt_count)
       VALUES(gen_random_uuid(),'FundedCapitalAuthorityRevalidated','TradingAccount',row.id,
         jsonb_build_object('policy','FUNDED_STATIC_ONLY_2026_10','historyVerified',true),clock_timestamp(),clock_timestamp(),NULL,0);
   END IF;
 END LOOP;
END $$;
