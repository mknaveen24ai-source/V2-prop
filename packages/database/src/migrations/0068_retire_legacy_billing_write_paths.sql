-- PV-ROLLING-MODEL-002 Phase 10 (U1): retire the legacy calendar billing write paths.
-- Forward-only seal: no DML, no DROP, no DISABLE TRIGGER, no edit of an applied migration, no column or constraint removed.
-- Historical rows (Monday-calendar subscriptions, FUNDED_UNLOCK obligations, 168 h periods, 10/40 weekly commissions)
-- keep validating under their unchanged CHECK branches and immutable-row triggers; only NEW legacy-shaped rows (and, for coupons, an UPDATE that turns a rolling row legacy) are refused.
-- The rolling shape (scope / purchased_weeks / kind set) and every NOWPayments or MOCK payment insert pass untouched.
-- Apply on a populated database with a session lock_timeout (for example 5s) and retry: CREATE TRIGGER takes a SHARE ROW
-- EXCLUSIVE lock on each of the seven tables briefly.
-- Fixture seam: legacy_history_fixture_allowed() is true only inside an isolated test database (name ends in
-- _test_vitest_<16 hex>, the factory name of packages/database test-utils) with propfirm.legacy_history_fixture = 'on'.
-- A production-named database can never enable it, and no application code sets the setting.
CREATE FUNCTION public.legacy_history_fixture_allowed() RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(pg_catalog.current_setting('propfirm.legacy_history_fixture', true), '') = 'on'
     AND pg_catalog.current_database() ~ '_test_vitest_[a-f0-9]{16}$'
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.legacy_history_fixture_allowed() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_no_new_legacy_billing_row() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  legacy boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'weekly_subscriptions' THEN
    legacy := NEW.scope IS NULL;
  ELSIF TG_TABLE_NAME = 'billing_obligations' THEN
    legacy := NEW.purchased_weeks IS NULL;
  ELSIF TG_TABLE_NAME = 'billing_periods' THEN
    legacy := NEW.kind IS NULL;
  ELSIF TG_TABLE_NAME = 'weekly_affiliate_commissions' THEN
    legacy := true;
  ELSIF TG_TABLE_NAME = 'payments' THEN
    legacy := NEW.purpose = 'FUNDED_UNLOCK';
  ELSIF TG_TABLE_NAME = 'coupons' THEN
    legacy := NEW.weekly_period_start IS NOT NULL
      OR (NEW.terms IS NOT NULL AND jsonb_typeof(NEW.terms -> 'purposes') = 'array' AND (NEW.terms -> 'purposes') ? 'FUNDED_UNLOCK');
    -- An UPDATE is refused only when it turns a rolling-shape row into a legacy shape; a row that was already
    -- legacy before the statement stays readable and updatable exactly as before the seal.
    IF legacy AND TG_OP = 'UPDATE' THEN
      legacy := NOT (OLD.weekly_period_start IS NOT NULL
        OR (OLD.terms IS NOT NULL AND jsonb_typeof(OLD.terms -> 'purposes') = 'array' AND (OLD.terms -> 'purposes') ? 'FUNDED_UNLOCK'));
    END IF;
  ELSE
    RAISE EXCEPTION 'LEGACY_BILLING_GUARD_MISUSE: %', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  IF legacy AND NOT public.legacy_history_fixture_allowed() THEN
    RAISE EXCEPTION 'LEGACY_BILLING_WRITE_RETIRED: %', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_no_new_legacy_billing_row() FROM PUBLIC;
--> statement-breakpoint
-- The a0_ prefix makes the seal fire first among the BEFORE INSERT triggers of each table (triggers fire by name).
CREATE TRIGGER a0_legacy_seal_weekly_subscriptions BEFORE INSERT ON public.weekly_subscriptions
FOR EACH ROW EXECUTE FUNCTION public.guard_no_new_legacy_billing_row();
--> statement-breakpoint
CREATE TRIGGER a0_legacy_seal_billing_obligations BEFORE INSERT ON public.billing_obligations
FOR EACH ROW EXECUTE FUNCTION public.guard_no_new_legacy_billing_row();
--> statement-breakpoint
CREATE TRIGGER a0_legacy_seal_billing_periods BEFORE INSERT ON public.billing_periods
FOR EACH ROW EXECUTE FUNCTION public.guard_no_new_legacy_billing_row();
--> statement-breakpoint
CREATE TRIGGER a0_legacy_seal_weekly_affiliate_commissions BEFORE INSERT ON public.weekly_affiliate_commissions
FOR EACH ROW EXECUTE FUNCTION public.guard_no_new_legacy_billing_row();
--> statement-breakpoint
CREATE TRIGGER a0_legacy_seal_payments BEFORE INSERT ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.guard_no_new_legacy_billing_row();
--> statement-breakpoint
-- coupons also seals UPDATE: an INSERT-then-UPDATE must not recreate a calendar or FUNDED_UNLOCK campaign.
CREATE TRIGGER a0_legacy_seal_coupons BEFORE INSERT OR UPDATE ON public.coupons
FOR EACH ROW EXECUTE FUNCTION public.guard_no_new_legacy_billing_row();
--> statement-breakpoint
-- Funded 30-day inactivity pair: operational authority is account_lifecycles; the pair stays only as immutable evidence.
-- A value never changes after this migration (NULL to NULL is not a change). No Phase 9 adoption path writes the pair.
CREATE FUNCTION public.guard_funded_legacy_deadline_pair() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF public.legacy_history_fixture_allowed() THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.last_closed_trade_at IS NOT NULL OR NEW.inactivity_deadline_at IS NOT NULL THEN
      RAISE EXCEPTION 'LEGACY_BILLING_WRITE_RETIRED: funded_accounts.deadline_pair' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.last_closed_trade_at IS DISTINCT FROM OLD.last_closed_trade_at
     OR NEW.inactivity_deadline_at IS DISTINCT FROM OLD.inactivity_deadline_at THEN
    RAISE EXCEPTION 'LEGACY_BILLING_WRITE_RETIRED: funded_accounts.deadline_pair' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_funded_legacy_deadline_pair() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER a0_legacy_seal_funded_accounts_deadline_pair
BEFORE INSERT OR UPDATE OF last_closed_trade_at, inactivity_deadline_at ON public.funded_accounts
FOR EACH ROW EXECUTE FUNCTION public.guard_funded_legacy_deadline_pair();
--> statement-breakpoint
COMMENT ON COLUMN public.weekly_subscriptions.unlock_fee IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.weekly_subscriptions.renewal_anchor IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.billing_obligations.period_start IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.billing_obligations.period_end IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.billing_obligations.deadline IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.billing_obligations.waived_from IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.coupons.weekly_period_start IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.funded_accounts.last_closed_trade_at IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.funded_accounts.inactivity_deadline_at IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.affiliate_customer_links.qualifying_purchase_count IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
--> statement-breakpoint
COMMENT ON COLUMN public.affiliate_profiles.qualifying_purchase_count_projection IS 'LEGACY history (PV-ROLLING-MODEL-002): read only';
