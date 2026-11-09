-- PV-ROLLING-MODEL-002 Phase 5 (design section 3): rolling billing and affiliate foundation.
-- Forward-only. Adds the versioned price catalog (ten founder-approved prices, spec 9.1), the explicit
-- rolling columns on weekly_subscriptions / billing_obligations / billing_periods (NULL rolling column =
-- legacy row), ten affiliate/commission tables, and replaces the billing guards and CHECKs with
-- dual-branch versions whose legacy branch is the existing text. No DROP TABLE, no rewrite of an
-- existing row, no change to payments, ledger_* or coupon_* data. Every replaced CHECK is a strict
-- superset of the old text, so existing rows validate (no NOT VALID). The runner wraps the file in one
-- transaction, so no CONCURRENTLY. Tables 165 -> 175, migrations 63 -> 64.
CREATE TABLE "subscription_price_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"plan" text NOT NULL,
	"account_size" numeric(24, 8) NOT NULL,
	"version" integer NOT NULL,
	"unit_price" numeric(24, 8) NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"retired_at" timestamp with time zone,
	"reason" text NOT NULL,
	"created_by_admin_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "subscription_price_versions_unique" UNIQUE("plan","account_size","version"),
	CONSTRAINT "subscription_price_versions_plan_check" CHECK ("plan" IN ('ONE_STEP', 'TWO_STEP')),
	CONSTRAINT "subscription_price_versions_size_check" CHECK ("account_size" IN (10000, 25000, 50000, 100000, 200000)),
	CONSTRAINT "subscription_price_versions_version_check" CHECK ("version" >= 1),
	CONSTRAINT "subscription_price_versions_price_check" CHECK ("unit_price" > 0 AND "unit_price" <> 'NaN'::numeric),
	CONSTRAINT "subscription_price_versions_currency_check" CHECK ("currency" = 'USD'),
	CONSTRAINT "subscription_price_versions_status_check" CHECK ("status" IN ('PUBLISHED', 'RETIRED')),
	CONSTRAINT "subscription_price_versions_retired_check" CHECK (("status" = 'RETIRED') = ("retired_at" IS NOT NULL)),
	CONSTRAINT "subscription_price_versions_actor_check" CHECK ("version" = 1 OR "created_by_admin_id" IS NOT NULL),
	CONSTRAINT "subscription_price_versions_reason_check" CHECK (length("reason") BETWEEN 3 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "subscription_price_versions" ADD CONSTRAINT "subscription_price_versions_admin_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_price_versions_published_unique" ON "subscription_price_versions" ("plan","account_size") WHERE "status" = 'PUBLISHED';
--> statement-breakpoint
CREATE FUNCTION public.guard_subscription_price_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'RETIRED'
     OR ROW(NEW.id, NEW.plan, NEW.account_size, NEW.version, NEW.unit_price, NEW.currency, NEW.effective_from, NEW.reason, NEW.created_by_admin_id, NEW.created_at)
        IS DISTINCT FROM ROW(OLD.id, OLD.plan, OLD.account_size, OLD.version, OLD.unit_price, OLD.currency, OLD.effective_from, OLD.reason, OLD.created_by_admin_id, OLD.created_at)
     OR NEW.status <> 'RETIRED' THEN
    RAISE EXCEPTION 'PRICE_VERSION_IMMUTABLE: a price version can only be retired' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_subscription_price_version() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER subscription_price_versions_guard BEFORE UPDATE OR DELETE ON public.subscription_price_versions FOR EACH ROW EXECUTE FUNCTION public.guard_subscription_price_version();
--> statement-breakpoint
-- Seed: the ten founder-approved evaluation prices (spec 9.1, not 0.8 x One-Step). effective_from is the founder-answer date (spec section 28, OI-13); it only orders versions.
INSERT INTO public.subscription_price_versions (id, plan, account_size, version, unit_price, status, effective_from, reason, created_at)
SELECT md5('PV-ROLLING-PRICE-' || p.plan || '-' || p.size::text || '-1')::uuid, p.plan, p.size, 1, p.price, 'PUBLISHED',
       timestamptz '2026-10-29 00:00:00+00', 'FOUNDER_APPROVED_SPEC_9_1', timestamptz '2026-10-29 00:00:00+00'
FROM (VALUES
  ('ONE_STEP', 10000::numeric, 14.99::numeric), ('ONE_STEP', 25000, 29.99), ('ONE_STEP', 50000, 49.99), ('ONE_STEP', 100000, 69.99), ('ONE_STEP', 200000, 119.99),
  ('TWO_STEP', 10000, 11.99), ('TWO_STEP', 25000, 23.99), ('TWO_STEP', 50000, 39.99), ('TWO_STEP', 100000, 55.99), ('TWO_STEP', 200000, 95.99)
) AS p(plan, size, price);
--> statement-breakpoint
-- weekly_subscriptions: explicit target relation, activation instant, price lineage (spec 8.1). All new columns nullable; NULL scope = legacy row.
ALTER TABLE "weekly_subscriptions" ADD COLUMN "scope" text;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD COLUMN "plan" text;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD COLUMN "activated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD COLUMN "price_version_id" uuid;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_price_version_fk" FOREIGN KEY ("price_version_id") REFERENCES "public"."subscription_price_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ALTER COLUMN "initial_checkout_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ALTER COLUMN "unlock_fee" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ALTER COLUMN "renewal_anchor" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" DROP CONSTRAINT "weekly_subscriptions_prices_check";
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_prices_check" CHECK ("account_size" > 0 AND "weekly_fee" > 0 AND "weekly_fee" <> 'NaN'::numeric AND ("unlock_fee" IS NULL OR "unlock_fee" = "weekly_fee" * 3) AND ("scope" IS NOT NULL OR "unlock_fee" IS NOT NULL));
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" DROP CONSTRAINT "weekly_subscriptions_calendar_check";
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_calendar_check" CHECK ("scope" IS NOT NULL OR ("renewal_anchor" IS NOT NULL AND extract(isodow FROM "renewal_anchor" AT TIME ZONE 'UTC') = 1 AND ("renewal_anchor" AT TIME ZONE 'UTC')::time = time '00:00' AND ("paid_through" IS NULL OR ("paid_through" >= "renewal_anchor" AND extract(isodow FROM "paid_through" AT TIME ZONE 'UTC') = 1 AND ("paid_through" AT TIME ZONE 'UTC')::time = time '00:00'))));
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_rolling_check" CHECK ("scope" IS NULL OR ("scope" IN ('EVALUATION', 'FUNDED') AND "plan" IS NOT NULL AND "plan" IN ('ONE_STEP', 'TWO_STEP') AND (("scope" = 'EVALUATION' AND "funded_account_id" IS NULL AND "initial_checkout_id" IS NOT NULL) OR ("scope" = 'FUNDED' AND "evaluation_challenge_id" IS NULL)) AND ("activated_at" IS NULL) = ("paid_through" IS NULL) AND ("activated_at" IS NULL OR "paid_through" > "activated_at")));
--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_legacy_columns_check" CHECK ("scope" IS NOT NULL OR ("plan" IS NULL AND "activated_at" IS NULL AND "price_version_id" IS NULL AND "initial_checkout_id" IS NOT NULL));
--> statement-breakpoint
-- Phase 3 OI-4: the paid_through index used by expiry and reconciliation scans.
CREATE INDEX "weekly_subscriptions_paid_through_idx" ON "weekly_subscriptions" ("paid_through","id") WHERE "paid_through" IS NOT NULL;
--> statement-breakpoint
-- Affiliate lifetime-tier helpers (spec 18.2). Used by CHECKs, so they are defined before any table.
CREATE FUNCTION public.affiliate_lifetime_tier(renewals bigint) RETURNS smallint LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT (CASE WHEN renewals >= 5000 THEN 7 WHEN renewals >= 2000 THEN 6 WHEN renewals >= 1000 THEN 5 WHEN renewals >= 500 THEN 4
               WHEN renewals >= 200 THEN 3 WHEN renewals >= 100 THEN 2 WHEN renewals >= 50 THEN 1 ELSE 0 END)::smallint $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.affiliate_lifetime_tier(bigint) FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.affiliate_default_rate(tier smallint) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog, public AS $$
  SELECT (ARRAY[5, 10, 15, 20, 25, 30, 35, 40])[tier + 1]::numeric $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.affiliate_default_rate(smallint) FROM PUBLIC;
--> statement-breakpoint
CREATE TABLE "affiliate_renewal_progress" (
	"affiliate_id" uuid PRIMARY KEY NOT NULL,
	"lifetime_renewals" bigint DEFAULT 0 NOT NULL,
	"achieved_tier" smallint DEFAULT 0 NOT NULL,
	"commission_recognized" numeric(24, 8) DEFAULT 0 NOT NULL,
	"withdrawal_reserved" numeric(24, 8) DEFAULT 0 NOT NULL,
	"withdrawal_paid" numeric(24, 8) DEFAULT 0 NOT NULL,
	"policy_version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "affiliate_renewal_progress_affiliate_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "affiliate_renewal_progress_count_check" CHECK ("lifetime_renewals" >= 0 AND "version" >= 0 AND "policy_version" = 1),
	CONSTRAINT "affiliate_renewal_progress_tier_check" CHECK ("achieved_tier" = public.affiliate_lifetime_tier("lifetime_renewals")),
	CONSTRAINT "affiliate_renewal_progress_money_check" CHECK ("commission_recognized" >= 0 AND "withdrawal_reserved" >= 0 AND "withdrawal_paid" >= 0 AND "commission_recognized" <> 'NaN'::numeric AND "withdrawal_reserved" <> 'NaN'::numeric AND "withdrawal_paid" <> 'NaN'::numeric AND "commission_recognized" >= "withdrawal_reserved" + "withdrawal_paid")
);
--> statement-breakpoint
CREATE FUNCTION public.guard_affiliate_progress() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR NEW.affiliate_id <> OLD.affiliate_id OR NEW.lifetime_renewals < OLD.lifetime_renewals
     OR NEW.commission_recognized < OLD.commission_recognized OR NEW.withdrawal_paid < OLD.withdrawal_paid OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'AFFILIATE_PROGRESS_MONOTONE: counts and totals only grow; corrections are appended as events' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_affiliate_progress() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_renewal_progress_guard BEFORE UPDATE OR DELETE ON public.affiliate_renewal_progress FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_progress();
--> statement-breakpoint
CREATE TABLE "affiliate_attribution_periods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"affiliate_code_id" uuid NOT NULL,
	"buyer_user_id" uuid NOT NULL,
	"code_used" text NOT NULL,
	"source" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"superseded_by_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "affiliate_attribution_periods_source_check" CHECK ("source" IN ('CHECKOUT', 'CODE_ENTRY')),
	CONSTRAINT "affiliate_attribution_periods_expiry_check" CHECK ("expires_at" = "recorded_at" + interval '2160 hours'),
	CONSTRAINT "affiliate_attribution_periods_superseded_check" CHECK (("superseded_at" IS NULL) = ("superseded_by_id" IS NULL) AND ("superseded_at" IS NULL OR "superseded_at" >= "recorded_at"))
);
--> statement-breakpoint
ALTER TABLE "affiliate_attribution_periods" ADD CONSTRAINT "affiliate_attribution_periods_affiliate_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_attribution_periods" ADD CONSTRAINT "affiliate_attribution_periods_code_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_attribution_periods" ADD CONSTRAINT "affiliate_attribution_periods_buyer_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_attribution_periods" ADD CONSTRAINT "affiliate_attribution_periods_superseded_by_fk" FOREIGN KEY ("superseded_by_id") REFERENCES "public"."affiliate_attribution_periods"("id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_attribution_periods_current_unique" ON "affiliate_attribution_periods" ("buyer_user_id") WHERE "superseded_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "affiliate_attribution_periods_affiliate_idx" ON "affiliate_attribution_periods" ("affiliate_id","recorded_at");
--> statement-breakpoint
CREATE FUNCTION public.guard_affiliate_attribution() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE profile_user uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT p.user_id INTO profile_user FROM public.affiliate_codes c JOIN public.affiliate_profiles p ON p.id = c.affiliate_id
     WHERE c.id = NEW.affiliate_code_id AND c.affiliate_id = NEW.affiliate_id AND c.status = 'ACTIVE' AND p.status = 'ACTIVE';
    IF profile_user IS NULL THEN RAISE EXCEPTION 'ATTRIBUTION_CODE_INVALID' USING ERRCODE = '23514'; END IF;
    IF profile_user = NEW.buyer_user_id THEN RAISE EXCEPTION 'ATTRIBUTION_SELF_REFERRAL' USING ERRCODE = '23514'; END IF;
    NEW.recorded_at := public.prop_venturas_risk_now();
    NEW.expires_at := NEW.recorded_at + interval '2160 hours';
    NEW.created_at := NEW.recorded_at;
    NEW.superseded_at := NULL;
    NEW.superseded_by_id := NULL;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.superseded_at IS NOT NULL
     OR ROW(NEW.id, NEW.affiliate_id, NEW.affiliate_code_id, NEW.buyer_user_id, NEW.code_used, NEW.source, NEW.recorded_at, NEW.expires_at, NEW.created_at)
        IS DISTINCT FROM ROW(OLD.id, OLD.affiliate_id, OLD.affiliate_code_id, OLD.buyer_user_id, OLD.code_used, OLD.source, OLD.recorded_at, OLD.expires_at, OLD.created_at)
     OR NEW.superseded_by_id IS NULL THEN
    RAISE EXCEPTION 'ATTRIBUTION_IMMUTABLE: a period can only be superseded once' USING ERRCODE = '23514';
  END IF;
  NEW.superseded_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_affiliate_attribution() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_attribution_periods_guard BEFORE INSERT OR UPDATE OR DELETE ON public.affiliate_attribution_periods FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_attribution();
--> statement-breakpoint
CREATE TABLE "affiliate_commission_overrides" (
	"id" uuid PRIMARY KEY NOT NULL,
	"affiliate_code_id" uuid NOT NULL,
	"category" text DEFAULT 'ORDINARY_RENEWAL' NOT NULL,
	"version_number" integer NOT NULL,
	"active" boolean NOT NULL,
	"rate_pct" numeric(12, 8),
	"effective_from" timestamp with time zone NOT NULL,
	"superseded_at" timestamp with time zone,
	"reason" text NOT NULL,
	"source" text NOT NULL,
	"created_by_admin_id" uuid,
	"audit_event_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "affiliate_commission_overrides_unique" UNIQUE("affiliate_code_id","category","version_number"),
	CONSTRAINT "affiliate_commission_overrides_category_check" CHECK ("category" = 'ORDINARY_RENEWAL'),
	CONSTRAINT "affiliate_commission_overrides_rate_check" CHECK ("version_number" >= 1 AND ("active" = ("rate_pct" IS NOT NULL)) AND ("rate_pct" IS NULL OR ("rate_pct" BETWEEN 0 AND 100 AND "rate_pct" <> 'NaN'::numeric))),
	CONSTRAINT "affiliate_commission_overrides_source_check" CHECK (("source" = 'ADMIN' AND "created_by_admin_id" IS NOT NULL AND "audit_event_id" IS NOT NULL) OR "source" = 'PROFILE_ADOPTION'),
	CONSTRAINT "affiliate_commission_overrides_reason_check" CHECK (length("reason") BETWEEN 3 AND 1000)
);
--> statement-breakpoint
ALTER TABLE "affiliate_commission_overrides" ADD CONSTRAINT "affiliate_commission_overrides_code_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_overrides" ADD CONSTRAINT "affiliate_commission_overrides_admin_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_overrides" ADD CONSTRAINT "affiliate_commission_overrides_audit_fk" FOREIGN KEY ("audit_event_id") REFERENCES "public"."admin_audit_events"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_commission_overrides_current_unique" ON "affiliate_commission_overrides" ("affiliate_code_id","category") WHERE "superseded_at" IS NULL;
--> statement-breakpoint
-- Generic append-only guard: a row is immutable except superseded_at moving NULL -> a value, once.
CREATE FUNCTION public.guard_append_only_with_supersede() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
     OR (to_jsonb(NEW) - 'superseded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at') THEN
    RAISE EXCEPTION 'VERSIONED_ROW_IMMUTABLE: % rows are append-only; only superseded_at may be set, once', TG_TABLE_NAME USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_append_only_with_supersede() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_commission_overrides_guard BEFORE UPDATE OR DELETE ON public.affiliate_commission_overrides FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_with_supersede();
--> statement-breakpoint
CREATE TABLE "affiliate_category_policy_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"version_number" integer NOT NULL,
	"status" text NOT NULL,
	"multiweek_first_purchase_allocation" jsonb,
	"first_funded_activation_category" text,
	"reactivation_counts_toward_renewals" boolean,
	"reason" text NOT NULL,
	"drafted_by_admin_id" uuid NOT NULL,
	"activated_by_admin_id" uuid,
	"activation_audit_event_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"activated_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "affiliate_category_policy_versions_version_number_unique" UNIQUE("version_number"),
	CONSTRAINT "affiliate_category_policy_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'SUPERSEDED') AND "version_number" >= 1 AND (("status" = 'DRAFT' AND "activated_at" IS NULL AND "superseded_at" IS NULL AND "activated_by_admin_id" IS NULL) OR ("status" = 'ACTIVE' AND "activated_at" IS NOT NULL AND "superseded_at" IS NULL AND "activated_by_admin_id" IS NOT NULL AND "activation_audit_event_id" IS NOT NULL) OR ("status" = 'SUPERSEDED' AND "activated_at" IS NOT NULL AND "superseded_at" IS NOT NULL))),
	CONSTRAINT "affiliate_category_policy_values_check" CHECK (("multiweek_first_purchase_allocation" IS NULL OR jsonb_typeof("multiweek_first_purchase_allocation") = 'object') AND ("first_funded_activation_category" IS NULL OR "first_funded_activation_category" IN ('FIRST_PURCHASE', 'ORDINARY_RENEWAL', 'REACTIVATION')))
);
--> statement-breakpoint
ALTER TABLE "affiliate_category_policy_versions" ADD CONSTRAINT "affiliate_category_policy_drafted_by_fk" FOREIGN KEY ("drafted_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_category_policy_versions" ADD CONSTRAINT "affiliate_category_policy_activated_by_fk" FOREIGN KEY ("activated_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_category_policy_versions" ADD CONSTRAINT "affiliate_category_policy_audit_fk" FOREIGN KEY ("activation_audit_event_id") REFERENCES "public"."admin_audit_events"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_category_policy_active_unique" ON "affiliate_category_policy_versions" ((1)) WHERE "status" = 'ACTIVE';
--> statement-breakpoint
-- DRAFT content is editable; DRAFT -> ACTIVE -> SUPERSEDED only; ACTIVE content is immutable; DELETE refused.
CREATE FUNCTION public.guard_affiliate_category_policy_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'CATEGORY_POLICY_IMMUTABLE: versions are never deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'DRAFT' THEN
    IF NEW.status NOT IN ('DRAFT', 'ACTIVE')
       OR ROW(NEW.id, NEW.version_number, NEW.drafted_by_admin_id, NEW.created_at) IS DISTINCT FROM ROW(OLD.id, OLD.version_number, OLD.drafted_by_admin_id, OLD.created_at) THEN
      RAISE EXCEPTION 'CATEGORY_POLICY_IMMUTABLE: invalid draft change' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'ACTIVE' AND NEW.status = 'SUPERSEDED'
     AND ROW(NEW.id, NEW.version_number, NEW.multiweek_first_purchase_allocation, NEW.first_funded_activation_category, NEW.reactivation_counts_toward_renewals, NEW.reason,
             NEW.drafted_by_admin_id, NEW.activated_by_admin_id, NEW.activation_audit_event_id, NEW.created_at, NEW.activated_at)
        IS NOT DISTINCT FROM
        ROW(OLD.id, OLD.version_number, OLD.multiweek_first_purchase_allocation, OLD.first_funded_activation_category, OLD.reactivation_counts_toward_renewals, OLD.reason,
             OLD.drafted_by_admin_id, OLD.activated_by_admin_id, OLD.activation_audit_event_id, OLD.created_at, OLD.activated_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'CATEGORY_POLICY_IMMUTABLE: an active or superseded version can only be superseded' USING ERRCODE = '23514';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_affiliate_category_policy_version() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_category_policy_versions_guard BEFORE UPDATE OR DELETE ON public.affiliate_category_policy_versions FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_category_policy_version();
--> statement-breakpoint
CREATE TABLE "affiliate_discount_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"affiliate_code_id" uuid,
	"version_number" integer NOT NULL,
	"status" text NOT NULL,
	"discount_type" text,
	"value" numeric(24, 8),
	"cap_kind" text,
	"cap_usd" numeric(24, 8),
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"eligible_plans" text[],
	"eligible_sizes" numeric(24, 8)[],
	"eligible_purposes" text[],
	"reason" text NOT NULL,
	"drafted_by_admin_id" uuid NOT NULL,
	"activated_by_admin_id" uuid,
	"activation_audit_event_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"activated_at" timestamp with time zone,
	"superseded_at" timestamp with time zone,
	CONSTRAINT "affiliate_discount_versions_scope_check" CHECK ("scope" IN ('GLOBAL', 'CODE') AND (("scope" = 'GLOBAL') = ("affiliate_code_id" IS NULL)) AND "version_number" >= 1),
	CONSTRAINT "affiliate_discount_versions_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'SUPERSEDED', 'DISABLED') AND (("status" = 'DRAFT') = ("activated_at" IS NULL)) AND (("status" IN ('SUPERSEDED', 'DISABLED')) = ("superseded_at" IS NOT NULL)) AND (("status" = 'DRAFT') OR ("activated_by_admin_id" IS NOT NULL AND "activation_audit_event_id" IS NOT NULL))),
	CONSTRAINT "affiliate_discount_versions_complete_check" CHECK ("status" = 'DRAFT' OR ("discount_type" IS NOT NULL AND "discount_type" IN ('PERCENTAGE', 'FIXED') AND "value" IS NOT NULL AND "value" > 0 AND "value" <> 'NaN'::numeric AND ("discount_type" = 'FIXED' OR "value" <= 100) AND "cap_kind" IS NOT NULL AND "cap_kind" IN ('NONE', 'USD_MAX') AND (("cap_kind" = 'USD_MAX') = ("cap_usd" IS NOT NULL)) AND ("cap_usd" IS NULL OR "cap_usd" > 0) AND ("discount_type" = 'PERCENTAGE' OR "cap_kind" = 'NONE') AND "valid_from" IS NOT NULL AND ("valid_until" IS NULL OR "valid_until" > "valid_from") AND "eligible_plans" IS NOT NULL AND cardinality("eligible_plans") > 0 AND "eligible_plans" <@ ARRAY['ONE_STEP', 'TWO_STEP'] AND "eligible_sizes" IS NOT NULL AND cardinality("eligible_sizes") > 0 AND "eligible_sizes" <@ ARRAY[10000, 25000, 50000, 100000, 200000]::numeric[] AND "eligible_purposes" IS NOT NULL AND cardinality("eligible_purposes") > 0 AND "eligible_purposes" <@ ARRAY['PURCHASE', 'RENEWAL', 'REACTIVATION']))
);
--> statement-breakpoint
ALTER TABLE "affiliate_discount_versions" ADD CONSTRAINT "affiliate_discount_versions_code_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_discount_versions" ADD CONSTRAINT "affiliate_discount_versions_drafted_by_fk" FOREIGN KEY ("drafted_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_discount_versions" ADD CONSTRAINT "affiliate_discount_versions_activated_by_fk" FOREIGN KEY ("activated_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_discount_versions" ADD CONSTRAINT "affiliate_discount_versions_audit_fk" FOREIGN KEY ("activation_audit_event_id") REFERENCES "public"."admin_audit_events"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_discount_versions_number_unique" ON "affiliate_discount_versions" ("scope", COALESCE("affiliate_code_id", '00000000-0000-0000-0000-000000000000'::uuid), "version_number");
--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_discount_versions_active_unique" ON "affiliate_discount_versions" ("scope", COALESCE("affiliate_code_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "status" = 'ACTIVE';
--> statement-breakpoint
-- DRAFT content is editable; DRAFT -> ACTIVE; ACTIVE -> SUPERSEDED | DISABLED with content unchanged; DELETE refused.
CREATE FUNCTION public.guard_affiliate_discount_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DISCOUNT_VERSION_IMMUTABLE: versions are never deleted' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'DRAFT' THEN
    IF NEW.status NOT IN ('DRAFT', 'ACTIVE')
       OR ROW(NEW.id, NEW.scope, NEW.affiliate_code_id, NEW.version_number, NEW.drafted_by_admin_id, NEW.created_at)
          IS DISTINCT FROM ROW(OLD.id, OLD.scope, OLD.affiliate_code_id, OLD.version_number, OLD.drafted_by_admin_id, OLD.created_at) THEN
      RAISE EXCEPTION 'DISCOUNT_VERSION_IMMUTABLE: invalid draft change' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'ACTIVE' AND NEW.status IN ('SUPERSEDED', 'DISABLED')
     AND ROW(NEW.id, NEW.scope, NEW.affiliate_code_id, NEW.version_number, NEW.discount_type, NEW.value, NEW.cap_kind, NEW.cap_usd, NEW.valid_from, NEW.valid_until,
             NEW.eligible_plans, NEW.eligible_sizes, NEW.eligible_purposes, NEW.reason, NEW.drafted_by_admin_id, NEW.activated_by_admin_id, NEW.activation_audit_event_id,
             NEW.created_at, NEW.activated_at)
        IS NOT DISTINCT FROM
        ROW(OLD.id, OLD.scope, OLD.affiliate_code_id, OLD.version_number, OLD.discount_type, OLD.value, OLD.cap_kind, OLD.cap_usd, OLD.valid_from, OLD.valid_until,
             OLD.eligible_plans, OLD.eligible_sizes, OLD.eligible_purposes, OLD.reason, OLD.drafted_by_admin_id, OLD.activated_by_admin_id, OLD.activation_audit_event_id,
             OLD.created_at, OLD.activated_at) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'DISCOUNT_VERSION_IMMUTABLE: an active version can only be superseded or disabled' USING ERRCODE = '23514';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_affiliate_discount_version() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_discount_versions_guard BEFORE UPDATE OR DELETE ON public.affiliate_discount_versions FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_discount_version();
--> statement-breakpoint
-- billing_obligations: immutable rolling quote. NULL purchased_weeks = legacy row.
ALTER TABLE "billing_obligations" ALTER COLUMN "period_start" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ALTER COLUMN "period_end" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ALTER COLUMN "deadline" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "purchased_weeks" integer;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "duration_seconds" bigint;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "unit_price" numeric(24, 8);
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "price_version_id" uuid;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "discount_source" text;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "affiliate_discount_version_id" uuid;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "attribution_period_id" uuid;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "commission_category" text;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "override_state" text;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "override_version_id" uuid;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "override_rate" numeric(12, 8);
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "category_policy_version_id" uuid;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "request_fingerprint" text;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "review_reason" text;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "review_release_audit_event_id" uuid;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_price_version_fk" FOREIGN KEY ("price_version_id") REFERENCES "public"."subscription_price_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_release_audit_fk" FOREIGN KEY ("review_release_audit_event_id") REFERENCES "public"."admin_audit_events"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_affiliate_discount_version_fk" FOREIGN KEY ("affiliate_discount_version_id") REFERENCES "public"."affiliate_discount_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_attribution_period_fk" FOREIGN KEY ("attribution_period_id") REFERENCES "public"."affiliate_attribution_periods"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_override_version_fk" FOREIGN KEY ("override_version_id") REFERENCES "public"."affiliate_commission_overrides"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_category_policy_version_fk" FOREIGN KEY ("category_policy_version_id") REFERENCES "public"."affiliate_category_policy_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_obligations" DROP CONSTRAINT "billing_obligations_calendar_check";
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_calendar_check" CHECK ("purchased_weeks" IS NOT NULL OR ("period_start" IS NOT NULL AND "period_end" IS NOT NULL AND "deadline" IS NOT NULL AND "period_end" = "period_start" + interval '168 hours' AND "deadline" = "period_start" AND extract(isodow FROM "period_start" AT TIME ZONE 'UTC') = 1 AND ("period_start" AT TIME ZONE 'UTC')::time = time '00:00'));
--> statement-breakpoint
ALTER TABLE "billing_obligations" DROP CONSTRAINT "billing_obligations_amount_check";
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_amount_check" CHECK ("amount" >= 0 AND "discount_amount" >= 0 AND "amount" <> 'NaN'::numeric AND "discount_amount" <> 'NaN'::numeric AND "amount" + "discount_amount" = COALESCE("base_amount", "amount") AND (("purchased_weeks" IS NULL AND "commission_basis" > 0 AND (("purpose" = 'FUNDED_UNLOCK' AND COALESCE("base_amount", "amount") = "commission_basis" * 3) OR ("purpose" <> 'FUNDED_UNLOCK' AND COALESCE("base_amount", "amount") = "commission_basis"))) OR ("purchased_weeks" IS NOT NULL AND "commission_basis" = "amount")));
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_rolling_check" CHECK ("purchased_weeks" IS NULL OR ("purchased_weeks" >= 1 AND "duration_seconds" IS NOT NULL AND "duration_seconds" = "purchased_weeks"::bigint * 604800 AND "unit_price" IS NOT NULL AND "unit_price" > 0 AND "unit_price" <> 'NaN'::numeric AND "price_version_id" IS NOT NULL AND COALESCE("base_amount", "amount") = "unit_price" * "purchased_weeks" AND "purpose" IN ('SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL') AND "period_start" IS NULL AND "period_end" IS NULL AND "deadline" IS NULL AND "waived_from" IS NULL AND "commission_category" IS NOT NULL AND "commission_category" IN ('FIRST_PURCHASE', 'FIRST_PURCHASE_MULTIWEEK', 'ORDINARY_RENEWAL', 'REACTIVATION') AND "override_state" IS NOT NULL AND "override_state" IN ('NONE', 'APPLIED') AND (("override_state" = 'APPLIED') = ("override_version_id" IS NOT NULL AND "override_rate" IS NOT NULL)) AND ("override_rate" IS NULL OR "override_rate" BETWEEN 0 AND 100) AND "discount_source" IS NOT NULL AND "discount_source" IN ('NONE', 'COUPON', 'AFFILIATE_GLOBAL', 'AFFILIATE_CODE') AND (("discount_source" IN ('AFFILIATE_GLOBAL', 'AFFILIATE_CODE')) = ("affiliate_discount_version_id" IS NOT NULL)) AND (("discount_source" = 'NONE') = ("discount_amount" = 0)) AND ("affiliate_code_id" IS NULL) = ("attribution_period_id" IS NULL) AND "request_fingerprint" IS NOT NULL AND "request_fingerprint" ~ '^[0-9a-f]{64}$'));
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_legacy_columns_check" CHECK ("purchased_weeks" IS NOT NULL OR ("duration_seconds" IS NULL AND "unit_price" IS NULL AND "price_version_id" IS NULL AND "discount_source" IS NULL AND "affiliate_discount_version_id" IS NULL AND "attribution_period_id" IS NULL AND "commission_category" IS NULL AND "override_state" IS NULL AND "override_version_id" IS NULL AND "override_rate" IS NULL AND "category_policy_version_id" IS NULL AND "request_fingerprint" IS NULL AND "review_reason" IS NULL AND "review_release_audit_event_id" IS NULL));
--> statement-breakpoint
-- billing_periods: immutable allocated grants (design section 4.4).
ALTER TABLE "billing_periods" ADD COLUMN "kind" text;
--> statement-breakpoint
ALTER TABLE "billing_periods" ADD COLUMN "purchased_weeks" integer;
--> statement-breakpoint
ALTER TABLE "billing_periods" ADD COLUMN "duration_seconds" bigint;
--> statement-breakpoint
ALTER TABLE "billing_periods" ADD COLUMN "activated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "billing_periods" ADD COLUMN "previous_paid_through" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "billing_periods" ADD COLUMN "ledger_transaction_id" uuid;
--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_ledger_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "billing_periods" DROP CONSTRAINT "billing_periods_calendar_check";
--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_calendar_check" CHECK (("kind" IS NULL AND "period_end" = "period_start" + interval '168 hours' AND "purchased_weeks" IS NULL AND "duration_seconds" IS NULL AND "activated_at" IS NULL AND "previous_paid_through" IS NULL AND "ledger_transaction_id" IS NULL) OR ("kind" IN ('INITIAL', 'ADVANCE', 'LATE') AND "purchased_weeks" IS NOT NULL AND "purchased_weeks" >= 1 AND "duration_seconds" IS NOT NULL AND "duration_seconds" = "purchased_weeks"::bigint * 604800 AND "period_end" = "period_start" + ("duration_seconds" * interval '1 second') AND "activated_at" IS NOT NULL AND ("payment_id" IS NULL OR "ledger_transaction_id" IS NOT NULL) AND (("kind" = 'INITIAL' AND "previous_paid_through" IS NULL AND "period_start" = "activated_at") OR ("kind" = 'ADVANCE' AND "previous_paid_through" IS NOT NULL AND "previous_paid_through" > "activated_at" AND "period_start" = "previous_paid_through") OR ("kind" = 'LATE' AND "previous_paid_through" IS NOT NULL AND "previous_paid_through" <= "activated_at" AND "period_start" = "activated_at"))));
--> statement-breakpoint
CREATE TABLE "affiliate_discount_redemptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"obligation_id" uuid NOT NULL,
	"discount_version_id" uuid NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"state" text NOT NULL,
	"payment_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "affiliate_discount_redemptions_obligation_id_unique" UNIQUE("obligation_id"),
	CONSTRAINT "affiliate_discount_redemptions_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "affiliate_discount_redemptions_check" CHECK ("amount" > 0 AND "amount" <> 'NaN'::numeric AND "state" IN ('RESERVED', 'COMMITTED', 'RELEASED') AND (("state" = 'COMMITTED') = ("payment_id" IS NOT NULL)) AND (("state" = 'RESERVED') = ("resolved_at" IS NULL)))
);
--> statement-breakpoint
ALTER TABLE "affiliate_discount_redemptions" ADD CONSTRAINT "affiliate_discount_redemptions_obligation_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_discount_redemptions" ADD CONSTRAINT "affiliate_discount_redemptions_version_fk" FOREIGN KEY ("discount_version_id") REFERENCES "public"."affiliate_discount_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_discount_redemptions" ADD CONSTRAINT "affiliate_discount_redemptions_payment_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- INSERT only as RESERVED; UPDATE only RESERVED -> COMMITTED (payment CONFIRMED for the same obligation) or RESERVED -> RELEASED; DELETE refused.
CREATE FUNCTION public.guard_affiliate_discount_redemption() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'RESERVED' THEN
      RAISE EXCEPTION 'DISCOUNT_REDEMPTION_STATE: a redemption starts RESERVED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' OR OLD.state <> 'RESERVED'
     OR ROW(NEW.id, NEW.obligation_id, NEW.discount_version_id, NEW.amount, NEW.created_at)
        IS DISTINCT FROM ROW(OLD.id, OLD.obligation_id, OLD.discount_version_id, OLD.amount, OLD.created_at) THEN
    RAISE EXCEPTION 'DISCOUNT_REDEMPTION_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW.state = 'COMMITTED' THEN
    IF NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id = NEW.payment_id AND p.billing_obligation_id = NEW.obligation_id AND p.status = 'CONFIRMED') THEN
      RAISE EXCEPTION 'DISCOUNT_REDEMPTION_PAYMENT_REQUIRED' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.state <> 'RELEASED' THEN
    RAISE EXCEPTION 'DISCOUNT_REDEMPTION_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_affiliate_discount_redemption() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_discount_redemptions_guard BEFORE INSERT OR UPDATE OR DELETE ON public.affiliate_discount_redemptions FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_discount_redemption();
--> statement-breakpoint
CREATE TABLE "affiliate_commission_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"allocation_key" text NOT NULL,
	"event_kind" text NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"affiliate_code_id" uuid NOT NULL,
	"attribution_period_id" uuid NOT NULL,
	"category" text NOT NULL,
	"allocated_weeks" integer NOT NULL,
	"counted_weeks" integer NOT NULL,
	"count_before" bigint NOT NULL,
	"count_after" bigint NOT NULL,
	"tier_before" smallint NOT NULL,
	"tier_after" smallint NOT NULL,
	"default_rate" numeric(12, 8) NOT NULL,
	"override_rate" numeric(12, 8),
	"effective_rate" numeric(12, 8) NOT NULL,
	"basis" numeric(24, 8) NOT NULL,
	"commission_amount" numeric(24, 8) NOT NULL,
	"policy_version" integer NOT NULL,
	"override_version_id" uuid,
	"category_policy_version_id" uuid,
	"ledger_transaction_id" uuid,
	"recognized_at" timestamp with time zone NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "affiliate_commission_events_unique" UNIQUE("payment_id","allocation_key","event_kind"),
	CONSTRAINT "affiliate_commission_events_shape_check" CHECK ("event_kind" = 'RECOGNITION' AND length("allocation_key") BETWEEN 1 AND 80 AND "policy_version" = 1 AND "category" IN ('FIRST_PURCHASE', 'ORDINARY_RENEWAL', 'REACTIVATION') AND "allocated_weeks" >= 1 AND "counted_weeks" BETWEEN 0 AND "allocated_weeks" AND "available_at" = "recognized_at" AND ("override_rate" IS NULL) = ("override_version_id" IS NULL) AND (("commission_amount" > 0) = ("ledger_transaction_id" IS NOT NULL))),
	CONSTRAINT "affiliate_commission_events_count_check" CHECK ("count_before" >= 0 AND "count_after" = "count_before" + "counted_weeks" AND "tier_before" = public.affiliate_lifetime_tier("count_before") AND "tier_after" = public.affiliate_lifetime_tier("count_after") AND "default_rate" = public.affiliate_default_rate("tier_before")),
	CONSTRAINT "affiliate_commission_events_rate_check" CHECK (("category" = 'FIRST_PURCHASE' AND "effective_rate" = 40 AND "override_rate" IS NULL AND "counted_weeks" = 0) OR ("category" = 'REACTIVATION' AND "effective_rate" = 10 AND "override_rate" IS NULL AND ("counted_weeks" = 0 OR "counted_weeks" = "allocated_weeks")) OR ("category" = 'ORDINARY_RENEWAL' AND "effective_rate" = COALESCE("override_rate", "default_rate") AND "counted_weeks" = "allocated_weeks")),
	CONSTRAINT "affiliate_commission_events_amount_check" CHECK ("effective_rate" BETWEEN 0 AND 100 AND "basis" >= 0 AND "basis" <> 'NaN'::numeric AND "commission_amount" = round("basis" * "effective_rate" / 100, 8))
);
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_payment_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_obligation_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_affiliate_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_code_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_attribution_fk" FOREIGN KEY ("attribution_period_id") REFERENCES "public"."affiliate_attribution_periods"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_override_fk" FOREIGN KEY ("override_version_id") REFERENCES "public"."affiliate_commission_overrides"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_category_policy_fk" FOREIGN KEY ("category_policy_version_id") REFERENCES "public"."affiliate_category_policy_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_commission_events" ADD CONSTRAINT "affiliate_commission_events_ledger_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "affiliate_commission_events_affiliate_idx" ON "affiliate_commission_events" ("affiliate_id","recognized_at");
--> statement-breakpoint
CREATE TRIGGER affiliate_commission_events_immutable BEFORE UPDATE OR DELETE ON public.affiliate_commission_events FOR EACH ROW EXECUTE FUNCTION public.prop_venturas_billing_immutable();
--> statement-breakpoint
CREATE FUNCTION public.apply_commission_event() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.weekly_affiliate_commissions w WHERE w.payment_id = NEW.payment_id) THEN
    RAISE EXCEPTION 'COMMISSION_SINGLE_OWNER: payment already recognized by the legacy table' USING ERRCODE = '23514';
  END IF;
  UPDATE public.affiliate_renewal_progress
     SET lifetime_renewals = lifetime_renewals + NEW.counted_weeks,
         achieved_tier = public.affiliate_lifetime_tier(lifetime_renewals + NEW.counted_weeks),
         commission_recognized = commission_recognized + NEW.commission_amount,
         updated_at = NEW.recognized_at, version = version + 1
   WHERE affiliate_id = NEW.affiliate_id AND lifetime_renewals = NEW.count_before;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AFFILIATE_PROGRESS_STALE' USING ERRCODE = '40001';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.apply_commission_event() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_commission_events_apply AFTER INSERT ON public.affiliate_commission_events FOR EACH ROW EXECUTE FUNCTION public.apply_commission_event();
