-- PV-ROLLING-MODEL-002 Phase 6 (design 3.3): Two-Step catalog (inert), paid Funded activation purpose and the
-- Engine's equity witness. Forward-only; no UPDATE or DELETE of history.
--
--   1. challenge_type CHECKs widen from ONE_STEP to ONE_STEP/TWO_STEP on the four 0058 constraints (same names);
--      challenge_models_model_number_check widens to 1..26.
--   2. The retired CHALLENGE_2S public-number counter is re-created (0049 pattern: it starts at 1).
--   3. The Two-Step catalog, INACTIVE and unsaleable: model PROP_VENTURAS_TWO_STEP (number 26) INACTIVE, its rule
--      version 4 (copied from the ONE_STEP version 4) DRAFT, two phase rules (6 percent and 6 percent), five
--      INACTIVE WEEKLY products whose base_price equals the approved Two-Step price already seeded by 0063
--      (spec 9.1). Exactly one ACTIVE model and one ACTIVE rule version stay (ONE_STEP). A later cutover flips status.
--   4. FUNDED_ACTIVATION: a payment and obligation purpose for the paid activation of a Funded shell. Shape: payment
--      has no checkout and an obligation (like a renewal); the obligation is a rolling obligation on an unactivated
--      FUNDED subscription. The billing-period guard treats it as an INITIAL-kind purpose. Free Funded stays
--      forbidden: the coupon grant and zero-amount predicates keep their EVALUATION-scope conjuncts (0063).
--   5. evaluation_equity_witnesses: the Engine's last observed qualification-target equity per phase attempt
--      (upsert-only, no history).

-- 1. Types ------------------------------------------------------------------------------------------
ALTER TABLE public.challenge_models DROP CONSTRAINT challenge_models_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.challenge_models ADD CONSTRAINT challenge_models_challenge_type_check CHECK (challenge_type IN ('ONE_STEP', 'TWO_STEP'));
--> statement-breakpoint
ALTER TABLE public.challenge_products DROP CONSTRAINT challenge_products_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.challenge_products ADD CONSTRAINT challenge_products_challenge_type_check CHECK (challenge_type IN ('ONE_STEP', 'TWO_STEP'));
--> statement-breakpoint
ALTER TABLE public.challenges DROP CONSTRAINT challenges_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.challenges ADD CONSTRAINT challenges_challenge_type_check CHECK (challenge_type IN ('ONE_STEP', 'TWO_STEP'));
--> statement-breakpoint
ALTER TABLE public.coupon_challenge_types DROP CONSTRAINT coupon_challenge_types_challenge_type_check;
--> statement-breakpoint
ALTER TABLE public.coupon_challenge_types ADD CONSTRAINT coupon_challenge_types_challenge_type_check CHECK (challenge_type IN ('ONE_STEP', 'TWO_STEP'));
--> statement-breakpoint
ALTER TABLE public.challenge_models DROP CONSTRAINT challenge_models_model_number_check;
--> statement-breakpoint
ALTER TABLE public.challenge_models ADD CONSTRAINT challenge_models_model_number_check CHECK (model_number BETWEEN 1 AND 26);
--> statement-breakpoint

-- 2. Public-number counter ----------------------------------------------------------------------------
LOCK TABLE display_id_counters IN EXCLUSIVE MODE;
--> statement-breakpoint
INSERT INTO display_id_counters (namespace, next_value, updated_at)
SELECT 'CHALLENGE_2S', GREATEST(COALESCE(MAX(a.base_public_number)::numeric, 0) + 1, 1)::bigint, CURRENT_TIMESTAMP
  FROM challenges c
  JOIN challenge_phases p ON p.challenge_id = c.id
  JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
 WHERE c.challenge_type = 'TWO_STEP'
ON CONFLICT (namespace) DO NOTHING;
--> statement-breakpoint

-- 3. Two-Step catalog, inert ---------------------------------------------------------------------------
LOCK TABLE challenge_models, challenge_model_rule_versions, challenge_model_phase_rules,
  challenge_products IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
DECLARE
  one_model challenge_models%ROWTYPE;
  one_rule challenge_model_rule_versions%ROWTYPE;
  one_phase challenge_model_phase_rules%ROWTYPE;
  two_model_id uuid := md5('PV-ROLLING-MODEL-TWO-STEP')::uuid;
  two_rule_id uuid := md5('PV-ROLLING-RULE-TWO-STEP-4')::uuid;
  now_at timestamptz := CURRENT_TIMESTAMP;
  size_value numeric;
  price_row public.subscription_price_versions%ROWTYPE;
