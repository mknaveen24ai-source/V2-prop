/**
 * PV-ROLLING-MODEL-002 Phase 9 (design R8, R13): the legacy calendar billing port after the cutover.
 *
 * `BillingRouter(LegacyBillingRetirement, RollingBillingService)` replaced the pre-cutover
 * legacy-only wiring (the legacy weekly service is deleted in Phase 10). A legacy obligation (`purchased_weeks IS NULL`) can no
 * longer be issued, reserved, invoiced or paid into an entitlement:
 *
 * - NEW issuance (`reservePayment`, `assertInvoiceCreatable`, a new `bindInvoice`) is refused with
 *   `LEGACY_BILLING_RETIRED` before any write, so the caller's transaction contains nothing.
 * - A CALLBACK for a legacy invoice that was already issued (`fulfillInTransaction`,
 *   `observeCorrection`) is never silently dropped and never granted. Under the payment authority
 *   lock the verified money binds to the immutable quoted amount of the obligation and is posted
 *   ONCE to the unallocated liability (the same journal the rolling held-receipt path uses), the
 *   obligation goes to `REVIEW`, the payment to `MANUAL_REVIEW` with
 *   `LEGACY_INVOICE_PAID_AFTER_CUTOVER`, and a `LegacyBillingReviewRequired` outbox event is raised.
 *   No `billing_periods`, `paid_through`, commission or entitlement is created; a replay finds the
 *   obligation already in `REVIEW` and returns without a write. No refund, credit or relabel is
 *   invented: Finance resolves the held receipt.
 *
 * This file imports nothing of the retired legacy writer. It
 * also holds the S7-R1 late-confirmation gate for standalone `CHALLENGE_PURCHASE` payments.
 */
