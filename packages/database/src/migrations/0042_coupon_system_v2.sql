CREATE TABLE "coupon_billing_redemptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reservation_id" uuid NOT NULL,
	"payment_id" uuid,
	"grant_id" uuid,
	"redeemed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "coupon_billing_redemptions_reservation_id_unique" UNIQUE("reservation_id"),
	CONSTRAINT "coupon_billing_redemptions_payment_id_unique" UNIQUE("payment_id"),
	CONSTRAINT "coupon_billing_redemptions_grant_id_unique" UNIQUE("grant_id"),
	CONSTRAINT "coupon_billing_redemptions_authority_check" CHECK (("coupon_billing_redemptions"."payment_id" IS NULL) <> ("coupon_billing_redemptions"."grant_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "coupon_campaign_audit" (
	"id" uuid PRIMARY KEY NOT NULL,
	"coupon_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"before" jsonb,
	"after" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "coupon_campaign_audit_reason_check" CHECK (length(trim("coupon_campaign_audit"."reason")) >= 3)
);
--> statement-breakpoint
CREATE TABLE "coupon_grants" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reservation_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"consideration" numeric(24, 8) NOT NULL,
	"coupon_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "coupon_grants_reservation_id_unique" UNIQUE("reservation_id"),
	CONSTRAINT "coupon_grants_obligation_id_unique" UNIQUE("obligation_id"),
	CONSTRAINT "coupon_grants_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "coupon_grants_zero_check" CHECK ("coupon_grants"."consideration" = 0)
);
--> statement-breakpoint
CREATE TABLE "coupon_reservations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"coupon_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"base_amount" numeric(24, 8) NOT NULL,
	"discount_amount" numeric(24, 8) NOT NULL,
	"final_amount" numeric(24, 8) NOT NULL,
	"coupon_snapshot" jsonb NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "coupon_reservations_obligation_id_unique" UNIQUE("obligation_id"),
	CONSTRAINT "coupon_reservations_amount_check" CHECK ("coupon_reservations"."base_amount" > 0 AND "coupon_reservations"."discount_amount" > 0 AND "coupon_reservations"."discount_amount" <= "coupon_reservations"."base_amount" AND "coupon_reservations"."final_amount" = "coupon_reservations"."base_amount"-"coupon_reservations"."discount_amount" AND "coupon_reservations"."base_amount" <> 'NaN'::numeric),
	CONSTRAINT "coupon_reservations_state_check" CHECK ("coupon_reservations"."state" IN ('HELD','REDEEMED','RELEASED') AND (("coupon_reservations"."state" = 'HELD') = ("coupon_reservations"."resolved_at" IS NULL)))
);
--> statement-breakpoint
ALTER TABLE "billing_obligations" DROP CONSTRAINT "billing_obligations_state_check";--> statement-breakpoint
ALTER TABLE "billing_obligations" DROP CONSTRAINT "billing_obligations_amount_check";--> statement-breakpoint
ALTER TABLE "billing_periods" ALTER COLUMN "payment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "campaign_name" text;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "draft" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "terms" jsonb;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "budget" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "free_grant_approved_by" uuid;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "updated_by_admin_id" uuid;--> statement-breakpoint
ALTER TABLE "coupons" ADD COLUMN "weekly_period_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "base_amount" numeric(24, 8);--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD COLUMN "discount_amount" numeric(24, 8) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_periods" ADD COLUMN "grant_id" uuid;--> statement-breakpoint
ALTER TABLE "coupon_billing_redemptions" ADD CONSTRAINT "coupon_billing_redemptions_reservation_id_coupon_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."coupon_reservations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_billing_redemptions" ADD CONSTRAINT "coupon_billing_redemptions_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_billing_redemptions" ADD CONSTRAINT "coupon_billing_redemptions_grant_id_coupon_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."coupon_grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_campaign_audit" ADD CONSTRAINT "coupon_campaign_audit_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_campaign_audit" ADD CONSTRAINT "coupon_campaign_audit_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_grants" ADD CONSTRAINT "coupon_grants_reservation_id_coupon_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."coupon_reservations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_grants" ADD CONSTRAINT "coupon_grants_obligation_id_billing_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_grants" ADD CONSTRAINT "coupon_grants_subscription_id_weekly_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."weekly_subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_grants" ADD CONSTRAINT "coupon_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_reservations" ADD CONSTRAINT "coupon_reservations_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_reservations" ADD CONSTRAINT "coupon_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_reservations" ADD CONSTRAINT "coupon_reservations_obligation_id_billing_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."billing_obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coupon_reservations_customer_once_idx" ON "coupon_reservations" USING btree ("coupon_id","user_id") WHERE "coupon_reservations"."state" <> 'RELEASED';--> statement-breakpoint
CREATE INDEX "coupon_reservations_capacity_idx" ON "coupon_reservations" USING btree ("coupon_id","user_id","state");--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_free_grant_approved_by_admin_identities_id_fk" FOREIGN KEY ("free_grant_approved_by") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_updated_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("updated_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_grant_id_coupon_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."coupon_grants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_grant_id_unique" UNIQUE("grant_id");--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_v2_terms_check" CHECK ("coupons"."terms" IS NULL OR (
      "coupons"."campaign_name" IS NOT NULL AND length("coupons"."campaign_name") > 0
      AND jsonb_typeof("coupons"."terms")='object'
      AND "coupons"."terms" ?& ARRAY['productIds','accountSizes','allActiveProducts','purposes','firstPurchaseOnly','customerIds']
      AND jsonb_typeof("coupons"."terms"->'productIds')='array' AND jsonb_typeof("coupons"."terms"->'accountSizes')='array'
      AND jsonb_typeof("coupons"."terms"->'purposes')='array' AND jsonb_array_length("coupons"."terms"->'purposes')>0
      AND jsonb_typeof("coupons"."terms"->'customerIds')='array'
      AND ("coupons"."terms"->>'allActiveProducts')::boolean IS NOT NULL AND ("coupons"."terms"->>'firstPurchaseOnly')::boolean IS NOT NULL
      AND ("coupons"."global_usage_limit" IS NULL OR "coupons"."global_usage_limit">0)
      AND NOT ("coupons"."active" AND "coupons"."draft")
      AND "coupons"."code_normalized" ~ '^[A-Z0-9_-]{3,64}$' AND "coupons"."code_normalized"=upper(trim("coupons"."code_display"))
      AND "coupons"."discount_value" > 0 AND "coupons"."discount_value" <> 'NaN'::numeric
      AND ("coupons"."discount_type" <> 'PERCENTAGE' OR "coupons"."discount_value" BETWEEN 1 AND 100)
      AND ("coupons"."budget" IS NULL OR ("coupons"."budget" > 0 AND "coupons"."budget" <> 'NaN'::numeric))
      AND NOT ("coupons"."terms" ?| ARRAY['perCustomerLimit','eligiblePeriods','durationEndsAt'])
      AND "coupons"."reuse_policy"='ONE_TIME_PER_USER'
      AND "coupons"."weekly_period_start" IS NOT NULL
      AND date_trunc('week',"coupons"."weekly_period_start" AT TIME ZONE 'UTC')="coupons"."weekly_period_start" AT TIME ZONE 'UTC'
      AND "coupons"."starts_at" IS NOT NULL AND "coupons"."expires_at" IS NOT NULL
      AND "coupons"."starts_at" >= "coupons"."weekly_period_start" - interval '48 hours'
      AND "coupons"."starts_at" < "coupons"."expires_at" AND "coupons"."expires_at" <= "coupons"."weekly_period_start"
    ));--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_state_check" CHECK ("billing_obligations"."state" IN ('DUE', 'SETTLED', 'WAIVED', 'REVIEW', 'PROMOTED'));--> statement-breakpoint
