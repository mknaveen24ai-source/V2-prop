-- PV-ROLLING-MODEL-002 NOWPayments (NP-U1): NOWPayments (and the MOCK test provider) replace Plisio as the incoming
-- crypto payment provider. Forward-only and additive: no DML, no row is rewritten, no earlier migration is edited,
-- every historical Plisio row stays readable under the widened provider CHECKs. Apply on a populated database with a
-- session lock_timeout (for example 5s) and retry: ALTER TABLE on payments and payment_provider_invoices and CREATE
-- TRIGGER take SHARE ROW EXCLUSIVE / ACCESS EXCLUSIVE locks briefly.
-- payments: three separate deadlines, the durable intent fingerprint and the F3 reconciliation counters.
ALTER TABLE "payments" ADD COLUMN "checkout_deadline_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "provider_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "quote_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "intent_fingerprint" text;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reconciliation_consecutive_failures" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "reconciliation_success_count" bigint DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "last_reconciliation_success_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reconciliation_consecutive_failures_check" CHECK ("reconciliation_consecutive_failures" >= 0);
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_reconciliation_success_count_check" CHECK ("reconciliation_success_count" >= 0);
--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_intent_fingerprint_check" CHECK ("intent_fingerprint" IS NULL OR "intent_fingerprint" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_intent_fingerprint_unique" ON "payments" USING btree ("provider","intent_fingerprint") WHERE "intent_fingerprint" IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION public.guard_payment_intent_fingerprint() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD.intent_fingerprint IS NOT NULL AND NEW.intent_fingerprint IS DISTINCT FROM OLD.intent_fingerprint THEN
    RAISE EXCEPTION 'PAYMENT_INTENT_FINGERPRINT_IMMUTABLE: the payment intent fingerprint never changes once set' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_payment_intent_fingerprint() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER payments_intent_fingerprint_guard BEFORE UPDATE ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.guard_payment_intent_fingerprint();
--> statement-breakpoint
-- payment_provider_invoices: one row per provider payment, provider widened, NOWPayments evidence columns.
ALTER TABLE "payment_provider_invoices" DROP CONSTRAINT "payment_provider_invoices_provider_check";
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD CONSTRAINT "payment_provider_invoices_provider_check" CHECK ("provider" IN ('PLISIO', 'NOWPAYMENTS', 'MOCK'));
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "provider_invoice_id" text;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "network" text;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "required_crypto_amount_first_seen" numeric(38,18);
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "required_crypto_amount_latest" numeric(38,18);
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "outcome_amount" numeric(38,18);
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "outcome_currency" text;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "actually_paid_fiat" numeric(24,8);
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "origin_type" text;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "provider_created_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "provider_updated_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "provider_expiry_estimate_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD COLUMN "evidence_hash" text;
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD CONSTRAINT "payment_provider_invoices_evidence_amounts_check" CHECK (
	("required_crypto_amount_first_seen" IS NULL OR "required_crypto_amount_first_seen" >= 0)
	AND ("required_crypto_amount_latest" IS NULL OR "required_crypto_amount_latest" >= 0)
	AND ("outcome_amount" IS NULL OR "outcome_amount" >= 0)
	AND ("actually_paid_fiat" IS NULL OR "actually_paid_fiat" >= 0));