import { randomUUID } from "node:crypto";
import {
  lockBillingSubscription,
  readAuthorityState,
  readDatabaseRiskNow,
  ROLLING_AUTHORITY_GENERATION,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type { PaymentInvoice } from "@propfirm/providers";
import { decimalFromString } from "@propfirm/shared/decimal";
import type { Clock } from "@propfirm/shared/time";
import type { PaymentSettlementTransaction } from "../commerce/application/payment-settlement-transaction.js";
import type { StandalonePurchaseRetirementPort } from "../commerce/application/standalone-purchase-retirement.js";
import { databaseTransactionForPaymentSettlement } from "../commerce/infrastructure/payment-settlement-transaction.js";
import type { BillingPort, ReservedBillingPayment } from "./billing-port.js";
import { insertJournal } from "./rolling-fulfillment.js";

export const LEGACY_BILLING_RETIRED = "LEGACY_BILLING_RETIRED" as const;
export const LEGACY_INVOICE_PAID_AFTER_CUTOVER = "LEGACY_INVOICE_PAID_AFTER_CUTOVER" as const;
export const STANDALONE_PURCHASE_PAID_AFTER_CUTOVER =
  "STANDALONE_PURCHASE_PAID_AFTER_CUTOVER" as const;

/** Stable public code; the message is the code so message-based HTTP mappers keep working. */
export class LegacyBillingRetiredError extends Error {
  readonly code = LEGACY_BILLING_RETIRED;
  constructor() {
    super(LEGACY_BILLING_RETIRED);
    this.name = "LegacyBillingRetiredError";
  }
}

/** The billing port the router needs from its legacy side. */
export interface LegacyBillingPort extends BillingPort {
  isRollingObligation(obligationId: string): Promise<boolean>;
}

interface LegacyObligationRow extends QueryResultRow {
  id: string;
  subscription_id: string;
  user_id: string;
  state: string;
  amount: string;
  invoice_issued_at: Date | null;
}

const CORRECTION_STATUSES: ReadonlySet<string> = new Set(["refunded", "reversed", "chargeback"]);

export class LegacyBillingRetirement
  implements LegacyBillingPort, StandalonePurchaseRetirementPort
{
  constructor(
    private readonly database: DatabaseClient,
    private readonly clock: Clock,
  ) {}

  now(): Date {
    return this.clock.now();
  }

  /** The legacy Monday payment window no longer exists: nothing legacy can create an invoice. */
  assertInvoiceCreatable(): void {
    throw new LegacyBillingRetiredError();
  }

  async isRollingObligation(obligationId: string): Promise<boolean> {
    const row = (
      await this.database.query<{ rolling: boolean } & QueryResultRow>(
        "SELECT (purchased_weeks IS NOT NULL) AS rolling FROM billing_obligations WHERE id=$1",
        [obligationId],
      )
    ).rows[0];
    return row?.rolling === true;
  }

  /** A legacy obligation is never reserved again, whether or not a payment row already exists. */
  reservePayment(): Promise<ReservedBillingPayment> {
    return Promise.reject(new LegacyBillingRetiredError());
  }

  /** The legacy lock chain (parents, lifecycle, subscription, then the obligation). */
  async lockPaymentAuthority(tx: DatabaseTransaction, paymentId: string): Promise<void> {
    const row = (
      await tx.query<{ subscription_id: string } & QueryResultRow>(
        "SELECT o.subscription_id FROM payments p JOIN billing_obligations o ON o.id=p.billing_obligation_id WHERE p.id=$1",
        [paymentId],
      )
    ).rows[0];
    if (row === undefined) return;
    await lockBillingSubscription(tx, row.subscription_id);
    await tx.query(
      "SELECT o.id FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1 FOR UPDATE OF o",
      [paymentId],
    );
  }

  /**
   * A new binding is refused with zero writes. Two reads are tolerated without a write so a callback
   * is never stranded: an obligation whose invoice is already bound, and an invoice the provider
   * reports as completed (the money is verified; settlement holds it, it does not need the binding).
   */
  async bindInvoice(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
  ): Promise<void> {
    const row = (
      await tx.query<{ invoice_valid_until: Date | null } & QueryResultRow>(
        `SELECT o.invoice_valid_until FROM billing_obligations o
           JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1`,
        [paymentId],
      )
    ).rows[0];
    if (row === undefined) return;
    if (row.invoice_valid_until !== null) return;
    if (invoice.status.trim().toLowerCase() === "completed") return;
    throw new LegacyBillingRetiredError();
  }

  async fulfillInTransaction(
    capability: PaymentSettlementTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
  ): Promise<boolean> {
    const tx = databaseTransactionForPaymentSettlement(capability);
    const o = await this.obligationOf(tx, paymentId);
    if (o === undefined) return false;
    // Already settled before the cutover, or already held by an earlier callback: replay, no write.
    if (o.state === "SETTLED" || o.state === "REVIEW") return true;
    // Bind to the immutable quote: a provider amount that differs is never accepted as settlement.
    if (
      invoice.amount !== null &&
      !decimalFromString(invoice.amount).equals(decimalFromString(o.amount))
    )
      throw new Error("BILLING_OBLIGATION_SETTLEMENT_INVALID");
    const now = await readDatabaseRiskNow(tx);
    const journal = await insertJournal(tx, {
      transactionType: "WEEKLY_BILLING_RECEIPT_HELD",
      entryType: "WEEKLY_BILLING_RECEIPT_HELD",
      paymentId,
      key: `weekly-receipt-held:${paymentId}`,
      userId: o.user_id,
      amount: o.amount,
      debit: "PROVIDER_CLEARING",
      credit: "SUBSCRIPTION_RECEIVED_UNALLOCATED",
      nowText: now.text,
      metadata: { obligationId: o.id, reason: LEGACY_INVOICE_PAID_AFTER_CUTOVER, legacy: true },
    });
    // A legacy row cannot carry `review_reason` (migration 0063 `billing_obligations_legacy_columns_check`):
    // the reason lives on the payment (`manual_review_reason`) and in the disposition evidence below.
    if (o.state === "DUE")
      await tx.query(
        `UPDATE billing_obligations
            SET state='REVIEW', updated_at=$2::timestamptz, version=version+1
          WHERE id=$1 AND state='DUE'`,
        [o.id, now.text],
      );
    await tx.query(
      "UPDATE payments SET status='MANUAL_REVIEW', manual_review_reason=$2 WHERE id=$1",
      [paymentId, LEGACY_INVOICE_PAID_AFTER_CUTOVER],
    );
    await this.recordDisposition(tx, o, paymentId, invoice);
    if (journal.created)
      await tx.query(
        `INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at)
         VALUES ($1, 'LegacyBillingReviewRequired', 'Subscription', $2, $3::jsonb, $4::timestamptz, $4::timestamptz)`,
        [
          randomUUID(),
          o.subscription_id,
          JSON.stringify({
            paymentId,
            obligationId: o.id,
            reason: LEGACY_INVOICE_PAID_AFTER_CUTOVER,
            amount: o.amount,
          }),
          now.text,
        ],
      );
    return true;
  }

  /**
   * A provider refund, reversal or chargeback of a legacy invoice: settled revenue gets its
   * correction journal once and Finance gets a review event; nothing changes entitlement.
   */
  async observeCorrection(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<boolean> {
    if (!CORRECTION_STATUSES.has(invoice.status.trim().toLowerCase())) return false;
    const o = await this.obligationOf(tx, paymentId);
    if (o === undefined) return false;
    const settlement = (
      await tx.query<{ settlement_identifier: string | null } & QueryResultRow>(
        "SELECT settlement_identifier FROM billing_obligations WHERE id=$1",
        [o.id],
      )
    ).rows[0];
    let raise = o.state === "REVIEW";
    if (o.state === "SETTLED") {
      const ledger = randomUUID();
      const inserted = await tx.query(
        `INSERT INTO ledger_transactions
           (id, transaction_type, source_type, source_id, idempotency_key, status, occurred_at, posted_at, metadata, created_at)
         VALUES ($1, 'WEEKLY_BILLING_CORRECTION', 'Payment', $2, $3, 'POSTED', $4, $4, $5::jsonb, $4)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          ledger,
          paymentId,
          `weekly-correction:${paymentId}`,
          at,
          JSON.stringify({
            providerStatus: invoice.status,
            originalSettlement: settlement?.settlement_identifier ?? null,
            requiresReview: true,
          }),
        ],
      );
      if (inserted.rowCount) {
        for (const [scope, direction] of [
          ["PROVIDER_CLEARING", "CREDIT"],
          ["SUBSCRIPTION_REVENUE", "DEBIT"],
        ] as const)
          await tx.query(
            `INSERT INTO ledger_entries
               (id, ledger_transaction_id, ledger_scope, user_id, entry_type, direction, amount, currency, created_at)
             VALUES ($1, $2, $3, $4, 'WEEKLY_BILLING_CORRECTION', $5, $6::numeric, 'USD', $7)`,
            [randomUUID(), ledger, scope, o.user_id, direction, o.amount, at],
          );
        raise = true;
      }
    }
    if (raise)
      await tx.query(
        `INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at)
         VALUES ($1, 'WeeklyBillingCorrectionReviewRequired', 'Subscription', $2, $3::jsonb, $4, $4)`,
        [
          randomUUID(),
          o.subscription_id,
          JSON.stringify({
            paymentId,
            providerStatus: invoice.status,
            affiliateCommissionReviewRequired: true,
          }),
          at,
        ],
      );
    return true;
  }

  /**
   * S7-R1: at the rolling cutover a confirmed standalone `CHALLENGE_PURCHASE` payment is held, not
   * fulfilled (no challenge, no entitlement, no commission). Before `LIVE` this answers false.
   */
  async holdLateStandalone(
    capability: PaymentSettlementTransaction,
    paymentId: string,
  ): Promise<boolean> {
    const tx = databaseTransactionForPaymentSettlement(capability);
    const state = await readAuthorityState(tx);
    if (state.phase !== "LIVE" || state.generation !== ROLLING_AUTHORITY_GENERATION) return false;
    const row = (
      await tx.query<
        {
          user_id: string;
          purpose: string;
          billing_obligation_id: string | null;
          total: string | null;
        } & QueryResultRow
      >(
        `SELECT p.user_id, p.purpose, p.billing_obligation_id, c.total_final_amount::text AS total
           FROM payments p LEFT JOIN challenge_checkouts c ON c.id = p.challenge_checkout_id
          WHERE p.id = $1 FOR UPDATE OF p`,
        [paymentId],
      )
    ).rows[0];
    if (
      row === undefined ||
      row.purpose !== "CHALLENGE_PURCHASE" ||
      row.billing_obligation_id !== null
    )
      return false;
    if (row.total === null) throw new Error("BILLING_OBLIGATION_SETTLEMENT_INVALID");
    const now = await readDatabaseRiskNow(tx);
    const journal = await insertJournal(tx, {
      transactionType: "WEEKLY_BILLING_RECEIPT_HELD",
      entryType: "WEEKLY_BILLING_RECEIPT_HELD",
      paymentId,
      key: `standalone-receipt-held:${paymentId}`,
      userId: row.user_id,
      amount: row.total,
      debit: "PROVIDER_CLEARING",
      credit: "SUBSCRIPTION_RECEIVED_UNALLOCATED",
      nowText: now.text,
      metadata: { reason: STANDALONE_PURCHASE_PAID_AFTER_CUTOVER, standalone: true },
    });
    await tx.query(
      "UPDATE payments SET status='MANUAL_REVIEW', manual_review_reason=$2 WHERE id=$1",
      [paymentId, STANDALONE_PURCHASE_PAID_AFTER_CUTOVER],
    );
    if (journal.created)
      await tx.query(
        `INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at)
         VALUES ($1, 'LegacyPurchaseReviewRequired', 'Payment', $2, $3::jsonb, $4::timestamptz, $4::timestamptz)`,
        [
          randomUUID(),
          paymentId,
          JSON.stringify({
            paymentId,
            reason: STANDALONE_PURCHASE_PAID_AFTER_CUTOVER,
            amount: row.total,
          }),
          now.text,
        ],
      );
    return true;
  }

  private async obligationOf(
    tx: DatabaseTransaction,
    paymentId: string,
  ): Promise<LegacyObligationRow | undefined> {
    return (
      await tx.query<LegacyObligationRow>(
        `SELECT o.id, o.subscription_id, s.user_id, o.state, o.amount::text AS amount, o.invoice_issued_at
           FROM billing_obligations o
           JOIN payments p ON p.billing_obligation_id = o.id
           JOIN weekly_subscriptions s ON s.id = o.subscription_id
          WHERE p.id = $1 AND o.purchased_weeks IS NULL`,
        [paymentId],
      )
    ).rows[0];
  }

  /** Links the immutable binding row (R8); an earlier cutover disposition of the obligation is kept. */
  private async recordDisposition(
    tx: DatabaseTransaction,
    o: LegacyObligationRow,
    paymentId: string,
    invoice: PaymentInvoice,
  ): Promise<void> {
    const evidence = JSON.stringify({
      paymentId,
      reason: LEGACY_INVOICE_PAID_AFTER_CUTOVER,
      providerInvoiceId: invoice.id,
      providerStatus: invoice.status,
      quotedAmount: o.amount,
    });
    await tx.query(
      `INSERT INTO legacy_billing_dispositions
         (obligation_id, subscription_id, disposition, bound_amount, invoice_id, evidence, evidence_sha256)
       VALUES ($1, $2, 'REVIEW_RETAINED', $3::numeric, $4, $5::jsonb,
               encode(sha256(convert_to($5::jsonb::text, 'UTF8')), 'hex'))
       ON CONFLICT (obligation_id) DO NOTHING`,
      [o.id, o.subscription_id, o.amount, invoice.id.slice(0, 200), evidence],
    );
  }
}