--> statement-breakpoint
CREATE FUNCTION public.guard_legacy_commission_single_owner() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.affiliate_commission_events e WHERE e.payment_id = NEW.payment_id) THEN
    RAISE EXCEPTION 'COMMISSION_SINGLE_OWNER: payment already recognized by the rolling table' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_legacy_commission_single_owner() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER weekly_affiliate_commissions_single_owner BEFORE INSERT ON public.weekly_affiliate_commissions FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_commission_single_owner();
--> statement-breakpoint
-- Deferred allocation total: SUM(basis) of a payment's events must equal the obligation's commission_basis.
CREATE FUNCTION public.assert_commission_allocation_total() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF (SELECT sum(e.basis) FROM public.affiliate_commission_events e WHERE e.payment_id = NEW.payment_id)
     IS DISTINCT FROM (SELECT o.commission_basis FROM public.billing_obligations o WHERE o.id = NEW.obligation_id) THEN
    RAISE EXCEPTION 'COMMISSION_ALLOCATION_TOTAL' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.assert_commission_allocation_total() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER affiliate_commission_events_total AFTER INSERT ON public.affiliate_commission_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_commission_allocation_total();
--> statement-breakpoint
CREATE TABLE "affiliate_withdrawal_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"destination_network" text NOT NULL,
	"destination_asset" text NOT NULL,
	"wallet_address_encrypted" text NOT NULL,
	"wallet_normalized_hash" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_admin_id" uuid,
	"decision_reason" text,
	"settled_at" timestamp with time zone,
	"settlement_reference" text,
	"ledger_transaction_id" uuid,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "affiliate_withdrawal_requests_settlement_reference_unique" UNIQUE("settlement_reference"),
	CONSTRAINT "affiliate_withdrawal_requests_ledger_transaction_id_unique" UNIQUE("ledger_transaction_id"),
	CONSTRAINT "affiliate_withdrawal_requests_key_unique" UNIQUE("affiliate_id","idempotency_key"),
	CONSTRAINT "affiliate_withdrawal_requests_amount_check" CHECK ("amount" >= 100 AND "amount" <> 'NaN'::numeric AND "version" >= 0),
	CONSTRAINT "affiliate_withdrawal_requests_status_check" CHECK ("status" IN ('REQUESTED', 'APPROVED', 'REJECTED', 'PAYMENT_UNKNOWN', 'PAID') AND "request_fingerprint" ~ '^[0-9a-f]{64}$' AND (("status" = 'REQUESTED') = ("decided_at" IS NULL)) AND (("status" = 'REJECTED') <= ("decision_reason" IS NOT NULL)) AND (("status" = 'PAID') = ("settled_at" IS NOT NULL AND "settlement_reference" IS NOT NULL AND "ledger_transaction_id" IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "affiliate_withdrawal_requests" ADD CONSTRAINT "affiliate_withdrawal_requests_affiliate_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_withdrawal_requests" ADD CONSTRAINT "affiliate_withdrawal_requests_decided_by_fk" FOREIGN KEY ("decided_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_withdrawal_requests" ADD CONSTRAINT "affiliate_withdrawal_requests_ledger_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "affiliate_withdrawal_requests_status_idx" ON "affiliate_withdrawal_requests" ("status","requested_at");
--> statement-breakpoint
CREATE TABLE "affiliate_withdrawal_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"withdrawal_id" uuid NOT NULL,
	"attempt_number" integer NOT NULL,
	"outcome" text NOT NULL,
	"provider_reference" text,
	"evidence_fingerprint" text NOT NULL,
	"recorded_by_admin_id" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"safe_note" text,
	CONSTRAINT "affiliate_withdrawal_attempts_unique" UNIQUE("withdrawal_id","attempt_number"),
	CONSTRAINT "affiliate_withdrawal_attempts_check" CHECK ("attempt_number" >= 1 AND "outcome" IN ('SENT_UNCONFIRMED', 'CONFIRMED', 'NOT_SENT_PROVEN') AND "evidence_fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "affiliate_withdrawal_attempts" ADD CONSTRAINT "affiliate_withdrawal_attempts_withdrawal_fk" FOREIGN KEY ("withdrawal_id") REFERENCES "public"."affiliate_withdrawal_requests"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "affiliate_withdrawal_attempts" ADD CONSTRAINT "affiliate_withdrawal_attempts_admin_fk" FOREIGN KEY ("recorded_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "affiliate_withdrawal_attempts_provider_reference_unique" ON "affiliate_withdrawal_attempts" ("provider_reference") WHERE "provider_reference" IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER affiliate_withdrawal_attempts_append_only BEFORE UPDATE OR DELETE ON public.affiliate_withdrawal_attempts FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
-- Withdrawal guard: immutable request body; REQUESTED->APPROVED|REJECTED, APPROVED->PAID|PAYMENT_UNKNOWN|REJECTED, PAYMENT_UNKNOWN->PAID|REJECTED; PAID and REJECTED are final;
-- REJECTED from PAYMENT_UNKNOWN requires an attempt row proving NOT_SENT_PROVEN; version moves by exactly one.
CREATE FUNCTION public.guard_affiliate_withdrawal() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR (to_jsonb(NEW) - ARRAY['status', 'decided_at', 'decided_by_admin_id', 'decision_reason', 'settled_at', 'settlement_reference', 'ledger_transaction_id', 'version'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_at', 'decided_by_admin_id', 'decision_reason', 'settled_at', 'settlement_reference', 'ledger_transaction_id', 'version'])
     OR NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'AFFILIATE_WITHDRAWAL_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NOT ((OLD.status = 'REQUESTED' AND NEW.status IN ('APPROVED', 'REJECTED'))
       OR (OLD.status = 'APPROVED' AND NEW.status IN ('PAID', 'PAYMENT_UNKNOWN', 'REJECTED'))
       OR (OLD.status = 'PAYMENT_UNKNOWN' AND NEW.status IN ('PAID', 'REJECTED'))) THEN
    RAISE EXCEPTION 'AFFILIATE_WITHDRAWAL_TRANSITION: % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'PAYMENT_UNKNOWN' AND NEW.status = 'REJECTED'
     AND NOT EXISTS (SELECT 1 FROM public.affiliate_withdrawal_attempts a WHERE a.withdrawal_id = OLD.id AND a.outcome = 'NOT_SENT_PROVEN') THEN
    RAISE EXCEPTION 'AFFILIATE_WITHDRAWAL_NOT_SENT_PROOF_REQUIRED' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IN ('APPROVED', 'REJECTED') AND NEW.decided_by_admin_id IS NULL AND OLD.status = 'REQUESTED' THEN
    RAISE EXCEPTION 'AFFILIATE_WITHDRAWAL_DECIDER_REQUIRED' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_affiliate_withdrawal() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_withdrawal_requests_guard BEFORE UPDATE OR DELETE ON public.affiliate_withdrawal_requests FOR EACH ROW EXECUTE FUNCTION public.guard_affiliate_withdrawal();
--> statement-breakpoint
CREATE FUNCTION public.apply_withdrawal_counters() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE reserve_delta numeric := 0; paid_delta numeric := 0;
BEGIN
  IF TG_OP = 'INSERT' THEN
    reserve_delta := NEW.amount;
  ELSIF NEW.status = 'REJECTED' AND OLD.status <> 'REJECTED' THEN
    reserve_delta := -NEW.amount;
  ELSIF NEW.status = 'PAID' AND OLD.status <> 'PAID' THEN
    reserve_delta := -NEW.amount;
    paid_delta := NEW.amount;
  END IF;
  IF reserve_delta <> 0 OR paid_delta <> 0 THEN
    UPDATE public.affiliate_renewal_progress
       SET withdrawal_reserved = withdrawal_reserved + reserve_delta, withdrawal_paid = withdrawal_paid + paid_delta,
           updated_at = public.prop_venturas_risk_now(), version = version + 1
     WHERE affiliate_id = NEW.affiliate_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'AFFILIATE_PROGRESS_MISSING' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.apply_withdrawal_counters() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER affiliate_withdrawal_requests_apply AFTER INSERT OR UPDATE ON public.affiliate_withdrawal_requests FOR EACH ROW EXECUTE FUNCTION public.apply_withdrawal_counters();
--> statement-breakpoint
-- Replaced guards (design 3.3). Each is CREATE OR REPLACE of the prop_venturas_* function (0057 names); its trigger is untouched.
-- A rolling row (NULL-vs-set rolling columns) takes the new branch; every other row evaluates the existing predicate.
CREATE FUNCTION public.guard_rolling_subscription_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.scope IS NOT NULL AND (NEW.paid_through IS NOT NULL OR NEW.activated_at IS NOT NULL) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_ROLLING_INSERT: a rolling subscription starts unpaid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_rolling_subscription_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER weekly_subscriptions_rolling_insert_guard BEFORE INSERT ON public.weekly_subscriptions FOR EACH ROW EXECUTE FUNCTION public.guard_rolling_subscription_insert();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prop_venturas_subscription_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR ROW(OLD.id, OLD.user_id, OLD.initial_checkout_id, OLD.account_size, OLD.weekly_fee, OLD.unlock_fee, OLD.renewal_anchor, OLD.created_at)
        IS DISTINCT FROM ROW(NEW.id, NEW.user_id, NEW.initial_checkout_id, NEW.account_size, NEW.weekly_fee, NEW.unlock_fee, NEW.renewal_anchor, NEW.created_at)
     OR (OLD.evaluation_challenge_id IS NOT NULL AND OLD.evaluation_challenge_id IS DISTINCT FROM NEW.evaluation_challenge_id)
     OR (OLD.funded_account_id IS NOT NULL AND OLD.funded_account_id IS DISTINCT FROM NEW.funded_account_id)
     OR (OLD.paid_through IS NOT NULL AND (NEW.paid_through IS NULL OR NEW.paid_through < OLD.paid_through))
     OR ROW(OLD.scope, OLD.plan, OLD.price_version_id) IS DISTINCT FROM ROW(NEW.scope, NEW.plan, NEW.price_version_id)
     OR (OLD.activated_at IS NOT NULL AND OLD.activated_at IS DISTINCT FROM NEW.activated_at) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_SNAPSHOT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW.evaluation_challenge_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.challenges c WHERE c.id = NEW.evaluation_challenge_id AND c.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_ACCOUNT_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF NEW.funded_account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.funded_accounts f
       WHERE f.id = NEW.funded_account_id AND f.user_id = NEW.user_id
         AND (NEW.scope IS NOT NULL OR f.source_challenge_id = NEW.evaluation_challenge_id)) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_FUNDED_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF NEW.scope IS NOT NULL AND NEW.paid_through IS DISTINCT FROM OLD.paid_through THEN
    IF NEW.paid_through IS NULL OR NOT EXISTS (SELECT 1 FROM public.billing_periods b
         WHERE b.subscription_id = NEW.id AND b.kind IS NOT NULL AND b.period_end = NEW.paid_through
           AND b.previous_paid_through IS NOT DISTINCT FROM OLD.paid_through
           AND (OLD.activated_at IS NOT NULL OR b.activated_at = NEW.activated_at)
           AND b.xmin::text::bigint = (txid_current() % 4294967296)) THEN
      RAISE EXCEPTION 'SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prop_venturas_obligation_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE price_changed boolean; rolling boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  rolling := OLD.purchased_weeks IS NOT NULL;
  price_changed := ROW(OLD.amount, OLD.base_amount, OLD.discount_amount) IS DISTINCT FROM ROW(NEW.amount, NEW.base_amount, NEW.discount_amount)
    OR (rolling AND ROW(OLD.commission_basis, OLD.discount_source) IS DISTINCT FROM ROW(NEW.commission_basis, NEW.discount_source));
  IF ROW(OLD.id, OLD.subscription_id, OLD.purpose, OLD.period_start, OLD.period_end, OLD.deadline, OLD.affiliate_code_id, OLD.idempotency_key, OLD.waived_from, OLD.created_at,
         OLD.purchased_weeks, OLD.duration_seconds, OLD.unit_price, OLD.price_version_id, OLD.affiliate_discount_version_id, OLD.attribution_period_id,
         OLD.commission_category, OLD.override_state, OLD.override_version_id, OLD.override_rate, OLD.category_policy_version_id, OLD.request_fingerprint)
     IS DISTINCT FROM
     ROW(NEW.id, NEW.subscription_id, NEW.purpose, NEW.period_start, NEW.period_end, NEW.deadline, NEW.affiliate_code_id, NEW.idempotency_key, NEW.waived_from, NEW.created_at,
         NEW.purchased_weeks, NEW.duration_seconds, NEW.unit_price, NEW.price_version_id, NEW.affiliate_discount_version_id, NEW.attribution_period_id,
         NEW.commission_category, NEW.override_state, NEW.override_version_id, NEW.override_rate, NEW.category_policy_version_id, NEW.request_fingerprint)
     OR (NOT rolling AND OLD.commission_basis IS DISTINCT FROM NEW.commission_basis)
     OR (OLD.invoice_valid_until IS NOT NULL AND ROW(OLD.invoice_issued_at, OLD.invoice_valid_until) IS DISTINCT FROM ROW(NEW.invoice_issued_at, NEW.invoice_valid_until))
     OR (OLD.state IN ('SETTLED', 'PROMOTED') AND ROW(OLD.state, OLD.settlement_identifier, OLD.settled_at) IS DISTINCT FROM ROW(NEW.state, NEW.settlement_identifier, NEW.settled_at))
     OR (rolling AND OLD.review_reason IS NOT NULL AND OLD.review_reason IS DISTINCT FROM NEW.review_reason)
     OR (rolling AND OLD.review_release_audit_event_id IS NOT NULL AND OLD.review_release_audit_event_id IS DISTINCT FROM NEW.review_release_audit_event_id)
     OR (rolling AND OLD.state = 'REVIEW' AND NEW.state <> 'REVIEW'
         AND NOT (NEW.state = 'DUE' AND NEW.review_release_audit_event_id IS NOT NULL AND OLD.review_release_audit_event_id IS NULL)) THEN
    RAISE EXCEPTION 'BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF price_changed AND NOT (
    OLD.state = 'DUE' AND OLD.discount_amount = 0 AND OLD.base_amount IS NULL AND OLD.invoice_issued_at IS NULL
    AND (NOT rolling OR (NEW.discount_source = 'COUPON' AND NEW.commission_basis = NEW.amount))
    AND EXISTS (SELECT 1 FROM public.billing_obligations o WHERE o.id = OLD.id AND o.xmin::text::bigint = (txid_current() % 4294967296))
    AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.billing_obligation_id = OLD.id)
    AND EXISTS (SELECT 1 FROM public.coupon_reservations r WHERE r.obligation_id = OLD.id AND r.state = 'HELD' AND r.base_amount = OLD.amount
                AND r.base_amount = NEW.base_amount AND r.discount_amount = NEW.discount_amount AND r.final_amount = NEW.amount)
  ) THEN
    RAISE EXCEPTION 'BILLING_OBLIGATION_PRICE_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prop_venturas_billing_period_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.kind IS NOT NULL THEN
    IF NEW.activated_at > clock_timestamp() OR NEW.activated_at < transaction_timestamp() THEN
      RAISE EXCEPTION 'BILLING_PERIOD_ACTIVATION_CLOCK' USING ERRCODE = '23514';
    END IF;
    IF NEW.previous_paid_through IS DISTINCT FROM (SELECT s.paid_through FROM public.weekly_subscriptions s WHERE s.id = NEW.subscription_id AND s.scope IS NOT NULL) THEN
      RAISE EXCEPTION 'BILLING_PERIOD_CONTINUITY' USING ERRCODE = '23514';
    END IF;
    IF NEW.grant_id IS NOT NULL THEN
      IF NEW.payment_id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.coupon_grants g
           JOIN public.billing_obligations o ON o.id = g.obligation_id JOIN public.weekly_subscriptions s ON s.id = o.subscription_id
          WHERE g.id = NEW.grant_id AND o.id = NEW.obligation_id AND g.subscription_id = NEW.subscription_id AND s.id = NEW.subscription_id
            AND s.scope = 'EVALUATION' AND o.amount = 0 AND o.state = 'DUE' AND o.purchased_weeks = NEW.purchased_weeks
            AND o.duration_seconds = NEW.duration_seconds AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.billing_obligation_id = o.id)) THEN
        RAISE EXCEPTION 'BILLING_PROMOTION_AUTHORITY_MISMATCH' USING ERRCODE = '23514';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM public.billing_obligations o JOIN public.payments p ON p.billing_obligation_id = o.id
          JOIN public.weekly_subscriptions s ON s.id = o.subscription_id
         WHERE o.id = NEW.obligation_id AND s.id = NEW.subscription_id AND p.id = NEW.payment_id AND p.user_id = s.user_id
           AND p.status = 'CONFIRMED' AND o.amount > 0 AND o.state = 'DUE' AND o.purchased_weeks = NEW.purchased_weeks
           AND o.duration_seconds = NEW.duration_seconds AND ((o.purpose = 'SUBSCRIPTION_PURCHASE') = (NEW.kind = 'INITIAL'))) THEN
      RAISE EXCEPTION 'BILLING_PERIOD_AUTHORITY_MISMATCH' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.grant_id IS NOT NULL THEN
    IF NEW.payment_id IS NOT NULL OR NOT EXISTS(
      SELECT 1 FROM public.coupon_grants g JOIN public.billing_obligations o ON o.id=g.obligation_id
      WHERE g.id=NEW.grant_id AND o.id=NEW.obligation_id AND g.subscription_id=NEW.subscription_id AND o.subscription_id=NEW.subscription_id
      AND o.amount=0 AND o.state='DUE' AND o.period_start=NEW.period_start AND o.period_end=NEW.period_end
      AND NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.billing_obligation_id=o.id)) THEN
      RAISE EXCEPTION 'BILLING_PROMOTION_AUTHORITY_MISMATCH' USING ERRCODE='23514'; END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM public.billing_obligations o JOIN public.payments p ON p.billing_obligation_id=o.id JOIN public.weekly_subscriptions s ON s.id=o.subscription_id
    WHERE o.id=NEW.obligation_id AND s.id=NEW.subscription_id AND p.id=NEW.payment_id AND p.user_id=s.user_id
      AND p.status='CONFIRMED' AND o.amount>0 AND o.state='DUE' AND o.period_start=NEW.period_start AND o.period_end=NEW.period_end) THEN
    RAISE EXCEPTION 'BILLING_PERIOD_AUTHORITY_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prop_venturas_coupon_obligation_evidence() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE o public.billing_obligations;