ALTER TABLE "billing_obligations" ADD CONSTRAINT "billing_obligations_amount_check" CHECK ("billing_obligations"."amount" >= 0 AND "billing_obligations"."discount_amount" >= 0 AND "billing_obligations"."commission_basis" > 0 AND "billing_obligations"."amount" <> 'NaN'::numeric AND "billing_obligations"."discount_amount" <> 'NaN'::numeric AND "billing_obligations"."amount"+"billing_obligations"."discount_amount"=COALESCE("billing_obligations"."base_amount","billing_obligations"."amount") AND ("billing_obligations"."purpose" = 'FUNDED_UNLOCK' AND COALESCE("billing_obligations"."base_amount","billing_obligations"."amount") = "billing_obligations"."commission_basis" * 3 OR "billing_obligations"."purpose" <> 'FUNDED_UNLOCK' AND COALESCE("billing_obligations"."base_amount","billing_obligations"."amount") = "billing_obligations"."commission_basis"));--> statement-breakpoint
ALTER TABLE "billing_periods" ADD CONSTRAINT "billing_periods_consideration_check" CHECK (("billing_periods"."payment_id" IS NULL) <> ("billing_periods"."grant_id" IS NULL));
--> statement-breakpoint
-- Only a newly-created obligation may acquire a promotional price; an issued price never changes.
CREATE OR REPLACE FUNCTION public.pipzora_obligation_snapshot_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE price_changed boolean;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514'; END IF;
  price_changed := ROW(OLD.amount,OLD.base_amount,OLD.discount_amount) IS DISTINCT FROM ROW(NEW.amount,NEW.base_amount,NEW.discount_amount);
  IF ROW(OLD.id,OLD.subscription_id,OLD.purpose,OLD.period_start,OLD.period_end,OLD.deadline,OLD.commission_basis,OLD.affiliate_code_id,OLD.idempotency_key,OLD.waived_from,OLD.created_at)
    IS DISTINCT FROM ROW(NEW.id,NEW.subscription_id,NEW.purpose,NEW.period_start,NEW.period_end,NEW.deadline,NEW.commission_basis,NEW.affiliate_code_id,NEW.idempotency_key,NEW.waived_from,NEW.created_at)
    OR (OLD.invoice_valid_until IS NOT NULL AND ROW(OLD.invoice_issued_at,OLD.invoice_valid_until) IS DISTINCT FROM ROW(NEW.invoice_issued_at,NEW.invoice_valid_until))
    OR (OLD.state IN ('SETTLED','PROMOTED') AND ROW(OLD.state,OLD.settlement_identifier,OLD.settled_at) IS DISTINCT FROM ROW(NEW.state,NEW.settlement_identifier,NEW.settled_at)) THEN
    RAISE EXCEPTION 'BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF price_changed AND NOT (
    OLD.state='DUE' AND OLD.discount_amount=0 AND OLD.base_amount IS NULL AND OLD.invoice_issued_at IS NULL
    AND EXISTS(SELECT 1 FROM public.billing_obligations o WHERE o.id=OLD.id AND o.xmin::text::bigint=(txid_current() % 4294967296))
    AND NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.billing_obligation_id=OLD.id)
    AND EXISTS(SELECT 1 FROM public.coupon_reservations r WHERE r.obligation_id=OLD.id AND r.state='HELD' AND r.base_amount=OLD.amount AND r.base_amount=NEW.base_amount AND r.discount_amount=NEW.discount_amount AND r.final_amount=NEW.amount)
  ) THEN RAISE EXCEPTION 'BILLING_OBLIGATION_PRICE_IMMUTABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.pipzora_billing_period_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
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
CREATE FUNCTION public.pipzora_coupon_reservation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='DELETE' OR ROW(OLD.id,OLD.coupon_id,OLD.user_id,OLD.obligation_id,OLD.base_amount,OLD.discount_amount,OLD.final_amount,OLD.coupon_snapshot,OLD.created_at)
    IS DISTINCT FROM ROW(NEW.id,NEW.coupon_id,NEW.user_id,NEW.obligation_id,NEW.base_amount,NEW.discount_amount,NEW.final_amount,NEW.coupon_snapshot,NEW.created_at)
    OR OLD.state<>'HELD' THEN RAISE EXCEPTION 'COUPON_RESERVATION_IMMUTABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER coupon_reservations_guard BEFORE UPDATE OR DELETE ON public.coupon_reservations FOR EACH ROW EXECUTE FUNCTION public.pipzora_coupon_reservation_guard();