BEGIN
  SELECT * INTO STRICT one_model FROM challenge_models
   WHERE model_code = 'PROP_VENTURAS_ONE_STEP' AND challenge_type = 'ONE_STEP' AND status = 'ACTIVE';
  SELECT * INTO STRICT one_rule FROM challenge_model_rule_versions
   WHERE model_id = one_model.id AND rule_version = 4 AND status = 'ACTIVE';
  IF NOT EXISTS (SELECT 1 FROM challenge_models WHERE model_code = 'PROP_VENTURAS_TWO_STEP') THEN
    IF EXISTS (SELECT 1 FROM challenge_models WHERE model_number = 26 OR challenge_type = 'TWO_STEP')
       OR (SELECT count(*) FROM challenge_model_phase_rules WHERE rule_version_id = one_rule.id) <> 1 THEN
      RAISE EXCEPTION 'TWO_STEP_CATALOG_PREDECESSOR_INVALID';
    END IF;
    SELECT * INTO STRICT one_phase FROM challenge_model_phase_rules WHERE rule_version_id = one_rule.id AND phase_number = 1;
    INSERT INTO challenge_models (id, model_code, model_number, model_name, challenge_type, status, created_at, updated_at)
    VALUES (two_model_id, 'PROP_VENTURAS_TWO_STEP', 26, 'Prop Venturas Two-Step', 'TWO_STEP', 'INACTIVE', now_at, now_at);
    INSERT INTO challenge_model_rule_versions
    SELECT (jsonb_populate_record(NULL::challenge_model_rule_versions,
      to_jsonb(one_rule) || jsonb_build_object('id', two_rule_id, 'model_id', two_model_id, 'rule_version', 4,
        'status', 'DRAFT', 'effective_at', now_at, 'created_at', now_at))).*;
    INSERT INTO challenge_model_phase_rules
    SELECT (jsonb_populate_record(NULL::challenge_model_phase_rules,
      to_jsonb(one_phase) || jsonb_build_object('id', md5('PV-ROLLING-PHASE-TWO-STEP-4-' || n::text)::uuid,
        'rule_version_id', two_rule_id, 'phase_number', n, 'profit_target_percent', 6))).*
    FROM generate_series(1, 2) AS n;
    FOREACH size_value IN ARRAY ARRAY[10000, 25000, 50000, 100000, 200000]::numeric[] LOOP
      SELECT * INTO STRICT price_row FROM public.subscription_price_versions
       WHERE plan = 'TWO_STEP' AND account_size = size_value AND status = 'PUBLISHED';
      INSERT INTO challenge_products (id, product_version, challenge_type, account_size, base_price, currency, status,
                                      created_at, updated_at, model_id, model_rule_version_id, billing_kind)
      VALUES (md5('PV-ROLLING-PRODUCT-TWO-STEP-4-' || size_value::text)::uuid, 4, 'TWO_STEP', size_value,
              price_row.unit_price, 'USD', 'INACTIVE', now_at, now_at, two_model_id, two_rule_id, 'WEEKLY');
    END LOOP;
  END IF;
  -- Prove the final state (fresh and replay): the Two-Step catalog is complete and inert, ONE_STEP stays the
  -- single ACTIVE model and rule version.
  IF (SELECT count(*) FROM challenge_models WHERE status = 'ACTIVE') <> 1
     OR (SELECT count(*) FROM challenge_model_rule_versions WHERE status = 'ACTIVE') <> 1
     OR NOT EXISTS (SELECT 1 FROM challenge_models m WHERE m.id = two_model_id AND m.model_code = 'PROP_VENTURAS_TWO_STEP'
          AND m.model_number = 26 AND m.challenge_type = 'TWO_STEP' AND m.status = 'INACTIVE')
     OR NOT EXISTS (SELECT 1 FROM challenge_model_rule_versions v WHERE v.id = two_rule_id AND v.model_id = two_model_id
          AND v.rule_version = 4 AND v.status = 'DRAFT'
          AND (to_jsonb(v) - ARRAY['id', 'model_id', 'status', 'effective_at', 'created_at'])
              IS NOT DISTINCT FROM (to_jsonb(one_rule) - ARRAY['id', 'model_id', 'status', 'effective_at', 'created_at']))
     OR (SELECT count(*) FROM challenge_model_phase_rules WHERE rule_version_id = two_rule_id) <> 2
     OR (SELECT count(*) FROM challenge_model_phase_rules WHERE rule_version_id = two_rule_id AND profit_target_percent = 6) <> 2
     OR (SELECT count(*) FROM challenge_products p JOIN public.subscription_price_versions v
           ON v.plan = 'TWO_STEP' AND v.account_size = p.account_size AND v.status = 'PUBLISHED'
          WHERE p.model_id = two_model_id AND p.model_rule_version_id = two_rule_id AND p.status = 'INACTIVE'
            AND p.billing_kind = 'WEEKLY' AND p.product_version = 4 AND p.challenge_type = 'TWO_STEP'
            AND p.base_price = v.unit_price) <> 5
     OR (SELECT count(*) FROM challenge_products WHERE model_id = two_model_id) <> 5
     OR EXISTS (SELECT 1 FROM challenge_products WHERE challenge_type = 'TWO_STEP' AND status = 'ACTIVE') THEN
    RAISE EXCEPTION 'TWO_STEP_CATALOG_FINAL_STATE_INVALID';
  END IF;