BEGIN
  SELECT * INTO o FROM public.billing_obligations WHERE id = NEW.id;
  IF o.purchased_weeks IS NOT NULL AND o.discount_source IN ('AFFILIATE_GLOBAL', 'AFFILIATE_CODE') THEN
    IF NOT EXISTS (SELECT 1 FROM public.affiliate_discount_redemptions d WHERE d.obligation_id = o.id AND d.amount = o.discount_amount
                    AND d.discount_version_id = o.affiliate_discount_version_id AND d.state <> 'RELEASED')
       OR EXISTS (SELECT 1 FROM public.coupon_reservations r WHERE r.obligation_id = o.id) THEN
      RAISE EXCEPTION 'AFFILIATE_DISCOUNT_EVIDENCE_REQUIRED' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;
  IF o.discount_amount>0 AND NOT EXISTS(SELECT 1 FROM public.coupon_reservations r JOIN public.weekly_subscriptions s ON s.id=o.subscription_id WHERE r.obligation_id=o.id AND r.user_id=s.user_id AND r.base_amount=o.base_amount AND r.discount_amount=o.discount_amount AND r.final_amount=o.amount) THEN
    RAISE EXCEPTION 'COUPON_RESERVATION_REQUIRED' USING ERRCODE='23514'; END IF;
  IF (o.state='PROMOTED' OR o.amount=0) AND NOT EXISTS(
    SELECT 1 FROM public.coupon_grants g JOIN public.coupon_reservations r ON r.id=g.reservation_id
    JOIN public.coupon_billing_redemptions d ON d.grant_id=g.id AND d.reservation_id=r.id
    JOIN public.billing_periods b ON b.grant_id=g.id AND b.obligation_id=o.id
    JOIN public.weekly_subscriptions s ON s.id=g.subscription_id
    WHERE g.obligation_id=o.id AND s.id=o.subscription_id AND g.user_id=s.user_id AND r.user_id=s.user_id
      AND r.obligation_id=o.id AND r.final_amount=0 AND r.state='REDEEMED' AND o.state='PROMOTED'
      AND r.coupon_snapshot=g.coupon_snapshot AND g.coupon_snapshot->>'free_grant_approved_by' IS NOT NULL
      AND (o.purpose<>'SUBSCRIPTION_PURCHASE' OR s.evaluation_challenge_id IS NOT NULL)
      AND (o.purchased_weeks IS NULL OR s.scope = 'EVALUATION')
      AND NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.billing_obligation_id=o.id)) THEN
    RAISE EXCEPTION 'COUPON_GRANT_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
