ALTER TABLE payments DROP CONSTRAINT payments_asset_check;
--> statement-breakpoint
ALTER TABLE payments DROP CONSTRAINT payments_status_check;
--> statement-breakpoint
ALTER TABLE payments ALTER COLUMN expected_asset_quantity TYPE numeric(38,18);
--> statement-breakpoint
ALTER TABLE payments ALTER COLUMN received_asset_quantity TYPE numeric(38,18);
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN last_provider_contact_at timestamptz;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN next_reconciliation_at timestamptz;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN reconciliation_attempt_count bigint NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN reconciliation_claim_id uuid;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN reconciliation_claimed_at timestamptz;
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN manual_review_reason text;
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_asset_check CHECK (asset IN ('CRYPTO','BTC','USDT'));
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_status_check CHECK (status IN ('CREATED','CREATE_UNKNOWN','AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED','MISMATCH_REVIEW','MANUAL_REVIEW','EXPIRED','FAILED','REFUNDED'));
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_reconciliation_attempt_count_check CHECK (reconciliation_attempt_count >= 0);
--> statement-breakpoint
ALTER TABLE payments ADD CONSTRAINT payments_reconciliation_claim_check CHECK ((reconciliation_claim_id IS NULL) = (reconciliation_claimed_at IS NULL));
--> statement-breakpoint
CREATE INDEX payments_reconciliation_due_idx ON payments(next_reconciliation_at,status);
--> statement-breakpoint

ALTER TABLE payment_mismatch_reviews DROP CONSTRAINT payment_mismatch_reviews_expected_asset_quantity_check;
--> statement-breakpoint
ALTER TABLE payment_mismatch_reviews DROP CONSTRAINT payment_mismatch_reviews_received_asset_quantity_check;
--> statement-breakpoint
ALTER TABLE payment_mismatch_reviews DROP CONSTRAINT payment_mismatch_reviews_asset_check;
--> statement-breakpoint
ALTER TABLE payment_mismatch_reviews ALTER COLUMN expected_asset_quantity TYPE numeric(38,18);
--> statement-breakpoint
ALTER TABLE payment_mismatch_reviews ALTER COLUMN received_asset_quantity TYPE numeric(38,18);
--> statement-breakpoint
ALTER TABLE payment_mismatch_reviews ADD CONSTRAINT payment_mismatch_reviews_expected_asset_quantity_check CHECK (expected_asset_quantity IS NULL OR expected_asset_quantity > 0);
--> statement-breakpoint
ALTER TABLE payment_mismatch_reviews ADD CONSTRAINT payment_mismatch_reviews_received_asset_quantity_check CHECK (received_asset_quantity IS NULL OR received_asset_quantity >= 0);
--> statement-breakpoint
ALTER TABLE payment_mismatch_reviews ADD CONSTRAINT payment_mismatch_reviews_asset_check CHECK (asset IN ('CRYPTO','BTC','USDT'));
--> statement-breakpoint

CREATE TABLE payment_provider_invoices (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id),
  provider text NOT NULL CHECK (provider = 'PLISIO'),
  provider_transaction_id text NOT NULL,
  provider_order_id text NOT NULL,
  parent_transaction_id text,
  relationship text NOT NULL CHECK (relationship IN ('ROOT','CHILD')),
  provider_status text NOT NULL,
  source_amount numeric(24,8),
  source_currency text,
  crypto_amount numeric(38,18),
  crypto_currency text,
  received_amount numeric(38,18),
  switch_id text,
  safe_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  UNIQUE (provider,provider_transaction_id)
);
--> statement-breakpoint
CREATE INDEX payment_provider_invoices_payment_idx ON payment_provider_invoices(payment_id,first_seen_at);
--> statement-breakpoint
CREATE INDEX payment_provider_invoices_order_idx ON payment_provider_invoices(provider,provider_order_id);
--> statement-breakpoint

CREATE TABLE payment_reconciliation_attempts (
  id uuid PRIMARY KEY,
  payment_id uuid NOT NULL REFERENCES payments(id),
  provider text NOT NULL CHECK (provider = 'PLISIO'),
  trigger text NOT NULL CHECK (trigger IN ('CREATE_RECOVERY','CALLBACK','SCHEDULED','ADMIN')),
  outcome text NOT NULL CHECK (outcome IN ('SUCCEEDED','FAILED','SKIPPED')),
  provider_status text,
  error_code text,
  safe_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX payment_reconciliation_attempts_payment_idx ON payment_reconciliation_attempts(payment_id,started_at DESC);
--> statement-breakpoint
CREATE INDEX payment_reconciliation_attempts_outcome_idx ON payment_reconciliation_attempts(outcome,started_at);

