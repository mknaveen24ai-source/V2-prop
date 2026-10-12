CREATE TABLE "balance_mutations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"balance_version" bigint NOT NULL,
	"source_type" text NOT NULL,
	"source_event_id" uuid NOT NULL,
	"before_balance" numeric(24, 8) NOT NULL,
	"delta" numeric(24, 8) NOT NULL,
	"after_balance" numeric(24, 8) NOT NULL,
	"history_status" text NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "balance_mutations_account_version_unique" UNIQUE("trading_account_id","balance_version"),
	CONSTRAINT "balance_mutations_account_source_unique" UNIQUE("trading_account_id","source_type","source_event_id"),
	CONSTRAINT "balance_mutations_reconciliation_check" CHECK ("balance_mutations"."before_balance" + "balance_mutations"."delta" = "balance_mutations"."after_balance"),
	CONSTRAINT "balance_mutations_history_status_check" CHECK ("balance_mutations"."history_status" IN ('ANCHORED', 'LEGACY_UNANCHORED')),
	CONSTRAINT "balance_mutations_source_type_check" CHECK ("balance_mutations"."source_type" IN ('INITIAL_ACCOUNT', 'TRADE_SETTLEMENT', 'ADMIN_BALANCE_ADJUSTMENT', 'FUNDED_PAYOUT', 'CHALLENGE_BREACH_FINALIZATION', 'COMPETITION_BREACH_FINALIZATION')),
	CONSTRAINT "balance_mutations_kind_check" CHECK (("balance_mutations"."source_type" = 'INITIAL_ACCOUNT' AND "balance_mutations"."balance_version" = 0 AND "balance_mutations"."before_balance" = 0 AND "balance_mutations"."history_status" = 'ANCHORED' AND "balance_mutations"."source_event_id" = "balance_mutations"."trading_account_id") OR ("balance_mutations"."source_type" <> 'INITIAL_ACCOUNT' AND "balance_mutations"."balance_version" > 0 AND "balance_mutations"."delta" <> 0))
);
--> statement-breakpoint
ALTER TABLE "trading_accounts" ADD COLUMN "balance_version" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "trading_accounts" ADD COLUMN "balance_history_status" text DEFAULT 'LEGACY_UNANCHORED' NOT NULL;--> statement-breakpoint
ALTER TABLE "trading_accounts" ALTER COLUMN "balance_history_status" SET DEFAULT 'ANCHORED';--> statement-breakpoint
ALTER TABLE "balance_mutations" ADD CONSTRAINT "balance_mutations_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_balance_version_check" CHECK ("trading_accounts"."balance_version" >= 0);--> statement-breakpoint
ALTER TABLE "trading_accounts" ADD CONSTRAINT "trading_accounts_balance_history_status_check" CHECK ("trading_accounts"."balance_history_status" IN ('ANCHORED', 'LEGACY_UNANCHORED'));
--> statement-breakpoint
-- Existing rows receive only an explicit incomplete-history classification and version 0.
-- No historical balances or synthetic anchors are generated. Future INSERTs are anchored.
CREATE FUNCTION public.guard_trading_balance_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.balance = 'NaN'::numeric THEN
    RAISE EXCEPTION 'Balance evidence requires a finite numeric balance' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance_version <> 0 OR NEW.balance_history_status <> 'ANCHORED' THEN
      RAISE EXCEPTION 'New account must start anchored at balance version zero' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.balance_history_status IS DISTINCT FROM OLD.balance_history_status
       OR NEW.balance_version IS DISTINCT FROM OLD.balance_version THEN
      RAISE EXCEPTION 'Account balance identity, provenance and version are trigger-owned' USING ERRCODE = '23514';
    END IF;
    IF NEW.balance IS DISTINCT FROM OLD.balance THEN
      IF OLD.balance = 'NaN'::numeric THEN
        RAISE EXCEPTION 'Invalid legacy balance requires separately reviewed remediation' USING ERRCODE = '23514';
      END IF;
      NEW.balance_version := OLD.balance_version + 1;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.guard_balance_mutation_journal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  -- Only a nested account row trigger can append. DDL-capable owners/superusers are
  -- outside this DML boundary, as they can disable/replace any database trigger.
  IF TG_OP <> 'INSERT' OR pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'Balance mutation journal is immutable and trigger-owned' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION public.append_trading_balance_mutation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  source jsonb;
  event_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.balance_mutations
      (trading_account_id, balance_version, source_type, source_event_id,
       before_balance, delta, after_balance, history_status)
    VALUES (NEW.id, 0, 'INITIAL_ACCOUNT', NEW.id, 0, NEW.balance, NEW.balance, 'ANCHORED');
  ELSE
    source := NULLIF(current_setting('pipzora.balance_mutation_source', true), '')::jsonb;
    -- Consume even for a no-op assignment: an identity must never leak to a later UPDATE.
    PERFORM set_config('pipzora.balance_mutation_source', '', true);
    IF NEW.balance IS DISTINCT FROM OLD.balance THEN
      IF source IS NULL
         OR (source->>'tradingAccountId')::uuid IS DISTINCT FROM NEW.id
         OR source->>'sourceType' IS NULL
         OR source->>'sourceType' NOT IN
           ('TRADE_SETTLEMENT','ADMIN_BALANCE_ADJUSTMENT','FUNDED_PAYOUT',
            'CHALLENGE_BREACH_FINALIZATION','COMPETITION_BREACH_FINALIZATION')
         OR NULLIF(source->>'sourceEventId', '') IS NULL THEN
        RAISE EXCEPTION 'Balance change requires an account-bound business source' USING ERRCODE = '23514';
      END IF;
      event_id := (source->>'sourceEventId')::uuid;
      -- OLD/NEW are the individual transition, never a reread of the final account.
      -- Exact NUMERIC arithmetic, account version and unique event are checked here.
      INSERT INTO public.balance_mutations
        (trading_account_id, balance_version, source_type, source_event_id,
         before_balance, delta, after_balance, history_status)
      VALUES (NEW.id, NEW.balance_version, source->>'sourceType', event_id,
              OLD.balance, NEW.balance - OLD.balance, NEW.balance, NEW.balance_history_status);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER trading_accounts_balance_version