-- Coupons without the Monday window (design 3.4). A rolling campaign has NULL weekly_period_start and only the rolling purposes.
ALTER TABLE "coupons" DROP CONSTRAINT "coupons_v2_terms_check";
--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_v2_terms_check" CHECK ("terms" IS NULL OR (
  "campaign_name" IS NOT NULL AND length("campaign_name") > 0
  AND jsonb_typeof("terms") = 'object'
  AND "terms" ?& ARRAY['productIds', 'accountSizes', 'allActiveProducts', 'purposes', 'firstPurchaseOnly', 'customerIds']
  AND jsonb_typeof("terms"->'productIds') = 'array' AND jsonb_typeof("terms"->'accountSizes') = 'array'
  AND jsonb_typeof("terms"->'purposes') = 'array' AND jsonb_array_length("terms"->'purposes') > 0
  AND jsonb_typeof("terms"->'customerIds') = 'array'
  AND ("terms"->>'allActiveProducts')::boolean IS NOT NULL AND ("terms"->>'firstPurchaseOnly')::boolean IS NOT NULL
  AND ("global_usage_limit" IS NULL OR "global_usage_limit" > 0)
  AND NOT ("active" AND "draft")
  AND "code_normalized" ~ '^[A-Z0-9_-]{3,64}$' AND "code_normalized" = upper(trim("code_display"))
  AND "discount_value" > 0 AND "discount_value" <> 'NaN'::numeric
  AND ("discount_type" <> 'PERCENTAGE' OR "discount_value" BETWEEN 1 AND 100)
  AND ("budget" IS NULL OR ("budget" > 0 AND "budget" <> 'NaN'::numeric))
  AND NOT ("terms" ?| ARRAY['perCustomerLimit', 'eligiblePeriods', 'durationEndsAt'])
  AND "reuse_policy" = 'ONE_TIME_PER_USER'
  AND "starts_at" IS NOT NULL AND "expires_at" IS NOT NULL AND "starts_at" < "expires_at"
  AND (
    ("weekly_period_start" IS NOT NULL
      AND date_trunc('week', "weekly_period_start" AT TIME ZONE 'UTC') = "weekly_period_start" AT TIME ZONE 'UTC'
      AND "starts_at" >= "weekly_period_start" - interval '48 hours' AND "expires_at" <= "weekly_period_start")
    OR ("weekly_period_start" IS NULL AND NOT (("terms"->'purposes') ? 'FUNDED_UNLOCK')
      AND ("terms"->'purposes') <@ '["SUBSCRIPTION_PURCHASE","SUBSCRIPTION_RENEWAL"]'::jsonb))));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.prop_venturas_coupon_reservation_authority() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE c public.coupons; held bigint; spent numeric; used bigint;