--> statement-breakpoint
CREATE TRIGGER coupon_grants_immutable BEFORE UPDATE OR DELETE ON public.coupon_grants FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_immutable();
--> statement-breakpoint
CREATE TRIGGER coupon_campaign_audit_immutable BEFORE UPDATE OR DELETE ON public.coupon_campaign_audit FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_immutable();
--> statement-breakpoint
CREATE TRIGGER coupon_billing_redemptions_immutable BEFORE UPDATE OR DELETE ON public.coupon_billing_redemptions FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_immutable();
--> statement-breakpoint
CREATE TRIGGER coupon_redemptions_immutable BEFORE UPDATE OR DELETE ON public.coupon_redemptions FOR EACH ROW EXECUTE FUNCTION public.pipzora_billing_immutable();
--> statement-breakpoint
-- Deferred checks allow a single transaction to compose the canonical lifecycle without a fake payment.
CREATE FUNCTION public.pipzora_coupon_obligation_evidence() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE o public.billing_obligations;
BEGIN
  SELECT * INTO o FROM public.billing_obligations WHERE id=NEW.id;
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
      AND NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.billing_obligation_id=o.id)) THEN
    RAISE EXCEPTION 'COUPON_GRANT_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER billing_obligations_promotion_evidence AFTER INSERT OR UPDATE ON public.billing_obligations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.pipzora_coupon_obligation_evidence();
