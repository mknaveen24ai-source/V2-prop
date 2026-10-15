-- Restricted Friday recovery never grants opening or historical boundary authority.
CREATE FUNCTION public.begin_friday_close_reduction(account_id uuid, position_id uuid, command_id text, effect_at timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.trading_accounts; a public.account_day_authorities; observed timestamptz; restricted boolean;
BEGIN
  SELECT * INTO t FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
  SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
  observed:=public.pipzora_risk_now();
  IF t.status NOT IN ('ACTIVE','BREACH_PROCESSING') OR a.trading_account_id IS NULL
    OR effect_at IS NULL OR (effect_at AT TIME ZONE 'UTC')::date<>(observed AT TIME ZONE 'UTC')::date
    OR NOT EXISTS(SELECT 1 FROM public.friday_close_intents i JOIN public.friday_close_attempts r ON r.intent_id=i.id
      WHERE i.trading_account_id=account_id AND i.position_id=begin_friday_close_reduction.position_id
        AND r.command_id=begin_friday_close_reduction.command_id AND i.mandatory_close_at<=observed) THEN
    RAISE EXCEPTION 'FRIDAY_REDUCTION_AUTHORITY_REQUIRED' USING ERRCODE='23514';
  END IF;
  -- A committed pre-midnight fence must remain continuous until capture/release.
  IF a.status='FROZEN' OR observed>=(((observed AT TIME ZONE 'UTC')::date+1)::timestamp AT TIME ZONE 'UTC')-interval '120 seconds' THEN
    RAISE EXCEPTION 'ACCOUNT_DAY_FENCED' USING ERRCODE='23514';
  END IF;
  restricted:=public.account_day_history_issue(account_id,(observed AT TIME ZONE 'UTC')::date) IS NOT NULL;
  IF restricted THEN
    UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason=COALESCE(blocked_reason,'HISTORY_UNPROVEN_FRIDAY_REDUCTION'),
      diagnostic=diagnostic || jsonb_build_object('permanent',true,'fridayReductionOnly',true),updated_at=observed
      WHERE trading_account_id=account_id;
  END IF;
  PERFORM set_config('pipzora.friday_reduction_account',account_id::text,true);
  PERFORM set_config('pipzora.friday_reduction_position',position_id::text,true);
  PERFORM set_config('pipzora.friday_reduction_command',command_id,true);
  RETURN restricted;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.begin_friday_close_reduction(uuid,uuid,text,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.guard_account_day_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE source jsonb;
BEGIN
  IF NEW.balance IS DISTINCT FROM OLD.balance THEN
    source := NULLIF(current_setting('pipzora.balance_mutation_source',true),'')::jsonb;
    IF source IS NULL THEN RAISE EXCEPTION 'Balance change requires an account-bound business source' USING ERRCODE='23514'; END IF;
    IF current_setting('pipzora.friday_reduction_account',true)=OLD.id::text AND source->>'sourceType'='TRADE_SETTLEMENT' THEN
      NULL; -- Restricted Friday settlement; general authority is never restored.
    ELSIF current_setting('pipzora.terminal_reduction_account',true)=OLD.id::text AND OLD.status='BREACH_PROCESSING'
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
CREATE FUNCTION public.begin_friday_order_cancellations(account_ids uuid[], schedule_id uuid, close_at timestamptz) RETURNS uuid[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE account_id uuid; a public.account_day_authorities; observed timestamptz; allowed uuid[]:='{}'; symbol_name text;
BEGIN
  observed:=public.pipzora_risk_now();
  SELECT symbol INTO symbol_name FROM public.instrument_session_schedules s WHERE s.id=schedule_id
    AND s.verified_at<=close_at-interval '15 minutes'
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.document->'sessions') session
      WHERE (session->>'fridayClose')::boolean AND (session->>'closesAt')::timestamptz=close_at);
  IF symbol_name IS NULL OR observed<close_at-interval '15 minutes' THEN
    RAISE EXCEPTION 'FRIDAY_CANCELLATION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  FOR account_id IN SELECT DISTINCT unnest(account_ids) ORDER BY 1 LOOP
    PERFORM id FROM public.trading_accounts WHERE id=account_id FOR UPDATE;
    -- Discovery also includes accounts with positions only. Do not invalidate
    -- recoverable history when this context will perform no cancellation.
    IF NOT EXISTS(SELECT 1 FROM public.orders o WHERE o.trading_account_id=account_id
      AND o.symbol=symbol_name AND o.status IN ('PENDING','ACCEPTED','TRIGGERED') AND o.created_at<close_at
      AND NOT EXISTS(SELECT 1 FROM public.trade_executions e WHERE e.order_id=o.id)) THEN CONTINUE; END IF;
    SELECT * INTO a FROM public.account_day_authorities WHERE trading_account_id=account_id FOR UPDATE;
    IF a.trading_account_id IS NULL OR a.status='FROZEN'
      OR observed>=(((observed AT TIME ZONE 'UTC')::date+1)::timestamp AT TIME ZONE 'UTC')-interval '120 seconds' THEN CONTINUE; END IF;
    IF public.account_day_history_issue(account_id,(observed AT TIME ZONE 'UTC')::date) IS NOT NULL THEN
      UPDATE public.account_day_authorities SET status='BLOCKED',blocked_reason=COALESCE(blocked_reason,'HISTORY_UNPROVEN_FRIDAY_CANCELLATION'),
        diagnostic=diagnostic || jsonb_build_object('permanent',true,'fridayCancellationOnly',true),updated_at=observed WHERE trading_account_id=account_id;
    END IF;
    allowed:=array_append(allowed,account_id);
  END LOOP;
  PERFORM set_config('pipzora.friday_cancel_accounts',array_to_string(allowed,','),true);
  PERFORM set_config('pipzora.friday_cancel_symbol',symbol_name,true);
  PERFORM set_config('pipzora.friday_cancel_close',close_at::text,true);
  RETURN allowed;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.begin_friday_order_cancellations(uuid[],uuid,timestamptz) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.guard_account_day_exposure() RETURNS trigger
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
  IF account_id::text=ANY(string_to_array(current_setting('pipzora.friday_cancel_accounts',true),',')) AND TG_TABLE_NAME='orders' THEN
    IF TG_OP<>'UPDATE' OR NEW.status<>'CANCELLED' OR OLD.status NOT IN ('PENDING','ACCEPTED','TRIGGERED')
      OR OLD.symbol<>current_setting('pipzora.friday_cancel_symbol',true)
      OR OLD.created_at>=current_setting('pipzora.friday_cancel_close',true)::timestamptz
      OR NEW.symbol<>OLD.symbol OR NEW.requested_volume<>OLD.requested_volume OR NEW.order_type<>OLD.order_type
      OR NEW.side<>OLD.side OR NEW.requested_price IS DISTINCT FROM OLD.requested_price THEN
      RAISE EXCEPTION 'FRIDAY_CANCELLATION_ONLY' USING ERRCODE='23514'; END IF;
  ELSIF current_setting('pipzora.friday_reduction_account',true)=account_id::text THEN
    IF TG_TABLE_NAME='positions' THEN
      IF TG_OP<>'UPDATE' OR NEW.id::text<>current_setting('pipzora.friday_reduction_position',true)
        OR NEW.open_volume>OLD.open_volume OR NEW.status NOT IN ('OPEN','CLOSED')
        OR NEW.symbol<>OLD.symbol OR NEW.side<>OLD.side OR NEW.entry_price<>OLD.entry_price
        OR NEW.initial_volume<>OLD.initial_volume OR NEW.stop_loss IS DISTINCT FROM OLD.stop_loss
        OR NEW.take_profit IS DISTINCT FROM OLD.take_profit THEN
        RAISE EXCEPTION 'FRIDAY_REDUCTION_ONLY' USING ERRCODE='23514'; END IF;
    ELSIF TG_TABLE_NAME='trade_executions' THEN
      IF TG_OP<>'INSERT' OR NEW.position_id::text<>current_setting('pipzora.friday_reduction_position',true)
        OR NEW.provider_reference<>current_setting('pipzora.friday_reduction_command',true)
        OR NEW.close_reason<>'FRIDAY_SESSION_CLOSE' OR NEW.execution_type NOT IN ('CLOSE','PARTIAL_CLOSE')
        OR (NEW.executed_at AT TIME ZONE 'UTC')::date<>(public.pipzora_risk_now() AT TIME ZONE 'UTC')::date THEN
        RAISE EXCEPTION 'FRIDAY_REDUCTION_ONLY' USING ERRCODE='23514'; END IF;
    ELSE RAISE EXCEPTION 'FRIDAY_REDUCTION_ONLY' USING ERRCODE='23514'; END IF;
  ELSIF current_setting('pipzora.terminal_reduction_account',true)=account_id::text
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
