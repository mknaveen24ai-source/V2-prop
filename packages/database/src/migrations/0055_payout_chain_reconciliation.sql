-- P-02 (D-05, D-44, D-45): payout transfers carry who marked them paid and an independent,
-- on-chain reconciliation result. Forward-only: new nullable/defaulted columns on
-- payout_provider_transfers, one new append-only table and two guard functions. Nothing in the
-- payout state machine, the tier/cycle counting or the ledger changes: a payout stays PAID
-- whatever the reconciliation says (D-44), and the destination stays encrypted on
-- payout_requests.wallet_address_encrypted.
--
-- reconciliation_status is separate from outcome_state (the operator's claim):
--   PENDING                 not checked yet, or found but not yet confirmed enough
--   SOURCE_UNAVAILABLE      the public chain data source failed; retried with backoff
--   MATCHED                 chain data agrees with the recorded transfer (final)
--   RECONCILIATION_MISMATCH chain data contradicts it, or nothing was found after the grace
--                           period (final)
-- A MATCHED or RECONCILIATION_MISMATCH result is final. Only an audited admin resolution
-- (payout_reconciliation_resolutions) can reopen it, and a resolution never decides the outcome:
-- it sends the transfer back to PENDING (optionally with a corrected transaction reference) so
-- chain data decides again.
ALTER TABLE "payout_provider_transfers"
	ADD COLUMN "marked_paid_by_admin_id" uuid,
	ADD COLUMN "btc_usd_rate" numeric(24, 8),
	ADD COLUMN "reconciliation_status" text DEFAULT 'PENDING' NOT NULL,
	ADD COLUMN "reconciliation_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	ADD COLUMN "reconciliation_attempts" integer DEFAULT 0 NOT NULL,
	ADD COLUMN "reconciliation_next_attempt_at" timestamp with time zone,
	ADD COLUMN "reconciled_at" timestamp with time zone;
--> statement-breakpoint
-- Who marked it paid, from the append-only payout_status_events (0050). Rows without a PAID admin
-- event (hand-inserted fixtures) stay NULL; the API always writes the column from now on.
UPDATE "payout_provider_transfers" AS transfer
   SET "marked_paid_by_admin_id" = paid."actor_id"
  FROM (
	SELECT DISTINCT ON ("payout_id") "payout_id", "actor_id"
	  FROM "payout_status_events"
	 WHERE "to_status" = 'PAID' AND "actor_type" = 'ADMIN' AND "actor_id" IS NOT NULL
	 ORDER BY "payout_id", "created_at" DESC
  ) AS paid
 WHERE paid."payout_id" = transfer."payout_id";
--> statement-breakpoint
-- D-48: the BTC/USD rate the admin used when recording a BTC quantity (audit evidence only; the
-- chain is compared with the recorded BTC quantity). USDT transfers carry no rate.
ALTER TABLE "payout_provider_transfers" ADD CONSTRAINT "payout_provider_transfers_btc_usd_rate_check"
	CHECK ("btc_usd_rate" IS NULL OR ("btc_usd_rate" > 0 AND "asset" = 'BTC'));
--> statement-breakpoint
ALTER TABLE "payout_provider_transfers" ADD CONSTRAINT "payout_provider_transfers_reconciliation_status_check"
	CHECK ("reconciliation_status" IN ('PENDING', 'MATCHED', 'RECONCILIATION_MISMATCH', 'SOURCE_UNAVAILABLE'));
--> statement-breakpoint
ALTER TABLE "payout_provider_transfers" ADD CONSTRAINT "payout_provider_transfers_reconciliation_evidence_check"
	CHECK (jsonb_typeof("reconciliation_evidence") = 'object');
--> statement-breakpoint
ALTER TABLE "payout_provider_transfers" ADD CONSTRAINT "payout_provider_transfers_reconciliation_attempts_check"
	CHECK ("reconciliation_attempts" >= 0);
--> statement-breakpoint
-- A final result is stamped and never rescheduled; a non-final one is never stamped.
ALTER TABLE "payout_provider_transfers" ADD CONSTRAINT "payout_provider_transfers_reconciliation_final_check"
	CHECK (("reconciliation_status" IN ('MATCHED', 'RECONCILIATION_MISMATCH'))
		= ("reconciled_at" IS NOT NULL)
		AND ("reconciliation_status" NOT IN ('MATCHED', 'RECONCILIATION_MISMATCH')
			OR "reconciliation_next_attempt_at" IS NULL));
--> statement-breakpoint
-- One on-chain transaction settles at most one payout (review M-2). The key is the network (the
-- canonical rail: BITCOIN_MAINNET, TRON_TRC20, ETHEREUM_ERC20, BSC_BEP20, so effectively the
-- chain) plus the lower-cased reference: transaction hashes are unique per chain, not across
-- chains, and EVM hashes are case-insensitive. Narrower keys (per payout, per asset) would let a
-- pasted hash satisfy another payout; a wider one (reference alone) could collide across chains.
-- Partial because legacy rows may carry no reference. The cost: a batched transaction that pays
-- several payouts cannot be recorded against more than one of them. Payouts are one transfer each
-- (D-05), and a refusal is the safe failure compared with a silent second MATCHED.
CREATE UNIQUE INDEX "payout_provider_transfers_network_reference_unique" ON "payout_provider_transfers" USING btree ("network", lower("provider_reference")) WHERE "provider_reference" IS NOT NULL;
--> statement-breakpoint
-- Audited admin resolutions. Append-only (guard_append_only_audit from 0051; TRUNCATE is revoked
-- below rather than trigger-guarded because the table references the transfers, so a cascaded
-- test reset must be able to clear it, as for risk_flags in 0052). The previous status, evidence
-- and reference are kept here because the transfer row is rewritten.
CREATE TABLE "payout_reconciliation_resolutions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"transfer_id" uuid NOT NULL,
	"payout_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"action" text NOT NULL,
	"previous_status" text NOT NULL,
	"previous_evidence" jsonb NOT NULL,
	"previous_provider_reference" text,
	"new_provider_reference" text,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "payout_reconciliation_resolutions_action_check" CHECK ("action" IN ('REQUEUE', 'CORRECT_REFERENCE')),
	CONSTRAINT "payout_reconciliation_resolutions_status_check" CHECK ("previous_status" IN ('MATCHED', 'RECONCILIATION_MISMATCH', 'SOURCE_UNAVAILABLE', 'PENDING')),
	CONSTRAINT "payout_reconciliation_resolutions_reason_check" CHECK (length("reason") BETWEEN 20 AND 4000),
	CONSTRAINT "payout_reconciliation_resolutions_reference_check" CHECK (("action" = 'CORRECT_REFERENCE') = ("new_provider_reference" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "payout_reconciliation_resolutions" ADD CONSTRAINT "payout_reconciliation_resolutions_transfer_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."payout_provider_transfers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_reconciliation_resolutions" ADD CONSTRAINT "payout_reconciliation_resolutions_payout_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payout_requests"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_reconciliation_resolutions" ADD CONSTRAINT "payout_reconciliation_resolutions_admin_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "payout_reconciliation_resolutions_transfer_idx" ON "payout_reconciliation_resolutions" USING btree ("transfer_id", "created_at" DESC);
--> statement-breakpoint
CREATE TRIGGER payout_reconciliation_resolutions_immutable BEFORE UPDATE OR DELETE ON public.payout_reconciliation_resolutions
	FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON public.payout_reconciliation_resolutions FROM PUBLIC;
--> statement-breakpoint
-- Guard on the transfer row. Transfer facts (who, what, how much, which reference) never change,
-- and a final reconciliation result changes only inside an audited resolution: the resolution
-- row is inserted first and its id is set as the transaction-local setting
-- pipzora.payout_reconciliation_resolution_id, which must name a resolution of THIS transfer.
CREATE FUNCTION public.guard_payout_provider_transfer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  resolution_text text := NULLIF(current_setting('pipzora.payout_reconciliation_resolution_id', true), '');
  resolved boolean := false;
BEGIN
  IF resolution_text IS NOT NULL THEN
    resolved := EXISTS (
      SELECT 1 FROM public.payout_reconciliation_resolutions
       WHERE id::text = resolution_text AND transfer_id = OLD.id);
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.payout_id IS DISTINCT FROM OLD.payout_id
     OR NEW.provider IS DISTINCT FROM OLD.provider
     OR NEW.provider_idempotency_key IS DISTINCT FROM OLD.provider_idempotency_key
     OR NEW.asset_quantity IS DISTINCT FROM OLD.asset_quantity
     OR NEW.btc_usd_rate IS DISTINCT FROM OLD.btc_usd_rate
     OR NEW.asset IS DISTINCT FROM OLD.asset OR NEW.network IS DISTINCT FROM OLD.network
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'PAYOUT_TRANSFER_IMMUTABLE: recorded transfer facts never change' USING ERRCODE = '23514';
  END IF;
  IF OLD.marked_paid_by_admin_id IS NOT NULL
     AND NEW.marked_paid_by_admin_id IS DISTINCT FROM OLD.marked_paid_by_admin_id THEN
    RAISE EXCEPTION 'PAYOUT_TRANSFER_IMMUTABLE: who marked the payout paid never changes' USING ERRCODE = '23514';
  END IF;
  IF (NEW.provider_reference IS DISTINCT FROM OLD.provider_reference
      OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint)
     AND NOT resolved THEN
    RAISE EXCEPTION 'PAYOUT_TRANSFER_IMMUTABLE: the transaction reference changes only through an audited resolution' USING ERRCODE = '23514';
  END IF;
  IF OLD.reconciliation_status IN ('MATCHED', 'RECONCILIATION_MISMATCH')
     AND (NEW.reconciliation_status IS DISTINCT FROM OLD.reconciliation_status
          OR NEW.reconciliation_evidence IS DISTINCT FROM OLD.reconciliation_evidence
          OR NEW.reconciliation_attempts IS DISTINCT FROM OLD.reconciliation_attempts
          OR NEW.reconciliation_next_attempt_at IS DISTINCT FROM OLD.reconciliation_next_attempt_at
          OR NEW.reconciled_at IS DISTINCT FROM OLD.reconciled_at)
     AND NOT resolved THEN
    RAISE EXCEPTION 'PAYOUT_RECONCILIATION_FINAL: a final reconciliation result changes only through an audited resolution' USING ERRCODE = '23514';
  END IF;
  -- A resolution reopens a transfer; it never records an outcome.
  IF resolved AND NEW.reconciliation_status NOT IN ('PENDING') THEN
    RAISE EXCEPTION 'PAYOUT_RECONCILIATION_FINAL: a resolution sends the transfer back to PENDING' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payout_provider_transfers_guard BEFORE UPDATE ON public.payout_provider_transfers
	FOR EACH ROW EXECUTE FUNCTION public.guard_payout_provider_transfer();