--> statement-breakpoint
CREATE FUNCTION public.pipzora_coupon_redemption_authority() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.coupon_reservations r JOIN public.billing_obligations o ON o.id=r.obligation_id WHERE r.id=NEW.reservation_id AND r.state='REDEEMED' AND
    ((NEW.payment_id IS NOT NULL AND r.final_amount>0 AND o.state='SETTLED' AND EXISTS(SELECT 1 FROM public.payments p WHERE p.id=NEW.payment_id AND p.billing_obligation_id=o.id AND p.status='CONFIRMED'))
    OR (NEW.grant_id IS NOT NULL AND r.final_amount=0 AND o.state='PROMOTED' AND EXISTS(SELECT 1 FROM public.coupon_grants g WHERE g.id=NEW.grant_id AND g.reservation_id=r.id)))) THEN
    RAISE EXCEPTION 'COUPON_REDEMPTION_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER coupon_billing_redemptions_authority AFTER INSERT ON public.coupon_billing_redemptions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.pipzora_coupon_redemption_authority();
--> statement-breakpoint
REVOKE ALL ON public.coupon_reservations,public.coupon_grants,public.coupon_campaign_audit,public.coupon_billing_redemptions FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.pipzora_coupon_reservation_authority() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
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
    OR NOT EXISTS(SELECT 1 FROM public.billing_obligations o JOIN public.weekly_subscriptions s ON s.id=o.subscription_id WHERE o.id=NEW.obligation_id AND s.user_id=NEW.user_id AND o.period_start=c.weekly_period_start AND NEW.created_at>=c.weekly_period_start-interval '48 hours' AND NEW.created_at<c.weekly_period_start AND o.state='DUE' AND o.discount_amount=0 AND o.amount=NEW.base_amount AND o.purpose=ANY(ARRAY(SELECT jsonb_array_elements_text(c.terms->'purposes')))) THEN
    RAISE EXCEPTION 'COUPON_RESERVATION_AUTHORITY_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF NEW.final_amount=0 AND (c.free_grant_approved_by IS NULL OR NEW.coupon_snapshot->>'free_grant_approved_by' IS DISTINCT FROM c.free_grant_approved_by::text) THEN
    RAISE EXCEPTION 'COUPON_FREE_GRANT_NOT_APPROVED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER coupon_reservations_authority BEFORE INSERT ON public.coupon_reservations FOR EACH ROW EXECUTE FUNCTION public.pipzora_coupon_reservation_authority();
--> statement-breakpoint
CREATE FUNCTION public.pipzora_coupon_grant_authority() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.coupon_reservations r JOIN public.billing_obligations o ON o.id=r.obligation_id
    JOIN public.weekly_subscriptions s ON s.id=o.subscription_id WHERE r.id=NEW.reservation_id
    AND r.obligation_id=NEW.obligation_id AND r.user_id=NEW.user_id AND s.user_id=NEW.user_id AND s.id=NEW.subscription_id
    AND o.state='DUE' AND o.amount=0 AND r.final_amount=0 AND r.state='HELD' AND r.coupon_snapshot=NEW.coupon_snapshot
    AND NEW.idempotency_key=o.idempotency_key AND NEW.consideration=0 AND r.coupon_snapshot->>'free_grant_approved_by' IS NOT NULL) THEN
    RAISE EXCEPTION 'COUPON_GRANT_AUTHORITY_REQUIRED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER coupon_grants_authority BEFORE INSERT ON public.coupon_grants FOR EACH ROW EXECUTE FUNCTION public.pipzora_coupon_grant_authority();

--> statement-breakpoint
-- A code can never be retargeted to another weekly period, including after expiry/deactivation.
CREATE FUNCTION public.pipzora_coupon_period_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.weekly_period_start IS NOT NULL AND OLD.code_normalized IS DISTINCT FROM NEW.code_normalized THEN
    RAISE EXCEPTION 'COUPON_CODE_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF OLD.weekly_period_start IS NOT NULL AND OLD.weekly_period_start IS DISTINCT FROM NEW.weekly_period_start THEN
    RAISE EXCEPTION 'COUPON_PERIOD_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER coupons_period_guard BEFORE UPDATE ON public.coupons FOR EACH ROW EXECUTE FUNCTION public.pipzora_coupon_period_guard();
