CREATE TABLE "affiliate_customer_links" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"affiliate_id" uuid,
	"affiliate_code_id" uuid,
	"qualifying_purchase_count" bigint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "affiliate_customer_links_count_check" CHECK ("affiliate_customer_links"."qualifying_purchase_count" >= 0 AND "affiliate_customer_links"."version" >= 0),
	CONSTRAINT "affiliate_customer_links_relation_check" CHECK (("affiliate_customer_links"."affiliate_id" IS NULL) = ("affiliate_customer_links"."affiliate_code_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "billing_obligations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"subscription_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"deadline" timestamp with time zone NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"commission_basis" numeric(24, 8) NOT NULL,
	"affiliate_code_id" uuid,
	"state" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"invoice_issued_at" timestamp with time zone,
	"invoice_valid_until" timestamp with time zone,
	"settlement_identifier" text,
	"settled_at" timestamp with time zone,
	"waived_from" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "billing_obligations_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "billing_obligations_settlement_identifier_unique" UNIQUE("settlement_identifier"),
	CONSTRAINT "billing_obligations_purpose_check" CHECK ("billing_obligations"."purpose" IN ('SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_UNLOCK')),
	CONSTRAINT "billing_obligations_state_check" CHECK ("billing_obligations"."state" IN ('DUE', 'SETTLED', 'WAIVED', 'REVIEW')),
	CONSTRAINT "billing_obligations_amount_check" CHECK ("billing_obligations"."amount" > 0 AND "billing_obligations"."commission_basis" > 0 AND "billing_obligations"."amount" <> 'NaN'::numeric AND ("billing_obligations"."purpose" = 'FUNDED_UNLOCK' AND "billing_obligations"."amount" = "billing_obligations"."commission_basis" * 3 OR "billing_obligations"."purpose" <> 'FUNDED_UNLOCK' AND "billing_obligations"."amount" = "billing_obligations"."commission_basis")),
	CONSTRAINT "billing_obligations_calendar_check" CHECK ("billing_obligations"."period_end" = "billing_obligations"."period_start" + interval '168 hours' AND "billing_obligations"."deadline" = "billing_obligations"."period_start" AND extract(isodow FROM "billing_obligations"."period_start" AT TIME ZONE 'UTC') = 1 AND ("billing_obligations"."period_start" AT TIME ZONE 'UTC')::time = time '00:00'),
	CONSTRAINT "billing_obligations_settlement_check" CHECK (("billing_obligations"."state" = 'SETTLED') = ("billing_obligations"."settled_at" IS NOT NULL AND "billing_obligations"."settlement_identifier" IS NOT NULL)),
	CONSTRAINT "billing_obligations_version_check" CHECK ("billing_obligations"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "weekly_subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"initial_checkout_id" uuid NOT NULL,
	"evaluation_challenge_id" uuid,
	"funded_account_id" uuid,
	"account_size" numeric(24, 8) NOT NULL,
	"weekly_fee" numeric(24, 8) NOT NULL,
	"unlock_fee" numeric(24, 8) NOT NULL,
	"renewal_anchor" timestamp with time zone NOT NULL,
	"paid_through" timestamp with time zone,
	"billing_state" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "weekly_subscriptions_initial_checkout_id_unique" UNIQUE("initial_checkout_id"),
	CONSTRAINT "weekly_subscriptions_evaluation_challenge_id_unique" UNIQUE("evaluation_challenge_id"),
	CONSTRAINT "weekly_subscriptions_funded_account_id_unique" UNIQUE("funded_account_id"),
	CONSTRAINT "weekly_subscriptions_state_check" CHECK ("weekly_subscriptions"."billing_state" IN ('PENDING', 'PAID', 'EVALUATION_EXPIRED', 'FUNDED_LOCKED', 'PAYMENT_REVIEW')),
	CONSTRAINT "weekly_subscriptions_prices_check" CHECK ("weekly_subscriptions"."account_size" > 0 AND "weekly_subscriptions"."weekly_fee" > 0 AND "weekly_subscriptions"."unlock_fee" = "weekly_subscriptions"."weekly_fee" * 3 AND "weekly_subscriptions"."weekly_fee" <> 'NaN'::numeric),
	CONSTRAINT "weekly_subscriptions_calendar_check" CHECK (extract(isodow FROM "weekly_subscriptions"."renewal_anchor" AT TIME ZONE 'UTC') = 1 AND ("weekly_subscriptions"."renewal_anchor" AT TIME ZONE 'UTC')::time = time '00:00' AND ("weekly_subscriptions"."paid_through" IS NULL OR ("weekly_subscriptions"."paid_through" >= "weekly_subscriptions"."renewal_anchor" AND extract(isodow FROM "weekly_subscriptions"."paid_through" AT TIME ZONE 'UTC') = 1 AND ("weekly_subscriptions"."paid_through" AT TIME ZONE 'UTC')::time = time '00:00'))),
	CONSTRAINT "weekly_subscriptions_version_check" CHECK ("weekly_subscriptions"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "billing_periods" (
	"id" uuid PRIMARY KEY NOT NULL,
	"subscription_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "billing_periods_obligation_id_unique" UNIQUE("obligation_id"),
	CONSTRAINT "billing_periods_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "billing_periods_calendar_check" CHECK ("billing_periods"."period_end" = "billing_periods"."period_start" + interval '168 hours')
);
--> statement-breakpoint
CREATE TABLE "weekly_affiliate_commissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"affiliate_code_id" uuid NOT NULL,
	"rate" numeric(12, 8) NOT NULL,
	"basis" numeric(24, 8) NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "weekly_affiliate_commissions_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "weekly_affiliate_commissions_obligation_id_unique" UNIQUE("obligation_id"),
	CONSTRAINT "weekly_affiliate_commissions_amount_check" CHECK ("weekly_affiliate_commissions"."rate" IN (10,40) AND "weekly_affiliate_commissions"."basis" > 0 AND "weekly_affiliate_commissions"."amount" = round("weekly_affiliate_commissions"."basis" * "weekly_affiliate_commissions"."rate" / 100,8) AND "weekly_affiliate_commissions"."basis" <> 'NaN'::numeric)
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_purpose_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_purpose_relation_check";--> statement-breakpoint
ALTER TABLE "challenge_products" ADD COLUMN "billing_kind" text DEFAULT 'ONE_TIME' NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "billing_obligation_id" uuid;--> statement-breakpoint
ALTER TABLE "affiliate_customer_links" ADD CONSTRAINT "affiliate_customer_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_customer_links" ADD CONSTRAINT "affiliate_customer_links_affiliate_id_affiliate_profiles_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_customer_links" ADD CONSTRAINT "affiliate_customer_links_affiliate_code_id_affiliate_codes_id_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_subscription_id_weekly_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."weekly_subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_affiliate_code_id_affiliate_codes_id_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_initial_checkout_id_challenge_checkouts_id_fk" FOREIGN KEY ("initial_checkout_id") REFERENCES "public"."challenge_checkouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_evaluation_challenge_id_challenges_id_fk" FOREIGN KEY ("evaluation_challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_subscriptions" ADD CONSTRAINT "weekly_subscriptions_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_subscription_id_weekly_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."weekly_subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_obligation_id_billing_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_affiliate_commissions" ADD CONSTRAINT "weekly_affiliate_commissions_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_affiliate_commissions" ADD CONSTRAINT "weekly_affiliate_commissions_obligation_id_billing_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_affiliate_commissions" ADD CONSTRAINT "weekly_affiliate_commissions_affiliate_id_affiliate_profiles_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "weekly_affiliate_commissions" ADD CONSTRAINT "weekly_affiliate_commissions_affiliate_code_id_affiliate_codes_id_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_obligations_period_purpose_unique" ON "billing_obligations" USING btree ("subscription_id","period_start","purpose");--> statement-breakpoint
CREATE INDEX "weekly_subscriptions_user_idx" ON "weekly_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_periods_subscription_week_unique" ON "billing_periods" USING btree ("subscription_id","period_start");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_billing_obligation_id_billing_obligations_id_fk" FOREIGN KEY ("billing_obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_billing_obligation_unique" ON "payments" USING btree ("billing_obligation_id") WHERE "payments"."billing_obligation_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "challenge_products" ADD CONSTRAINT "challenge_products_billing_kind_check" CHECK ("challenge_products"."billing_kind" IN ('ONE_TIME', 'WEEKLY'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_check" CHECK ("payments"."purpose" IN ('CHALLENGE_PURCHASE', 'CHALLENGE_RESET', 'FUNDED_RESET', 'SUBSCRIPTION_PURCHASE', 'SUBSCRIPTION_RENEWAL', 'FUNDED_UNLOCK'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_relation_check" CHECK (("payments"."purpose" = 'CHALLENGE_PURCHASE' AND "payments"."challenge_checkout_id" IS NOT NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NULL AND "payments"."billing_obligation_id" IS NULL) OR ("payments"."purpose" = 'CHALLENGE_RESET' AND "payments"."challenge_checkout_id" IS NULL AND "payments"."challenge_reset_order_id" IS NOT NULL AND "payments"."funded_reset_id" IS NULL AND "payments"."billing_obligation_id" IS NULL) OR ("payments"."purpose" = 'FUNDED_RESET' AND "payments"."challenge_checkout_id" IS NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NOT NULL AND "payments"."billing_obligation_id" IS NULL) OR ("payments"."purpose" = 'SUBSCRIPTION_PURCHASE' AND "payments"."challenge_checkout_id" IS NOT NULL AND "payments"."billing_obligation_id" IS NOT NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NULL) OR ("payments"."purpose" IN ('SUBSCRIPTION_RENEWAL','FUNDED_UNLOCK') AND "payments"."challenge_checkout_id" IS NULL AND "payments"."billing_obligation_id" IS NOT NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NULL));
--> statement-breakpoint
-- Retire old new-sale catalog entries without changing purchased snapshots or deleting records.
UPDATE public.challenge_products SET status='RETIRED',updated_at=clock_timestamp() WHERE billing_kind='ONE_TIME';
--> statement-breakpoint
INSERT INTO public.challenge_products(id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,billing_kind,currency,status,created_at,updated_at)
SELECT md5('P0-BIZ-001-WEEKLY-' || size::text)::uuid,m.id,v.id,
       COALESCE((SELECT max(p.product_version) FROM public.challenge_products p WHERE p.model_id=m.id AND p.account_size=price.size),0)+1,
       'ONE_STEP',size,fee,'WEEKLY','USD','ACTIVE',clock_timestamp(),clock_timestamp()
FROM public.challenge_models m JOIN public.challenge_model_rule_versions v ON v.model_id=m.id AND v.status='ACTIVE'
CROSS JOIN (VALUES (10000::numeric,9::numeric),(25000,19),(50000,29),(100000,49),(200000,99)) price(size,fee)
WHERE m.model_code='PIPZORA_ONE_STEP' AND m.status='ACTIVE';
--> statement-breakpoint
CREATE FUNCTION public.pipzora_billing_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  RAISE EXCEPTION 'BILLING_EVIDENCE_IMMUTABLE' USING ERRCODE='23514';
END $$;
--> statement-breakpoint
CREATE TRIGGER billing_periods_immutable BEFORE UPDATE OR DELETE ON public.billing_periods FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_immutable();
--> statement-breakpoint
CREATE TRIGGER weekly_affiliate_commissions_immutable BEFORE UPDATE OR DELETE ON public.weekly_affiliate_commissions FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_immutable();
--> statement-breakpoint
CREATE FUNCTION public.pipzora_subscription_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' OR ROW(OLD.id,OLD.user_id,OLD.initial_checkout_id,OLD.account_size,OLD.weekly_fee,OLD.unlock_fee,OLD.renewal_anchor,OLD.created_at)
    IS DISTINCT FROM ROW(NEW.id,NEW.user_id,NEW.initial_checkout_id,NEW.account_size,NEW.weekly_fee,NEW.unlock_fee,NEW.renewal_anchor,NEW.created_at)
    OR (OLD.evaluation_challenge_id IS NOT NULL AND OLD.evaluation_challenge_id IS DISTINCT FROM NEW.evaluation_challenge_id)
    OR (OLD.funded_account_id IS NOT NULL AND OLD.funded_account_id IS DISTINCT FROM NEW.funded_account_id)
    OR (OLD.paid_through IS NOT NULL AND (NEW.paid_through IS NULL OR NEW.paid_through < OLD.paid_through)) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NEW.evaluation_challenge_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.challenges c WHERE c.id=NEW.evaluation_challenge_id AND c.user_id=NEW.user_id) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_ACCOUNT_MISMATCH' USING ERRCODE='23514';
  END IF;
  IF NEW.funded_account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.funded_accounts f WHERE f.id=NEW.funded_account_id AND f.source_challenge_id=NEW.evaluation_challenge_id AND f.user_id=NEW.user_id) THEN
    RAISE EXCEPTION 'SUBSCRIPTION_FUNDED_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER weekly_subscriptions_snapshot_guard BEFORE UPDATE OR DELETE ON public.weekly_subscriptions FOR EACH ROW EXECUTE FUNCTION public.pipzora_subscription_snapshot_guard();
--> statement-breakpoint
CREATE FUNCTION public.pipzora_obligation_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' OR ROW(OLD.id,OLD.subscription_id,OLD.purpose,OLD.period_start,OLD.period_end,OLD.deadline,OLD.amount,OLD.commission_basis,OLD.affiliate_code_id,OLD.idempotency_key,OLD.waived_from,OLD.created_at)
    IS DISTINCT FROM ROW(NEW.id,NEW.subscription_id,NEW.purpose,NEW.period_start,NEW.period_end,NEW.deadline,NEW.amount,NEW.commission_basis,NEW.affiliate_code_id,NEW.idempotency_key,NEW.waived_from,NEW.created_at)
    OR (OLD.invoice_valid_until IS NOT NULL AND ROW(OLD.invoice_issued_at,OLD.invoice_valid_until) IS DISTINCT FROM ROW(NEW.invoice_issued_at,NEW.invoice_valid_until))
    OR (OLD.state='SETTLED' AND ROW(OLD.state,OLD.settlement_identifier,OLD.settled_at) IS DISTINCT FROM ROW(NEW.state,NEW.settlement_identifier,NEW.settled_at)) THEN
    RAISE EXCEPTION 'BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER billing_obligations_snapshot_guard BEFORE UPDATE OR DELETE ON public.billing_obligations FOR EACH ROW EXECUTE FUNCTION public.pipzora_obligation_snapshot_guard();
--> statement-breakpoint
CREATE FUNCTION public.pipzora_billing_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.billing_obligation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.billing_obligations o JOIN public.weekly_subscriptions s ON s.id=o.subscription_id
    WHERE o.id=NEW.billing_obligation_id AND s.user_id=NEW.user_id AND o.purpose=NEW.purpose
      AND (NEW.purpose<>'SUBSCRIPTION_PURCHASE' OR s.initial_checkout_id=NEW.challenge_checkout_id)
  ) THEN RAISE EXCEPTION 'BILLING_PAYMENT_AUTHORITY_MISMATCH' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' AND OLD.billing_obligation_id IS NOT NULL AND ROW(OLD.user_id,OLD.purpose,OLD.billing_obligation_id,OLD.challenge_checkout_id,OLD.public_payment_id)
    IS DISTINCT FROM ROW(NEW.user_id,NEW.purpose,NEW.billing_obligation_id,NEW.challenge_checkout_id,NEW.public_payment_id) THEN
    RAISE EXCEPTION 'BILLING_PAYMENT_IDENTITY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payments_billing_guard BEFORE INSERT OR UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_payment_guard();
--> statement-breakpoint
CREATE FUNCTION public.pipzora_billing_period_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.billing_obligations o JOIN public.payments p ON p.billing_obligation_id=o.id JOIN public.weekly_subscriptions s ON s.id=o.subscription_id
    WHERE o.id=NEW.obligation_id AND s.id=NEW.subscription_id AND p.id=NEW.payment_id AND p.user_id=s.user_id
      AND p.status='CONFIRMED' AND o.state='DUE' AND o.period_start=NEW.period_start AND o.period_end=NEW.period_end) THEN
    RAISE EXCEPTION 'BILLING_PERIOD_AUTHORITY_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER billing_periods_authority_guard BEFORE INSERT ON public.billing_periods FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_period_guard();
--> statement-breakpoint
REVOKE ALL ON public.weekly_subscriptions,public.billing_obligations,public.billing_periods,public.affiliate_customer_links,public.weekly_affiliate_commissions FROM PUBLIC;
--> statement-breakpoint
-- A weekly checkout cannot fall through to the old one-time payment purpose,
-- including a crash between checkout reservation and subscription registration.
CREATE FUNCTION public.pipzora_weekly_checkout_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.challenge_checkout_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.challenge_checkouts c JOIN public.challenge_products p ON p.id=c.challenge_product_id
    WHERE c.id=NEW.challenge_checkout_id AND p.billing_kind='WEEKLY'
  ) AND (NEW.purpose<>'SUBSCRIPTION_PURCHASE' OR NEW.billing_obligation_id IS NULL) THEN
    RAISE EXCEPTION 'BILLING_PAYMENT_PURPOSE_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payments_weekly_checkout_guard BEFORE INSERT OR UPDATE ON public.payments FOR EACH ROW EXECUTE FUNCTION public.pipzora_weekly_checkout_payment_guard();
--> statement-breakpoint
-- A timely authenticated receipt can authorize delayed processing. Its clock
-- witness and authenticated identity must therefore remain immutable.
CREATE FUNCTION public.pipzora_billing_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.payments p WHERE p.billing_obligation_id IS NOT NULL
    AND p.public_payment_id=OLD.safe_metadata->>'orderId') THEN
    IF TG_OP='DELETE' OR ROW(OLD.provider,OLD.provider_event_id,OLD.payload_hash,OLD.received_at,
        OLD.safe_metadata->>'orderId',OLD.safe_metadata->>'transactionId',OLD.safe_metadata->>'providerStatus')
      IS DISTINCT FROM ROW(NEW.provider,NEW.provider_event_id,NEW.payload_hash,NEW.received_at,
        NEW.safe_metadata->>'orderId',NEW.safe_metadata->>'transactionId',NEW.safe_metadata->>'providerStatus') THEN
      RAISE EXCEPTION 'BILLING_AUTHENTICATED_RECEIPT_IMMUTABLE' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payment_events_billing_receipt_guard BEFORE UPDATE OR DELETE ON public.payment_events FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_receipt_guard();