BEFORE INSERT OR UPDATE ON public.trading_accounts
FOR EACH ROW EXECUTE FUNCTION public.guard_trading_balance_version();
--> statement-breakpoint
CREATE TRIGGER trading_accounts_balance_evidence
AFTER INSERT OR UPDATE ON public.trading_accounts
FOR EACH ROW EXECUTE FUNCTION public.append_trading_balance_mutation();
--> statement-breakpoint
CREATE TRIGGER balance_mutations_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.balance_mutations
FOR EACH ROW EXECUTE FUNCTION public.guard_balance_mutation_journal();
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.balance_mutations FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_trading_balance_version() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_balance_mutation_journal() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.append_trading_balance_mutation() FROM PUBLIC;
--> statement-breakpoint
-- Completeness from creation only: never a UTC boundary or commit-time predicate.
CREATE FUNCTION public.trading_balance_history_complete(account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT COALESCE((
    SELECT account.balance_history_status = 'ANCHORED'
      AND EXISTS (SELECT 1 FROM public.balance_mutations anchor
                   WHERE anchor.trading_account_id = account.id
                     AND anchor.balance_version = 0 AND anchor.source_type = 'INITIAL_ACCOUNT')
      AND (SELECT count(*) FROM public.balance_mutations entry
            WHERE entry.trading_account_id = account.id
              AND entry.history_status = 'ANCHORED') = account.balance_version + 1
      AND EXISTS (SELECT 1 FROM public.balance_mutations latest
                   WHERE latest.trading_account_id = account.id
                     AND latest.balance_version = account.balance_version
                     AND latest.after_balance = account.balance)
    FROM public.trading_accounts account WHERE account.id = account_id
  ), false);
$$;
