-- P-10 (D-44): an audited reconciliation resolution can be used once, and only in the transaction
-- that inserted it. Until now the transfer guard (0055, recreated by 0057 with the prop_venturas.
-- setting prefix) accepted any earlier resolution id of the transfer, so a replayed id could reopen
-- a final MATCHED or RECONCILIATION_MISMATCH result, or swap the transaction reference, with no new
-- resolution row and no admin audit event.
-- Forward-only and additive: one nullable column, one BEFORE INSERT trigger and its function, and a
-- CREATE OR REPLACE of guard_payout_provider_transfer() whose body is the installed one with only
-- the resolution check changed. No DML, no DROP, no edit of an applied migration. Payout statuses,
-- amounts, the ledger and the reconciliation statuses are unchanged.
-- inserted_xact_id is pg_current_xact_id() of the inserting transaction: 64-bit, never reused, and
-- the same inside a savepoint. The trigger always overwrites it, whatever the caller supplies.
-- Rows inserted before this migration keep NULL and can never be replayed.
-- Rule for every resolution path from now on: insert the resolution row and update the transfer in
-- the same transaction, with the resolution's previous status and previous reference equal to the
-- transfer row being updated, and the new reference equal to new_provider_reference (or to the
-- previous reference for a REQUEUE).
-- Apply on a populated database with a session lock_timeout (for example 5s) and retry: ALTER TABLE
-- and CREATE TRIGGER take a short lock on payout_reconciliation_resolutions (no table rewrite).
ALTER TABLE "payout_reconciliation_resolutions" ADD COLUMN "inserted_xact_id" xid8;
--> statement-breakpoint
CREATE FUNCTION public.stamp_payout_reconciliation_resolution_xact() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  NEW.inserted_xact_id := pg_current_xact_id();
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payout_reconciliation_resolutions_stamp_xact BEFORE INSERT ON public.payout_reconciliation_resolutions
	FOR EACH ROW EXECUTE FUNCTION public.stamp_payout_reconciliation_resolution_xact();
--> statement-breakpoint
-- The installed body, unchanged except for the resolution check: the named resolution must belong
-- to this transfer, be inserted in the current transaction, and describe the state being changed
-- (previous status and reference equal to OLD, new reference equal to what it records). After the
-- reopen OLD is PENDING, which no resolution records as its previous status, so the id is spent.
CREATE OR REPLACE FUNCTION public.guard_payout_provider_transfer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  resolution_text text := NULLIF(current_setting('prop_venturas.payout_reconciliation_resolution_id', true), '');
  resolved boolean := false;
BEGIN
  IF resolution_text IS NOT NULL THEN
    resolved := EXISTS (
      SELECT 1 FROM public.payout_reconciliation_resolutions r
       WHERE r.id::text = resolution_text AND r.transfer_id = OLD.id
         AND r.inserted_xact_id = pg_current_xact_id()
         AND r.previous_status = OLD.reconciliation_status
         AND r.previous_provider_reference IS NOT DISTINCT FROM OLD.provider_reference
         AND NEW.provider_reference IS NOT DISTINCT FROM
             COALESCE(r.new_provider_reference, r.previous_provider_reference));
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