BEGIN
  SELECT * INTO c FROM public.coupons WHERE id=NEW.coupon_id FOR UPDATE;
  SELECT count(*) FILTER(WHERE state='HELD'),COALESCE(sum(discount_amount) FILTER(WHERE state<>'RELEASED'),0) INTO held,spent FROM public.coupon_reservations WHERE coupon_id=c.id;
  SELECT count(*) INTO used FROM public.coupon_reservations WHERE coupon_id=c.id AND user_id=NEW.user_id AND state<>'RELEASED';
  used:=used+(SELECT count(*) FROM public.coupon_redemptions WHERE coupon_id=c.id AND user_id=NEW.user_id);
  IF c.id IS NULL OR c.terms IS NULL OR NOT c.active OR c.draft
    OR c.starts_at>NEW.created_at OR c.expires_at<=NEW.created_at
    OR c.usage_count+held>=c.global_usage_limit OR spent+NEW.discount_amount>c.budget
    OR used>=1
    OR NEW.state<>'HELD' OR NEW.coupon_snapshot->>'id' IS DISTINCT FROM c.id::text
    OR NEW.coupon_snapshot->>'version' IS DISTINCT FROM c.version::text
    OR NEW.coupon_snapshot->'terms' IS DISTINCT FROM c.terms
    OR NOT EXISTS (SELECT 1 FROM public.billing_obligations o JOIN public.weekly_subscriptions s ON s.id = o.subscription_id
        WHERE o.id = NEW.obligation_id AND s.user_id = NEW.user_id AND o.state = 'DUE' AND o.discount_amount = 0 AND o.amount = NEW.base_amount
          AND o.purpose = ANY (ARRAY(SELECT jsonb_array_elements_text(c.terms->'purposes')))
          AND ((c.weekly_period_start IS NOT NULL AND o.purchased_weeks IS NULL AND o.period_start = c.weekly_period_start
                AND NEW.created_at >= c.weekly_period_start - interval '48 hours' AND NEW.created_at < c.weekly_period_start)
            OR (c.weekly_period_start IS NULL AND o.purchased_weeks IS NOT NULL AND NEW.created_at >= c.starts_at AND NEW.created_at < c.expires_at))) THEN
    RAISE EXCEPTION 'COUPON_RESERVATION_AUTHORITY_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF NEW.final_amount=0 AND (c.free_grant_approved_by IS NULL OR NEW.coupon_snapshot->>'free_grant_approved_by' IS DISTINCT FROM c.free_grant_approved_by::text) THEN
    RAISE EXCEPTION 'COUPON_FREE_GRANT_NOT_APPROVED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
