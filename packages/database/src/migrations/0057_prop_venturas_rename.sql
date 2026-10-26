-- Prop Venturas rebrand: make the database match the renamed code. Forward-only.
--
-- Applied migrations 0000-0056 are never edited (their checksums are the migration ledger), so
-- the previous product name is retired here instead:
--   * the schema pipzora_migrations (the historical-retention ledger) becomes
--     prop_venturas_migrations, when a database carries it;
--   * every function whose NAME carries the old brand is renamed (public.pipzora_risk_now() is
--     the authoritative risk clock; the pipzora_* billing and coupon guards are trigger functions);
--   * every function whose SOURCE reads the old brand is recreated with identical logic. plpgsql
--     bodies are stored as text, so renaming a callee does not follow into its callers, and the
--     transaction settings (set_config/current_setting) are matched by name: the TypeScript
--     writers now set prop_venturas.<setting>, so the SQL readers MUST read the same name or every
--     guarded write would be refused (or, worse, a guard would stop recognising its own marker);
--   * the stored catalog brand (challenge_models.model_code / model_name) and the competition rule
--     envelope tag the code now validates are rewritten.
--
-- Deliberately NOT touched (historical evidence, per the founder-recorded decision):
--   * md5-derived primary keys seeded by earlier migrations (md5('pipzora:model:...') etc.). They
--     are opaque identifiers referenced by immutable financial tables; re-keying would rewrite
--     those references. Tests and code find these rows by natural key, never by re-deriving md5.
--   * purchased product/rule snapshots, ledger and audit rows that recorded the old model code
--     (for example "modelId":"PIPZORA_ONE_STEP" inside a purchased challenge's rule snapshot),
--     and account_day_authorities.diagnostic, the copy of the rule snapshot taken when each
--     account's trading day was provisioned. They describe what was sold or true at the time. Only
--     the competition rule envelope tag below is rewritten, because the Engine and API validate it
--     on every read of an ACTIVE competition.
--
-- Safety: one transaction (the runner's). The only immutability trigger relaxed is
-- competition_rule_versions_lock, disabled and re-enabled inside a single DO block; the
-- closing DO block refuses to commit if any catalog object name, function source or stored model
-- row still carries the old brand.

-- 1. The historical-retention ledger schema (present only on databases that took that path).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'pipzora_migrations') THEN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'prop_venturas_migrations') THEN
      RAISE EXCEPTION 'PROP_VENTURAS_RENAME_LEDGER_SCHEMA_CONFLICT' USING ERRCODE = '23514';
    END IF;
    ALTER SCHEMA pipzora_migrations RENAME TO prop_venturas_migrations;
  END IF;
END $$;
--> statement-breakpoint

-- 2. Functions named after the old brand. ALTER ... RENAME keeps the OID, so triggers and any
-- catalog dependency follow the rename; ownership, grants and search_path settings are unchanged.
ALTER FUNCTION public.pipzora_risk_now() RENAME TO prop_venturas_risk_now;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_billing_immutable() RENAME TO prop_venturas_billing_immutable;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_billing_payment_guard() RENAME TO prop_venturas_billing_payment_guard;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_billing_period_guard() RENAME TO prop_venturas_billing_period_guard;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_billing_receipt_guard() RENAME TO prop_venturas_billing_receipt_guard;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_coupon_grant_authority() RENAME TO prop_venturas_coupon_grant_authority;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_coupon_obligation_evidence() RENAME TO prop_venturas_coupon_obligation_evidence;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_coupon_period_guard() RENAME TO prop_venturas_coupon_period_guard;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_coupon_redemption_authority() RENAME TO prop_venturas_coupon_redemption_authority;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_coupon_reservation_authority() RENAME TO prop_venturas_coupon_reservation_authority;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_coupon_reservation_guard() RENAME TO prop_venturas_coupon_reservation_guard;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_obligation_snapshot_guard() RENAME TO prop_venturas_obligation_snapshot_guard;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_subscription_snapshot_guard() RENAME TO prop_venturas_subscription_snapshot_guard;
--> statement-breakpoint
ALTER FUNCTION public.pipzora_weekly_checkout_payment_guard() RENAME TO prop_venturas_weekly_checkout_payment_guard;
--> statement-breakpoint

-- 3. Recreate every function whose source reads the old brand. The new definition is the
-- catalog's own pg_get_functiondef text with exactly two token substitutions, so the logic cannot
-- drift from what is installed:
--   pipzora_risk_now -> prop_venturas_risk_now   (the clock callee, renamed above)
--   pipzora.         -> prop_venturas.           (transaction setting prefix, both writers and readers)
-- Any other occurrence of the old brand in a source is unmapped and aborts the migration rather
-- than being silently left behind. CREATE OR REPLACE keeps owner and grants.
DO $$
DECLARE
  routine record;
  rewritten text;