--> statement-breakpoint
ALTER TABLE "payment_provider_invoices" ADD CONSTRAINT "payment_provider_invoices_evidence_hash_check" CHECK ("evidence_hash" IS NULL OR "evidence_hash" ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
CREATE INDEX "payment_provider_invoices_provider_invoice_idx" ON "payment_provider_invoices" USING btree ("provider","provider_invoice_id") WHERE "provider_invoice_id" IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION public.guard_payment_provider_invoice_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id THEN
    RAISE EXCEPTION 'PAYMENT_PROVIDER_PAYMENT_BINDING_IMMUTABLE: a provider payment belongs to exactly one local payment' USING ERRCODE = '23514';
  END IF;
  IF NEW.provider IS DISTINCT FROM OLD.provider OR NEW.provider_transaction_id IS DISTINCT FROM OLD.provider_transaction_id THEN
    RAISE EXCEPTION 'PAYMENT_PROVIDER_TRANSACTION_IMMUTABLE: the provider payment identity never changes' USING ERRCODE = '23514';
  END IF;
  IF OLD.provider_invoice_id IS NOT NULL AND NEW.provider_invoice_id IS DISTINCT FROM OLD.provider_invoice_id THEN
    RAISE EXCEPTION 'PAYMENT_PROVIDER_INVOICE_IMMUTABLE: the provider invoice id never changes once set' USING ERRCODE = '23514';
  END IF;
  IF OLD.required_crypto_amount_first_seen IS NOT NULL
     AND NEW.required_crypto_amount_first_seen IS DISTINCT FROM OLD.required_crypto_amount_first_seen THEN
    RAISE EXCEPTION 'PAYMENT_REQUIRED_AMOUNT_FIRST_SEEN_IMMUTABLE: the first authenticated required amount never changes once set' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_payment_provider_invoice_identity() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER payment_provider_invoices_identity_guard BEFORE UPDATE ON public.payment_provider_invoices
FOR EACH ROW EXECUTE FUNCTION public.guard_payment_provider_invoice_identity();
--> statement-breakpoint
-- payment_reconciliation_attempts: provider widened, INBOX trigger value.
ALTER TABLE "payment_reconciliation_attempts" DROP CONSTRAINT "payment_reconciliation_attempts_provider_check";
--> statement-breakpoint
ALTER TABLE "payment_reconciliation_attempts" ADD CONSTRAINT "payment_reconciliation_attempts_provider_check" CHECK ("provider" IN ('PLISIO', 'NOWPAYMENTS', 'MOCK'));
--> statement-breakpoint
ALTER TABLE "payment_reconciliation_attempts" DROP CONSTRAINT "payment_reconciliation_attempts_trigger_check";
--> statement-breakpoint
ALTER TABLE "payment_reconciliation_attempts" ADD CONSTRAINT "payment_reconciliation_attempts_trigger_check" CHECK ("trigger" IN ('CREATE_RECOVERY', 'CALLBACK', 'SCHEDULED', 'ADMIN', 'INBOX'));
--> statement-breakpoint
-- payment_provider_inbox: durable, authenticated provider notifications (no signature and no raw body are stored).
CREATE TABLE "payment_provider_inbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"raw_body_sha256" text NOT NULL,
	"financial_identity" text NOT NULL,
	"signature_profile" text,
	"provider_payment_id" text NOT NULL,
	"provider_order_id" text,
	"payment_id" uuid,
	"provider_status" text,
	"evidence" jsonb NOT NULL,
	"body_bytes" integer NOT NULL,
	"state" text DEFAULT 'PENDING' NOT NULL,
	"received_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"due_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"claim_id" uuid,
	"claim_generation" bigint DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"completion" text,
	CONSTRAINT "payment_provider_inbox_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action,
	CONSTRAINT "payment_provider_inbox_raw_body_unique" UNIQUE ("provider", "raw_body_sha256"),
	CONSTRAINT "payment_provider_inbox_financial_identity_unique" UNIQUE ("provider", "financial_identity"),
	CONSTRAINT "payment_provider_inbox_provider_check" CHECK ("provider" IN ('NOWPAYMENTS', 'MOCK')),
	CONSTRAINT "payment_provider_inbox_state_check" CHECK ("state" IN ('PENDING', 'PROCESSING', 'COMPLETED', 'UNBOUND', 'FAILED_REVIEW')),
	CONSTRAINT "payment_provider_inbox_raw_body_sha256_check" CHECK ("raw_body_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "payment_provider_inbox_financial_identity_check" CHECK ("financial_identity" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "payment_provider_inbox_signature_profile_check" CHECK (
		("provider" = 'NOWPAYMENTS' AND "signature_profile" IS NOT NULL AND "signature_profile" IN ('SORTED_RECURSIVE_JS_NUMBERS', 'SORTED_RECURSIVE_RAW_TOKENS', 'SORTED_TOP_LEVEL_JS_NUMBERS'))
		OR ("provider" = 'MOCK' AND "signature_profile" IS NULL)),
	CONSTRAINT "payment_provider_inbox_evidence_check" CHECK (jsonb_typeof("evidence") = 'object' AND octet_length("evidence"::text) < 16384),
	CONSTRAINT "payment_provider_inbox_body_bytes_check" CHECK ("body_bytes" >= 0 AND "body_bytes" <= 65536),
	CONSTRAINT "payment_provider_inbox_consecutive_failures_check" CHECK ("consecutive_failures" >= 0),
	CONSTRAINT "payment_provider_inbox_claim_generation_check" CHECK ("claim_generation" >= 0),
	CONSTRAINT "payment_provider_inbox_claim_check" CHECK (("claim_id" IS NULL) = ("claimed_at" IS NULL))
);
--> statement-breakpoint
CREATE INDEX "payment_provider_inbox_state_due_idx" ON "payment_provider_inbox" USING btree ("state","due_at");
--> statement-breakpoint
CREATE INDEX "payment_provider_inbox_provider_payment_idx" ON "payment_provider_inbox" USING btree ("provider","provider_payment_id");
--> statement-breakpoint
CREATE INDEX "payment_provider_inbox_payment_idx" ON "payment_provider_inbox" USING btree ("payment_id") WHERE "payment_id" IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION public.guard_payment_provider_inbox_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.provider IS DISTINCT FROM OLD.provider
     OR NEW.raw_body_sha256 IS DISTINCT FROM OLD.raw_body_sha256
     OR NEW.financial_identity IS DISTINCT FROM OLD.financial_identity
     OR NEW.signature_profile IS DISTINCT FROM OLD.signature_profile
     OR NEW.provider_payment_id IS DISTINCT FROM OLD.provider_payment_id
     OR NEW.evidence IS DISTINCT FROM OLD.evidence
     OR NEW.body_bytes IS DISTINCT FROM OLD.body_bytes
     OR NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'PAYMENT_INBOX_EVIDENCE_IMMUTABLE: an authenticated provider notification is never rewritten' USING ERRCODE = '23514';
  END IF;
  IF (OLD.payment_id IS NOT NULL AND NEW.payment_id IS DISTINCT FROM OLD.payment_id)
     OR (OLD.provider_order_id IS NOT NULL AND NEW.provider_order_id IS DISTINCT FROM OLD.provider_order_id) THEN
    RAISE EXCEPTION 'PAYMENT_INBOX_BINDING_IMMUTABLE: an inbox row binds to one payment once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_payment_provider_inbox_evidence() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER payment_provider_inbox_evidence_guard BEFORE UPDATE ON public.payment_provider_inbox
FOR EACH ROW EXECUTE FUNCTION public.guard_payment_provider_inbox_evidence();