-- Profile override adoption (spec 8.3): each existing affiliate_profiles.commission_override_pct in 0-100 becomes version 1 on every code of that profile.
-- Rows outside 0-100 are not adopted (listed by the Phase 9 adoption report). The legacy column is never read by the rolling model afterwards.
INSERT INTO public.affiliate_commission_overrides (id, affiliate_code_id, category, version_number, active, rate_pct, effective_from, reason, source, created_at)
SELECT md5('PV-ROLLING-OVERRIDE-ADOPT-' || c.id::text)::uuid, c.id, 'ORDINARY_RENEWAL', 1, true, p.commission_override_pct, clock_timestamp(),
       'ADOPTED_FROM_PROFILE_OVERRIDE_0063', 'PROFILE_ADOPTION', clock_timestamp()
FROM public.affiliate_profiles p JOIN public.affiliate_codes c ON c.affiliate_id = p.id
WHERE p.commission_override_pct IS NOT NULL AND p.commission_override_pct BETWEEN 0 AND 100;
--> statement-breakpoint
REVOKE ALL ON TABLE public.subscription_price_versions, public.affiliate_renewal_progress, public.affiliate_attribution_periods, public.affiliate_commission_overrides, public.affiliate_category_policy_versions, public.affiliate_discount_versions, public.affiliate_discount_redemptions, public.affiliate_commission_events, public.affiliate_withdrawal_requests, public.affiliate_withdrawal_attempts FROM PUBLIC;