BEGIN
  FOR routine IN
    SELECT p.oid::regprocedure::text AS signature, pg_get_functiondef(p.oid) AS definition
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND p.prokind IN ('f', 'p')
       AND p.prosrc ILIKE '%pipzora%'
     ORDER BY p.oid::regprocedure::text
  LOOP
    rewritten := replace(routine.definition, 'pipzora_risk_now', 'prop_venturas_risk_now');
    rewritten := replace(rewritten, 'pipzora.', 'prop_venturas.');
    IF rewritten ILIKE '%pipzora%' THEN
      RAISE EXCEPTION 'PROP_VENTURAS_RENAME_UNMAPPED_REFERENCE: %', routine.signature
        USING ERRCODE = '23514';
    END IF;
    EXECUTE rewritten;
  END LOOP;
END $$;
--> statement-breakpoint

-- 4. Stored catalog brand. challenge_models has no immutability trigger. The primary keys (md5 of
-- the old code) are intentionally kept; only the human/code identity changes. Retired legacy
-- models, when still present, are renamed with the rest of the catalog.
UPDATE public.challenge_models
   SET model_code = CASE WHEN model_code LIKE 'PIPZORA\_%'
                         THEN 'PROP_VENTURAS_' || substr(model_code, 9) ELSE model_code END,
       model_name = regexp_replace(model_name, '^Pipzora ', 'Prop Venturas '),
       updated_at = public.prop_venturas_risk_now()
 WHERE model_code LIKE 'PIPZORA\_%' OR model_name LIKE 'Pipzora %';
--> statement-breakpoint

-- 5. Competition rule envelope tag (the API and Engine reject any other schema value). Only the
-- "schema" key changes; every rule value is left as authored. competition_rule_versions is locked
-- once a competition leaves its draft state, so that one trigger is disabled and re-enabled in
-- the same block; no other trigger or constraint is relaxed. Competition trading accounts carry
-- the same snapshot but are not purchased challenges, so the identical single-key rewrite applies.
DO $$
BEGIN
  ALTER TABLE public.competition_rule_versions DISABLE TRIGGER competition_rule_versions_lock;
  UPDATE public.competition_rule_versions
     SET rule_snapshot = jsonb_set(rule_snapshot, '{schema}', to_jsonb('PROP_VENTURAS_COMPETITION_RULES'::text))
   WHERE rule_snapshot ->> 'schema' = 'PIPZORA_COMPETITION_RULES';
  ALTER TABLE public.competition_rule_versions ENABLE TRIGGER competition_rule_versions_lock;
  UPDATE public.trading_accounts
     SET rule_snapshot = jsonb_set(rule_snapshot, '{schema}', to_jsonb('PROP_VENTURAS_COMPETITION_RULES'::text))
   WHERE purpose = 'COMPETITION' AND rule_snapshot ->> 'schema' = 'PIPZORA_COMPETITION_RULES';
END $$;
--> statement-breakpoint

-- 6. Completeness check: nothing named or reading the old brand may remain, and the relaxed
-- trigger must be back in its normal state. A leftover aborts (rolls back) the whole migration.
DO $$
DECLARE
  leftover text;
BEGIN
  SELECT string_agg(hit.label, ', ' ORDER BY hit.label) INTO leftover FROM (
    SELECT 'function ' || p.oid::regprocedure::text AS label
      FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND (p.proname ILIKE '%pipzora%' OR (p.prokind IN ('f', 'p') AND p.prosrc ILIKE '%pipzora%'))
    UNION ALL
    SELECT 'relation ' || n.nspname || '.' || c.relname
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname ILIKE '%pipzora%'
    UNION ALL
    SELECT 'schema ' || nspname FROM pg_catalog.pg_namespace WHERE nspname ILIKE '%pipzora%'
    UNION ALL
    SELECT 'trigger ' || tgname FROM pg_catalog.pg_trigger
     WHERE tgname ILIKE '%pipzora%' AND NOT tgisinternal
    UNION ALL
    SELECT 'constraint ' || conname FROM pg_catalog.pg_constraint WHERE conname ILIKE '%pipzora%'
    UNION ALL
    SELECT 'type ' || typname FROM pg_catalog.pg_type WHERE typname ILIKE '%pipzora%'
    UNION ALL
    SELECT 'model ' || model_code FROM public.challenge_models
     WHERE model_code ILIKE '%pipzora%' OR model_name ILIKE '%pipzora%'
  ) hit;
  IF leftover IS NOT NULL THEN
    RAISE EXCEPTION 'PROP_VENTURAS_RENAME_INCOMPLETE: %', leftover USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
     WHERE tgrelid = 'public.competition_rule_versions'::regclass
       AND tgname = 'competition_rule_versions_lock' AND tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'PROP_VENTURAS_RENAME_TRIGGER_NOT_RESTORED' USING ERRCODE = '23514';
  END IF;
END $$;