END $$;
--> statement-breakpoint

-- 4. FUNDED_ACTIVATION ------------------------------------------------------------------------------------
ALTER TABLE "payments" DROP CONSTRAINT "payments_purpose_check";
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_check" CHECK ("payments"."purpose" IN ('CHALLENGE_PURCHASE', 'CHALLENGE_RESET', 'FUNDED_RESET', 'SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_UNLOCK', 'FUNDED_ACTIVATION'));
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_purpose_relation_check";
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_relation_check" CHECK (("payments"."purpose" = 'CHALLENGE_PURCHASE' AND "payments"."challenge_checkout_id" IS NOT NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NULL AND "payments"."billing_obligation_id" IS NULL) OR ("payments"."purpose" = 'CHALLENGE_RESET' AND "payments"."challenge_checkout_id" IS NULL AND "payments"."challenge_reset_order_id" IS NOT NULL AND "payments"."funded_reset_id" IS NULL AND "payments"."billing_obligation_id" IS NULL) OR ("payments"."purpose" = 'FUNDED_RESET' AND "payments"."challenge_checkout_id" IS NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NOT NULL AND "payments"."billing_obligation_id" IS NULL) OR ("payments"."purpose" = 'SUBSCRIPTION_PURCHASE' AND "payments"."challenge_checkout_id" IS NOT NULL AND "payments"."billing_obligation_id" IS NOT NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NULL) OR ("payments"."purpose" IN ('SUBSCRIPTION_RENEWAL','FUNDED_UNLOCK','FUNDED_ACTIVATION') AND "payments"."challenge_checkout_id" IS NULL AND "payments"."billing_obligation_id" IS NOT NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "billing_obligations" DROP CONSTRAINT "billing_obligations_purpose_check";
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_purpose_check" CHECK ("billing_obligations"."purpose" IN ('SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_UNLOCK', 'FUNDED_ACTIVATION'));
--> statement-breakpoint
ALTER TABLE "billing_obligations" DROP CONSTRAINT "billing_obligations_rolling_check";
--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_rolling_check" CHECK ("purchased_weeks" IS NULL OR ("purchased_weeks" >= 1 AND "duration_seconds" IS NOT NULL AND "duration_seconds" = "purchased_weeks"::bigint * 604800 AND "unit_price" IS NOT NULL AND "unit_price" > 0 AND "unit_price" <> 'NaN'::numeric AND "price_version_id" IS NOT NULL AND COALESCE("base_amount", "amount") = "unit_price" * "purchased_weeks" AND "purpose" IN ('SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_ACTIVATION') AND "period_start" IS NULL AND "period_end" IS NULL AND "deadline" IS NULL AND "waived_from" IS NULL AND "commission_category" IS NOT NULL AND "commission_category" IN ('FIRST_PURCHASE', 'FIRST_PURCHASE_MULTIWEEK', 'ORDINARY_RENEWAL', 'REACTIVATION') AND "override_state" IS NOT NULL AND "override_state" IN ('NONE', 'APPLIED') AND (("override_state" = 'APPLIED') = ("override_version_id" IS NOT NULL AND "override_rate" IS NOT NULL)) AND ("override_rate" IS NULL OR "override_rate" BETWEEN 0 AND 100) AND "discount_source" IS NOT NULL AND "discount_source" IN ('NONE', 'COUPON', 'AFFILIATE_GLOBAL', 'AFFILIATE_CODE') AND (("discount_source" IN ('AFFILIATE_GLOBAL', 'AFFILIATE_CODE')) = ("affiliate_discount_version_id" IS NOT NULL)) AND (("discount_source" = 'NONE') = ("discount_amount" = 0)) AND ("affiliate_code_id" IS NULL) = ("attribution_period_id" IS NULL) AND "request_fingerprint" IS NOT NULL AND "request_fingerprint" ~ '^[0-9a-f]{64}$'));
--> statement-breakpoint
-- A legacy (week-count NULL) obligation can never carry the rolling-only purpose.
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_funded_activation_rolling_check" CHECK ("purpose" <> 'FUNDED_ACTIVATION' OR "purchased_weeks" IS NOT NULL);
--> statement-breakpoint
-- The activation sale belongs to a FUNDED subscription that has not been activated yet.
CREATE FUNCTION public.guard_funded_activation_obligation() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.purpose = 'FUNDED_ACTIVATION' AND NOT EXISTS (
       SELECT 1 FROM public.weekly_subscriptions s
        WHERE s.id = NEW.subscription_id AND s.scope = 'FUNDED' AND s.funded_account_id IS NOT NULL
          AND s.activated_at IS NULL AND s.paid_through IS NULL) THEN
    RAISE EXCEPTION 'FUNDED_ACTIVATION_SUBSCRIPTION_INVALID' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_funded_activation_obligation() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER billing_obligations_funded_activation_guard BEFORE INSERT ON public.billing_obligations FOR EACH ROW EXECUTE FUNCTION public.guard_funded_activation_obligation();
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
           AND o.duration_seconds = NEW.duration_seconds AND ((o.purpose IN ('SUBSCRIPTION_PURCHASE', 'FUNDED_ACTIVATION')) = (NEW.kind = 'INITIAL'))) THEN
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
END $$;;
--> statement-breakpoint

-- 5. Engine equity witness ------------------------------------------------------------------------------------
CREATE TABLE "evaluation_equity_witnesses" (
	"challenge_phase_attempt_id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"balance_version" bigint NOT NULL,
	"account_version" bigint NOT NULL,
	"position_versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"equity" numeric(24, 8) NOT NULL,
	"quotes" jsonb NOT NULL,
	"schedules" jsonb NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"sequence" bigint NOT NULL,
	CONSTRAINT "evaluation_equity_witnesses_versions_check" CHECK ("balance_version" >= 0 AND "account_version" >= 0 AND "sequence" >= 0),
	CONSTRAINT "evaluation_equity_witnesses_equity_check" CHECK ("equity" <> 'NaN'::numeric),
	CONSTRAINT "evaluation_equity_witnesses_validity_check" CHECK ("valid_until" > "observed_at"),
	CONSTRAINT "evaluation_equity_witnesses_evidence_check" CHECK (jsonb_typeof("quotes") = 'array' AND jsonb_typeof("schedules") = 'array' AND jsonb_typeof("position_versions") = 'array')
);
--> statement-breakpoint
ALTER TABLE "evaluation_equity_witnesses" ADD CONSTRAINT "evaluation_equity_witnesses_attempt_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_equity_witnesses" ADD CONSTRAINT "evaluation_equity_witnesses_account_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "evaluation_equity_witnesses_account_idx" ON "evaluation_equity_witnesses" ("trading_account_id");
--> statement-breakpoint
-- The witness belongs to the attempt's own account and only ever moves forward in time.
CREATE FUNCTION public.guard_evaluation_equity_witness() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.challenge_phase_attempts a
       WHERE a.id = NEW.challenge_phase_attempt_id AND a.trading_account_id = NEW.trading_account_id) THEN
    RAISE EXCEPTION 'EQUITY_WITNESS_ACCOUNT_MISMATCH' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.trading_account_id IS DISTINCT FROM NEW.trading_account_id
       OR NEW.observed_at < OLD.observed_at) THEN
    RAISE EXCEPTION 'EQUITY_WITNESS_NOT_FORWARD' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_evaluation_equity_witness() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER evaluation_equity_witnesses_guard BEFORE INSERT OR UPDATE ON public.evaluation_equity_witnesses FOR EACH ROW EXECUTE FUNCTION public.guard_evaluation_equity_witness();
--> statement-breakpoint
REVOKE ALL ON public.evaluation_equity_witnesses FROM PUBLIC;
