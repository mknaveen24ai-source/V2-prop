import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import type { BillingPort } from "../../billing/billing-port.js";
import { randomUUID } from "node:crypto";
import type { JsonObject } from "@propfirm/contracts/api";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import type {
  AdminPaymentFilters,
  AppliedPaymentEvent,
  ApplyProviderObservationInput,
  BindPaymentInvoiceInput,
  PaymentCallbackInput,
  PaymentDeliveryRecord,
  PaymentIntentRecord,
  PaymentPersistencePort,
  ReconciliationClaimInput,
  ReconciliationFailureInput,
  ReservePaymentIntentInput,
  ReservedPaymentIntent,
} from "../application/payment-ports.js";
import {
  commerceError,
  invoiceBindingMismatch,
  nextPaymentStatus,
  normalizePlisioStatus,
  plisioSettlementDecision,
} from "../domain/index.js";
import { paymentSettlementTransactionForDatabaseTransaction } from "./payment-settlement-transaction.js";
import { assertStandalonePurchaseAllowed } from "./standalone-sale-gate.js";

interface CheckoutRow extends Record<string, unknown> {
  readonly id: string;
  readonly public_checkout_id: string;
  readonly user_id: string;
  readonly total_final_amount: string;
  readonly currency: string;
  readonly status: string;
}

interface PaymentRow extends Record<string, unknown> {
  readonly purpose: string;
  readonly billing_obligation_id: string | null;
  readonly id: string;
  readonly public_payment_id: string;
  readonly public_checkout_id: string;
  readonly challenge_checkout_id: string;
  readonly user_id: string;
  readonly total_final_amount: string;
  readonly currency: string;
  readonly asset: string;
  readonly network: string | null;
  readonly status: string;
  readonly provider: string;
  readonly provider_reference: string | null;
  readonly provider_status: string | null;
  readonly provider_metadata: JsonObject;
  readonly expires_at: Date | null;
  readonly reconciliation_attempt_count: string | number;
}

interface EventRow extends Record<string, unknown> {
  readonly id: string;
  readonly payment_id: string | null;
  readonly provider_event_id: string;
  readonly payload_hash: string;
  readonly safe_metadata: JsonObject;
  readonly processed_at: Date | null;
  readonly received_at: Date;
}

const PAYMENT_SELECT = `
SELECT p.id,p.public_payment_id,p.purpose,p.billing_obligation_id,
       COALESCE(p.challenge_checkout_id,o.id) AS challenge_checkout_id,p.user_id,p.asset,p.network,p.status,
       p.provider,p.provider_reference,p.provider_status,p.provider_metadata,p.expires_at,
       p.reconciliation_attempt_count,
       COALESCE(c.public_checkout_id,o.id::text) AS public_checkout_id,
       COALESCE(o.amount,c.total_final_amount) AS total_final_amount, COALESCE(c.currency,'USD') AS currency
  FROM payments p
  LEFT JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id
  LEFT JOIN billing_obligations o ON o.id=p.billing_obligation_id`;

function stringMetadata(metadata: JsonObject, field: string): string | null {
  const value = metadata[field];
  return typeof value === "string" ? value : null;
}

function paymentRecord(row: PaymentRow): PaymentIntentRecord {
  if (row.provider !== "PLISIO" && row.provider !== "BTCPAY_SERVER") {
    throw commerceError("PAYMENT_PROVIDER_INVALID", "Payment provider is invalid");
  }
  if (row.asset !== "CRYPTO" && row.asset !== "BTC" && row.asset !== "USDT") {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment asset is invalid");
  }
  if (
    row.network !== null &&
    row.network !== "PLISIO_HOSTED" &&
    row.network !== "BITCOIN_MAINNET" &&
    row.network !== "TRON_TRC20" &&
    row.network !== "POLYGON_POS" &&
    row.network !== "BSC_BEP20"
  ) {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment network is invalid");
  }
  return Object.freeze({
    purpose: row.purpose,
    billingObligationId: row.billing_obligation_id,
    id: row.id,
    publicPaymentId: row.public_payment_id,
    publicCheckoutId: row.public_checkout_id,
    checkoutId: row.challenge_checkout_id,
    userId: row.user_id,
    expectedUsdAmount: row.total_final_amount,
    currency: row.currency,
    asset: row.asset,
    network: row.network,
    provider: row.provider,
    status: row.status,
    providerReference: row.provider_reference,
    providerStatus: row.provider_status,
    checkoutLink: stringMetadata(row.provider_metadata, "checkoutLink"),
    expiresAt: row.expires_at,
    reconciliationAttemptCount: Number(row.reconciliation_attempt_count),
  });
}

async function loadPayment(
  transaction: DatabaseTransaction,
  paymentId: string,
  lock: boolean,
): Promise<PaymentRow> {
  const result = await transaction.query<PaymentRow>(
    `${PAYMENT_SELECT} WHERE p.id=$1${lock ? " FOR UPDATE OF p" : ""}`,
    [paymentId],
  );
  const row = result.rows[0];
  if (row === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
  return row;
}

function numericOrNull(value: string | null, scale: number): string | null {
  if (value === null) return null;
  const match = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  return match !== null && (match[1]?.length ?? 0) <= scale ? value : null;
}

const STICKY_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  "MANUAL_REVIEW",
  "MISMATCH_REVIEW",
  "REFUNDED",
]);

/**
 * Rolling billing: the settlement decision from the locked payment row (design 4.5). A binding
 * mismatch against the locked record wins; a payment already in a review state stays there (the
 * status itself is kept by `nextPaymentStatus`; the target only has to be a non-confirming
 * placeholder); a completed invoice of a billing payment is authoritative money (the independent
 * invoice-validity decision is made by the settlement core); anything else is the provider status.
 */
function lockedRollingDecision(
  row: PaymentRow,
  input: ApplyProviderObservationInput,
): {
  readonly targetStatus: ApplyProviderObservationInput["targetStatus"];
  readonly mismatchReason: string | null;
  readonly authoritativeLateSettlement: boolean;
} {
  const mismatch = invoiceBindingMismatch(
    {
      publicPaymentId: row.public_payment_id,
      expectedUsdAmount: row.total_final_amount,
      currency: row.currency,
    },
    input.invoice,
  );
  if (mismatch !== null)
    return {
      targetStatus: "MISMATCH_REVIEW",
      mismatchReason: mismatch,
      authoritativeLateSettlement: false,
    };
  if (STICKY_PAYMENT_STATUSES.has(row.status))
    return {
      targetStatus: "MISMATCH_REVIEW",
      mismatchReason: null,
      authoritativeLateSettlement: false,
    };
  if (normalizePlisioStatus(input.invoice.status) === "completed")
    return { targetStatus: "CONFIRMED", mismatchReason: null, authoritativeLateSettlement: true };
  return plisioSettlementDecision(input.invoice, row.status);
}

export class DrizzlePaymentPersistence implements PaymentPersistencePort {
  constructor(
    private readonly database: DatabaseClient,
    private readonly billing?: BillingPort,
  ) {}

  reservePaymentIntent(input: ReservePaymentIntentInput): Promise<ReservedPaymentIntent> {
    return withTransaction(this.database.pool, async (transaction) => {
      const checkoutResult = await transaction.query<CheckoutRow>(
        `SELECT c.id,c.public_checkout_id,c.user_id,c.total_final_amount,c.currency,c.status
           FROM challenge_checkouts c
          WHERE c.public_checkout_id=$1 AND c.user_id=$2
          FOR UPDATE`,
        [input.publicCheckoutId, input.userId],
      );
      const checkout = checkoutResult.rows[0];
      if (checkout === undefined) {
        throw commerceError("CHALLENGE_CHECKOUT_NOT_FOUND", "Challenge checkout was not found");
      }
      const weekly = await transaction.query(
        "SELECT s.id FROM weekly_subscriptions s WHERE s.initial_checkout_id=$1 UNION ALL SELECT p.id FROM challenge_products p JOIN challenge_checkouts c ON c.challenge_product_id=p.id WHERE c.id=$1 AND p.billing_kind='WEEKLY'",
        [checkout.id],
      );
      if (weekly.rowCount) throw new Error("BILLING_PAYMENT_PURPOSE_REQUIRED");
      const prior = await transaction.query<PaymentRow>(
        `${PAYMENT_SELECT} WHERE p.challenge_checkout_id=$1 AND p.purpose='CHALLENGE_PURCHASE' FOR UPDATE OF p`,
        [checkout.id],
      );
      const existing = prior.rows[0];
      if (existing !== undefined)
        return Object.freeze({ created: false, payment: paymentRecord(existing) });
      // S7-R1: no new standalone invoice once rolling billing owns the system (zero writes yet).
      await assertStandalonePurchaseAllowed(transaction);
      if (decimalFromString(checkout.total_final_amount).equals(0)) {
        throw commerceError(
          "CHALLENGE_CHECKOUT_NOT_PAYABLE",
          "Zero-dollar checkout is not payable",
        );
      }
      if (checkout.status !== "AWAITING_PAYMENT" || checkout.currency !== "USD") {
        throw commerceError(
          "CHALLENGE_CHECKOUT_STATE_INVALID",
          "Challenge checkout is not awaiting payment",
        );
      }
      const inserted = await transaction.query(
        `INSERT INTO payments
           (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,
            network,status,provider,provider_metadata,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'CRYPTO','PLISIO_HOSTED','CREATED','PLISIO','{}'::jsonb,$6,$6,0)
         ON CONFLICT DO NOTHING`,
        [
          input.id,
          input.publicPaymentId,
          input.idempotencyKey,
          input.userId,
          checkout.id,
          input.createdAt,
        ],
      );
      const loaded = await transaction.query<PaymentRow>(
        `${PAYMENT_SELECT} WHERE p.challenge_checkout_id=$1 AND p.purpose='CHALLENGE_PURCHASE' FOR UPDATE OF p`,
        [checkout.id],
      );
      const row = loaded.rows[0];
      if (row === undefined) {
        throw commerceError("IDEMPOTENCY_CONFLICT", "Payment idempotency key is already in use");
      }
      return Object.freeze({ created: inserted.rowCount === 1, payment: paymentRecord(row) });
    });
  }

  bindPaymentInvoice(input: BindPaymentInvoiceInput): Promise<PaymentIntentRecord> {
    return withTransaction(
      this.database.pool,
      async (transaction) => {
        await this.billing?.lockPaymentAuthority(transaction, input.paymentId);
        const row = await loadPayment(transaction, input.paymentId, true);
        if (row.billing_obligation_id && !this.billing)
          throw new Error("BILLING_FULFILLMENT_REQUIRED");
        if (
          input.claimId !== undefined &&
          (
            await transaction.query(
              "SELECT id FROM payments WHERE id=$1 AND reconciliation_claim_id=$2",
              [row.id, input.claimId],
            )
          ).rowCount !== 1
        )
          throw new Error("PAYMENT_RECONCILIATION_CLAIM_LOST");
        if (row.provider !== "PLISIO") {
          throw commerceError(
            "PAYMENT_PROVIDER_INVALID",
            "Only Plisio payments can bind new invoices",
          );
        }
        if (row.provider_reference !== null && row.provider_reference !== input.invoice.id) {
          throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "Payment invoice differs");
        }
        if (
          row.public_payment_id !== input.invoice.orderId ||
          input.invoice.amount === null ||
          input.invoice.currency !== row.currency ||
          !decimalFromString(row.total_final_amount).equals(decimalFromString(input.invoice.amount))
        ) {
          throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "Payment invoice differs");
        }
        await this.billing?.bindInvoice(transaction, row.id, input.invoice, input.boundAt);
        await this.upsertInvoice(transaction, row.id, input.invoice, input.boundAt);
        const status = nextPaymentStatus(row.status, "AWAITING_PAYMENT");
        await transaction.query(
          `UPDATE payments
            SET provider_reference=$2,provider_status=$3,status=$4,expires_at=$5,
                expected_asset_quantity=COALESCE($6,expected_asset_quantity),
                provider_metadata=provider_metadata || $7::jsonb,last_provider_contact_at=$8,
                next_reconciliation_at=$9,reconciliation_claim_id=CASE WHEN $10::uuid IS NULL THEN NULL ELSE reconciliation_claim_id END,reconciliation_claimed_at=CASE WHEN $10::uuid IS NULL THEN NULL ELSE reconciliation_claimed_at END,
                updated_at=$8,version=version+1
          WHERE id=$1`,
          [
            row.id,
            input.invoice.id,
            normalizePlisioStatus(input.invoice.status),
            status,
            input.invoice.expiresAt,
            numericOrNull(input.invoice.cryptoAmount, 18),
            JSON.stringify({
              checkoutLink: input.invoice.checkoutLink,
              invoiceOrderId: input.invoice.orderId,
              cryptoCurrency: input.invoice.cryptoCurrency,
            }),
            input.boundAt,
            input.nextReconciliationAt,
            input.claimId ?? null,
          ],
        );
        return paymentRecord(await loadPayment(transaction, row.id, false));
      },
      { maximumAttempts: 3 },
    );
  }

  async markCreateUnknown(paymentId: string, errorCode: string, at: Date): Promise<void> {
    await this.database.query(
      `UPDATE payments
          SET status='CREATE_UNKNOWN',provider_status='create_unknown',manual_review_reason=$2,
              next_reconciliation_at=$3,updated_at=$3,version=version+1
        WHERE id=$1 AND provider='PLISIO' AND status IN ('CREATED','CREATE_UNKNOWN')`,
      [paymentId, errorCode, at],
    );
  }

  async markCreateFailed(paymentId: string, errorCode: string, at: Date): Promise<void> {
    await this.database.query(
      `UPDATE payments
          SET status='FAILED',provider_status='create_failed',manual_review_reason=$2,
              next_reconciliation_at=NULL,updated_at=$3,version=version+1
        WHERE id=$1 AND provider='PLISIO' AND status='CREATED'`,
      [paymentId, errorCode, at],
    );
  }

  async getOwnPayment(userId: string, publicCheckoutId: string): Promise<PaymentIntentRecord> {
    const result = await this.database.query<PaymentRow>(
      `${PAYMENT_SELECT} WHERE c.public_checkout_id=$1 AND c.user_id=$2 AND p.user_id=$2 AND p.purpose='CHALLENGE_PURCHASE'`,
      [publicCheckoutId, userId],
    );
    const row = result.rows[0];
    if (row === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
    return paymentRecord(row);
  }

  async getPaymentByPublicId(publicPaymentId: string): Promise<PaymentIntentRecord> {
    const result = await this.database.query<PaymentRow>(
      `${PAYMENT_SELECT} WHERE p.public_payment_id=$1`,
      [publicPaymentId],
    );
    const row = result.rows[0];
    if (row === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
    return paymentRecord(row);
  }

  async findPaymentForInvoice(
    providerReference: string,
    orderId: string,
  ): Promise<PaymentIntentRecord | null> {
    const result = await this.database.query<PaymentRow>(
      `${PAYMENT_SELECT}
        WHERE p.provider='PLISIO' AND p.purpose IN ('CHALLENGE_PURCHASE','SUBSCRIPTION_PURCHASE','SUBSCRIPTION_RENEWAL','FUNDED_UNLOCK','FUNDED_ACTIVATION')
          AND (p.provider_reference=$1 OR p.public_payment_id=$2 OR EXISTS (
            SELECT 1 FROM payment_provider_invoices i
             WHERE i.payment_id=p.id AND i.provider='PLISIO' AND i.provider_transaction_id=$1
          ))`,
      [providerReference, orderId],
    );
    if (result.rows.length > 1) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "Plisio invoice correlations disagree",
      );
    }
    const row = result.rows[0];
    return row === undefined ? null : paymentRecord(row);
  }

  recordCallback(input: PaymentCallbackInput): Promise<PaymentDeliveryRecord> {
    return withTransaction(this.database.pool, async (transaction) => {
      const id = randomUUID();
      const metadata = {
        transactionId: input.transactionId,
        orderId: input.orderId,
        providerStatus: input.providerStatus,
        parentId: input.parentId,
        switchId: input.switchId,
      };
      const inserted = await transaction.query(
        `INSERT INTO payment_events
           (id,payment_id,provider,provider_event_id,normalized_status,payload_hash,safe_metadata,received_at,processed_at)
         VALUES ($1,NULL,'PLISIO',$2,$3,$2,$4::jsonb,$5,NULL)
         ON CONFLICT (provider,provider_event_id) DO NOTHING`,
        [
          id,
          input.fingerprint,
          normalizePlisioStatus(input.providerStatus),
          JSON.stringify(metadata),
          input.receivedAt,
        ],
      );
      if (inserted.rowCount === 0) {
        await transaction.query(
          `UPDATE payment_events
              SET safe_metadata=safe_metadata || jsonb_build_object(
                    'isRedelivery',true,
                    'redeliveryCount',COALESCE((safe_metadata->>'redeliveryCount')::integer,0)+1,
                    'lastReceivedAt',$2::timestamptz
                  )
            WHERE provider='PLISIO' AND provider_event_id=$1`,
          [input.fingerprint, input.receivedAt],
        );
      }
      const result = await transaction.query<EventRow>(
        `SELECT id,payment_id,provider_event_id,payload_hash,safe_metadata,processed_at,received_at
           FROM payment_events WHERE provider='PLISIO' AND provider_event_id=$1 FOR UPDATE`,
        [input.fingerprint],
      );
      const row = result.rows[0];
      if (row === undefined)
        throw commerceError("PAYMENT_EVENT_INVALID", "Payment event is missing");
      if (
        row.payload_hash !== input.fingerprint ||
        stringMetadata(row.safe_metadata, "transactionId") !== input.transactionId ||
        stringMetadata(row.safe_metadata, "orderId") !== input.orderId
      ) {
        throw commerceError("PAYMENT_EVENT_CONFLICT", "Payment callback identity conflicts");
      }
      return Object.freeze({ id: row.id, processed: row.processed_at !== null });
    });
  }

  applyProviderObservation(input: ApplyProviderObservationInput): Promise<AppliedPaymentEvent> {
    return withTransaction(
      this.database.pool,
      async (transaction) => {
        await this.billing?.lockPaymentAuthority(transaction, input.paymentId);
        let event: EventRow | null = null;
        if (input.eventId !== null) {
          const eventResult = await transaction.query<EventRow>(
            `SELECT id,payment_id,provider_event_id,payload_hash,safe_metadata,processed_at,received_at
             FROM payment_events WHERE id=$1 AND provider='PLISIO' FOR UPDATE`,
            [input.eventId],
          );
          event = eventResult.rows[0] ?? null;
          if (event === null)
            throw commerceError("PAYMENT_EVENT_INVALID", "Payment event is missing");
        }
        const row = await loadPayment(transaction, input.paymentId, true);
        if (row.billing_obligation_id && !this.billing)
          throw new Error("BILLING_FULFILLMENT_REQUIRED");
        // Rolling billing only (design 4.5, V06): the decision is recomputed from the LOCKED row, so
        // a payment moved to review or refunded after the pre-lock read can never be confirmed from
        // a stale decision. Legacy rows keep the caller's decision untouched.
        const rollingLocked =
          row.billing_obligation_id !== null &&
          this.billing?.isRollingPayment !== undefined &&
          (await this.billing.isRollingPayment(transaction, row.id));
        const observed = rollingLocked
          ? lockedRollingDecision(row, input)
          : {
              targetStatus: input.targetStatus,
              mismatchReason: input.mismatchReason,
              authoritativeLateSettlement: input.authoritativeLateSettlement,
            };
        if (row.provider !== "PLISIO") {
          throw commerceError("PAYMENT_PROVIDER_INVALID", "Historical providers are read-only");
        }
        if (
          event?.payment_id !== null &&
          event?.payment_id !== undefined &&
          event.payment_id !== row.id
        ) {
          throw commerceError("PAYMENT_EVENT_CONFLICT", "Payment event is linked elsewhere");
        }
        if (event?.processed_at !== null && event?.processed_at !== undefined) {
          return Object.freeze({
            paymentId: row.id,
            checkoutId: row.challenge_checkout_id,
            status: row.status,
            shouldFulfill: false,
            alreadyProcessed: true,
          });
        }
        const childAllowed =
          row.provider_reference === null ||
          row.provider_reference === input.invoice.id ||
          input.invoice.parentId === row.provider_reference ||
          input.invoice.switchId === row.provider_reference ||
          (
            await transaction.query(
              `SELECT 1 FROM payment_provider_invoices
            WHERE payment_id=$1 AND provider='PLISIO' AND provider_transaction_id=$2`,
              [row.id, input.invoice.id],
            )
          ).rowCount === 1;
        if (!childAllowed) {
          throw commerceError(
            "PAYMENT_PROVIDER_BINDING_MISMATCH",
            "Payment invoice family differs",
          );
        }
        if (
          row.public_payment_id !== input.invoice.orderId ||
          input.invoice.amount === null ||
          input.invoice.currency !== row.currency ||
          !decimalFromString(row.total_final_amount).equals(decimalFromString(input.invoice.amount))
        ) {
          if (observed.targetStatus === "CONFIRMED") {
            throw commerceError(
              "PAYMENT_SETTLEMENT_NOT_AUTHORITATIVE",
              "Completed Plisio payment identity is not authoritative",
            );
          }
        }
        if (
          observed.targetStatus === "CONFIRMED" &&
          normalizePlisioStatus(input.invoice.status) !== "completed"
        ) {
          throw commerceError(
            "PAYMENT_SETTLEMENT_NOT_AUTHORITATIVE",
            "Only a completed Plisio invoice can confirm payment",
          );
        }
        await this.upsertInvoice(transaction, row.id, input.invoice, input.appliedAt);
        const correction = await this.billing?.observeCorrection(
          transaction,
          row.id,
          input.invoice,
          input.appliedAt,
        );
        const status = correction
          ? "MANUAL_REVIEW"
          : row.billing_obligation_id !== null &&
              (row.status === "EXPIRED" || row.status === "FAILED") &&
              observed.targetStatus === "CONFIRMED"
            ? "CONFIRMED"
            : nextPaymentStatus(
                row.status,
                observed.targetStatus,
                observed.authoritativeLateSettlement,
              );
        const shouldFulfill =
          status === "CONFIRMED" && (row.status !== "CONFIRMED" || input.trigger !== "CALLBACK");
        const expected = numericOrNull(input.invoice.cryptoAmount, 18);
        const received = numericOrNull(input.invoice.receivedAmount, 18);
        const providerMetadata = {
          invoiceOrderId: input.invoice.orderId,
          checkoutLink: input.invoice.checkoutLink,
          cryptoCurrency: input.invoice.cryptoCurrency,
          parentId: input.invoice.parentId,
          childIds: input.invoice.childIds,
          switchId: input.invoice.switchId,
          confirmations: input.invoice.confirmations,
          ...(observed.mismatchReason === null ? {} : { mismatchReason: observed.mismatchReason }),
        };
        await transaction.query(
          `UPDATE payments
            SET provider_reference=COALESCE(provider_reference,$2),provider_status=$3,status=$4,
                expected_asset_quantity=COALESCE($5,expected_asset_quantity),
                received_asset_quantity=COALESCE($6,received_asset_quantity),
                expires_at=CASE WHEN billing_obligation_id IS NULL THEN COALESCE($7,expires_at) ELSE COALESCE(expires_at,$7) END,
                detected_at=CASE WHEN $4 IN ('DETECTED','CONFIRMING','CONFIRMED') THEN COALESCE(detected_at,$8) ELSE detected_at END,
                confirmed_at=CASE WHEN $4='CONFIRMED' THEN COALESCE(confirmed_at,$8) ELSE confirmed_at END,
                reconciled_at=$8,last_provider_contact_at=$8,next_reconciliation_at=$9,
                reconciliation_attempt_count=reconciliation_attempt_count +
                  CASE WHEN $10='CALLBACK' OR $11::uuid IS NOT NULL THEN 0 ELSE 1 END,
                manual_review_reason=CASE WHEN ($14::boolean OR $4='MANUAL_REVIEW') AND $12::text IS NULL THEN manual_review_reason ELSE $12 END,provider_metadata=provider_metadata || $13::jsonb,
                updated_at=$8,version=version+1
          WHERE id=$1`,
          [
            row.id,
            input.invoice.parentId ?? input.invoice.id,
            normalizePlisioStatus(input.invoice.status),
            status,
            expected,
            received,
            input.invoice.expiresAt,
            input.appliedAt,
            input.nextReconciliationAt,
            input.trigger,
            input.claimId ?? null,
            correction ? "BILLING_PROVIDER_CORRECTION_REVIEW_REQUIRED" : observed.mismatchReason,
            JSON.stringify(providerMetadata),
            rollingLocked,
          ],
        );
        if (event !== null) {
          await transaction.query(
            `UPDATE payment_events
              SET payment_id=$2,normalized_status=$3,
                  processed_at=COALESCE(processed_at,$4)
            WHERE id=$1`,
            [event.id, row.id, status, input.appliedAt],
          );
        }
        await transaction.query(
          `INSERT INTO payment_reconciliation_attempts
           (id,payment_id,provider,trigger,outcome,provider_status,error_code,safe_metadata,started_at,completed_at)
         VALUES ($1,$2,'PLISIO',$3,'SUCCEEDED',$4,NULL,$5::jsonb,$6,$6)`,
          [
            randomUUID(),
            row.id,
            input.trigger,
            normalizePlisioStatus(input.invoice.status),
            JSON.stringify({ transactionId: input.invoice.id, targetStatus: status }),
            input.appliedAt,
          ],
        );
        if ((row.status === "EXPIRED" || row.status === "FAILED") && status === "MISMATCH_REVIEW") {
          await transaction.query(
            `INSERT INTO security_events
             (id,principal_type,principal_id,event_type,success,metadata,created_at)
           VALUES ($1,'TRADER',$2,'PAYMENT_LATE_MOVED_TO_REVIEW',true,$3::jsonb,$4)`,
            [
              randomUUID(),
              row.user_id,
              JSON.stringify({
                paymentId: row.public_payment_id,
                oldStatus: row.status,
                newStatus: "MISMATCH_REVIEW",
                reason: observed.mismatchReason,
              }),
              input.appliedAt,
            ],
          );
        }
        if (shouldFulfill) {
          if (input.fulfill === undefined) {
            throw commerceError(
              "PAYMENT_FULFILLMENT_REQUIRED",
              "Confirmed payment requires transaction-bound fulfillment",
            );
          }
          if (row.billing_obligation_id)
            await input.fulfill(
              paymentSettlementTransactionForDatabaseTransaction(transaction),
              row.challenge_checkout_id,
              row.id,
              event?.received_at ?? input.appliedAt,
            );
          else
            await input.fulfill(
              paymentSettlementTransactionForDatabaseTransaction(transaction),
              row.challenge_checkout_id,
              row.id,
            );
        }
        if (input.claimId !== undefined) {
          const released = await transaction.query(
            `UPDATE payments
              SET reconciliation_claim_id=NULL,reconciliation_claimed_at=NULL,
                  reconciliation_attempt_count=reconciliation_attempt_count+1,
                  updated_at=$3,version=version+1
            WHERE id=$1 AND provider='PLISIO' AND reconciliation_claim_id=$2`,
            [row.id, input.claimId, input.appliedAt],
          );
          if (released.rowCount !== 1) {
            throw commerceError(
              "PAYMENT_RECONCILIATION_CLAIM_LOST",
              "Payment claim is no longer authoritative",
            );
          }
        }
        // O-02: an admin-triggered reconciliation (no-op for webhook/worker callers: no audit context).
        await recordAdminAuditEvent(transaction, {
          targetId: row.public_payment_id,
          before: { status: row.status },
          after: {
            status,
            trigger: input.trigger,
            providerStatus: input.invoice.status,
            fulfilled: shouldFulfill,
          },
        });
        return Object.freeze({
          paymentId: row.id,
          checkoutId: row.challenge_checkout_id,
          status,
          shouldFulfill,
          alreadyProcessed: false,
        });
      },
      { maximumAttempts: 3 },
    );
  }

  async markDeliveryProcessed(eventId: string, processedAt: Date): Promise<void> {
    const result = await this.database.query(
      `UPDATE payment_events SET processed_at=COALESCE(processed_at,$2)
        WHERE id=$1 AND provider='PLISIO' AND payment_id IS NOT NULL`,
      [eventId, processedAt],
    );
    if (result.rowCount !== 1)
      throw commerceError("PAYMENT_EVENT_INVALID", "Payment event cannot be completed");
  }

  async markUnknownDeliveryProcessed(eventId: string, processedAt: Date): Promise<void> {
    const result = await this.database.query(
      `UPDATE payment_events SET processed_at=COALESCE(processed_at,$2)
        WHERE id=$1 AND provider='PLISIO' AND payment_id IS NULL`,
      [eventId, processedAt],
    );
    if (result.rowCount !== 1)
      throw commerceError("PAYMENT_EVENT_INVALID", "Unknown event cannot be completed");
  }

  async recordInvalidCallback(fingerprint: string, receivedAt: Date): Promise<void> {
    await this.database.query(
      `INSERT INTO security_events
         (id,principal_type,principal_id,event_type,success,metadata,created_at)
       VALUES ($1,'ADMIN',NULL,'PLISIO_CALLBACK_SIGNATURE_INVALID',false,$2::jsonb,$3)`,
      [randomUUID(), JSON.stringify({ fingerprint }), receivedAt],
    );
  }

  claimReconciliationBatch(
    input: ReconciliationClaimInput,
  ): Promise<readonly PaymentIntentRecord[]> {
    return withTransaction(this.database.pool, async (transaction) => {
      const candidates = await transaction.query<{ id: string } & Record<string, unknown>>(
        `SELECT p.id
           FROM payments p
           LEFT JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id
           LEFT JOIN billing_obligations o ON o.id=p.billing_obligation_id
          WHERE p.provider='PLISIO'
            AND p.reconciliation_attempt_count < $4
            AND (p.reconciliation_claim_id IS NULL OR p.reconciliation_claimed_at < $2)
            AND (
              (p.status IN ('CREATED','CREATE_UNKNOWN','AWAITING_PAYMENT','DETECTED','CONFIRMING')
                AND COALESCE(p.next_reconciliation_at,p.updated_at) <= $1)
              OR (p.status='CONFIRMED' AND (c.status <> 'COMPLETED' OR o.state='DUE'))
            )
          ORDER BY COALESCE(p.next_reconciliation_at,p.updated_at),p.id
          FOR UPDATE OF p SKIP LOCKED
          LIMIT $3`,
        [input.now, input.claimExpiredBefore, input.batchSize, input.maximumAttempts],
      );
      const ids = candidates.rows.map((row) => row.id);
      if (ids.length === 0) return Object.freeze([]);
      await transaction.query(
        `UPDATE payments SET reconciliation_claim_id=$2,reconciliation_claimed_at=$3
          WHERE id=ANY($1::uuid[])`,
        [ids, input.claimId, input.now],
      );
      const loaded = await transaction.query<PaymentRow>(
        `${PAYMENT_SELECT} WHERE p.id=ANY($1::uuid[]) ORDER BY p.updated_at,p.id`,
        [ids],
      );
      return Object.freeze(loaded.rows.map(paymentRecord));
    });
  }

  recordReconciliationFailure(input: ReconciliationFailureInput): Promise<void> {
    return withTransaction(this.database.pool, async (transaction) => {
      const updated = await transaction.query(
        `UPDATE payments
            SET reconciliation_attempt_count=reconciliation_attempt_count+1,
                reconciliation_claim_id=NULL,reconciliation_claimed_at=NULL,
                next_reconciliation_at=$4,last_provider_contact_at=$3,
                manual_review_reason=$5,updated_at=$3,version=version+1
          WHERE id=$1 AND provider='PLISIO' AND reconciliation_claim_id=$2`,
        [input.paymentId, input.claimId, input.attemptedAt, input.retryAt, input.errorCode],
      );
      if (updated.rowCount !== 1) {
        throw commerceError(
          "PAYMENT_RECONCILIATION_CLAIM_LOST",
          "Payment claim is no longer authoritative",
        );
      }
      await transaction.query(
        `INSERT INTO payment_reconciliation_attempts
           (id,payment_id,provider,trigger,outcome,provider_status,error_code,safe_metadata,started_at,completed_at)
         VALUES ($1,$2,'PLISIO',$3,'FAILED',NULL,$4,'{}'::jsonb,$5,$5)`,
        [randomUUID(), input.paymentId, input.trigger, input.errorCode, input.attemptedAt],
      );
    });
  }

  async listAdminPayments(filters: AdminPaymentFilters): Promise<unknown> {
    const result = await this.database.query<
      {
        public_payment_id: string;
        public_checkout_id: string;
        user_id: string;
        provider: string;
        provider_reference: string | null;
        provider_status: string | null;
        status: string;
        asset: string;
        network: string | null;
        expected_asset_quantity: string | null;
        received_asset_quantity: string | null;
        total_final_amount: string;
        currency: string;
        manual_review_reason: string | null;
        created_at: Date;
        updated_at: Date;
      } & Record<string, unknown>
    >(
      `SELECT p.public_payment_id,COALESCE(c.public_checkout_id,o.id::text) AS public_checkout_id,p.user_id,p.provider,p.provider_reference,
              p.provider_status,p.status,p.asset,p.network,p.expected_asset_quantity,
              p.received_asset_quantity,COALESCE(o.amount,c.total_final_amount) AS total_final_amount,COALESCE(c.currency,'USD') AS currency,p.manual_review_reason,
              p.created_at,p.updated_at
         FROM payments p LEFT JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id LEFT JOIN billing_obligations o ON o.id=p.billing_obligation_id
        WHERE ($1::text IS NULL OR p.provider=$1)
          AND ($2::text IS NULL OR p.status=$2)
          AND ($3::text IS NULL OR p.public_payment_id ILIKE '%' || $3 || '%'
               OR p.provider_reference ILIKE '%' || $3 || '%' OR p.user_id::text=$3)
          AND ($4::timestamptz IS NULL OR p.created_at >= $4)
          AND ($5::timestamptz IS NULL OR p.created_at <= $5)
        ORDER BY p.created_at DESC,p.id DESC LIMIT $6 OFFSET $7`,
      [
        filters.provider,
        filters.status,
        filters.search,
        filters.createdFrom,
        filters.createdTo,
        filters.limit + 1,
        filters.offset,
      ],
    );
    const hasMore = result.rows.length > filters.limit;
    return Object.freeze({
      items: Object.freeze(
        result.rows.slice(0, filters.limit).map((row) =>
          Object.freeze({
            paymentId: row.public_payment_id,
            checkoutId: row.public_checkout_id,
            userId: row.user_id,
            provider: row.provider,
            providerReference: row.provider_reference,
            providerStatus: row.provider_status,
            status: row.status,
            asset: row.asset,
            network: row.network,
            expectedAssetQuantity: row.expected_asset_quantity,
            receivedAssetQuantity: row.received_asset_quantity,
            expectedUsdAmount: row.total_final_amount,
            currency: row.currency,
            reviewReason: row.manual_review_reason,
            createdAt: row.created_at.toISOString(),
            updatedAt: row.updated_at.toISOString(),
          }),
        ),
      ),
      pagination: Object.freeze({ limit: filters.limit, offset: filters.offset, hasMore }),
    });
  }

  getAdminPaymentDetail(publicPaymentId: string): Promise<unknown> {
    return withTransaction(this.database.pool, async (transaction) => {
      const payment = await transaction.query<
        {
          id: string;
          public_payment_id: string;
          public_checkout_id: string;
          user_id: string;
          provider: string;
          provider_reference: string | null;
          provider_status: string | null;
          status: string;
          asset: string;
          network: string | null;
          expected_asset_quantity: string | null;
          received_asset_quantity: string | null;
          total_final_amount: string;
          currency: string;
          manual_review_reason: string | null;
          checkout_status: string;
          created_at: Date;
          updated_at: Date;
        } & Record<string, unknown>
      >(
        `SELECT p.id,p.public_payment_id,COALESCE(c.public_checkout_id,o.id::text) AS public_checkout_id,p.user_id,p.provider,p.provider_reference,
                p.provider_status,p.status,p.asset,p.network,p.expected_asset_quantity,
                p.received_asset_quantity,COALESCE(o.amount,c.total_final_amount) AS total_final_amount,COALESCE(c.currency,'USD') AS currency,p.manual_review_reason,
                c.status AS checkout_status,
                p.created_at,p.updated_at
           FROM payments p LEFT JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id LEFT JOIN billing_obligations o ON o.id=p.billing_obligation_id
          WHERE p.public_payment_id=$1 FOR SHARE OF p`,
        [publicPaymentId],
      );
      const row = payment.rows[0];
      if (row === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
      const [events, invoices, attempts, orders] = await Promise.all([
        transaction.query(
          `SELECT provider_event_id,normalized_status,safe_metadata,received_at,processed_at
             FROM payment_events WHERE payment_id=$1 ORDER BY received_at,id LIMIT 200`,
          [row.id],
        ),
        transaction.query(
          `SELECT provider_transaction_id,provider_order_id,parent_transaction_id,relationship,
                  provider_status,source_amount,source_currency,crypto_amount,crypto_currency,
                  received_amount,switch_id,first_seen_at,last_seen_at
             FROM payment_provider_invoices WHERE payment_id=$1 ORDER BY first_seen_at,id`,
          [row.id],
        ),
        transaction.query(
          `SELECT trigger,outcome,provider_status,error_code,safe_metadata,started_at,completed_at
             FROM payment_reconciliation_attempts WHERE payment_id=$1 ORDER BY started_at DESC,id DESC LIMIT 200`,
          [row.id],
        ),
        transaction.query(
          `SELECT public_order_id,status,final_amount,currency,created_at,completed_at
             FROM challenge_orders WHERE checkout_id=(SELECT challenge_checkout_id FROM payments WHERE id=$1)
             ORDER BY created_at,id`,
          [row.id],
        ),
      ]);
      return Object.freeze({
        paymentId: row.public_payment_id,
        checkoutId: row.public_checkout_id,
        userId: row.user_id,
        provider: row.provider,
        providerReference: row.provider_reference,
        providerStatus: row.provider_status,
        status: row.status,
        asset: row.asset,
        network: row.network,
        expectedAssetQuantity: row.expected_asset_quantity,
        receivedAssetQuantity: row.received_asset_quantity,
        expectedUsdAmount: row.total_final_amount,
        currency: row.currency,
        reviewReason: row.manual_review_reason,
        checkoutStatus: row.checkout_status,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
        events: Object.freeze(
          events.rows.map((value) => {
            const event = value as Record<string, unknown>;
            return Object.freeze({
              providerEventId: event["provider_event_id"],
              normalizedStatus: event["normalized_status"],
              safeMetadata: event["safe_metadata"],
              receivedAt: (event["received_at"] as Date).toISOString(),
              processedAt:
                event["processed_at"] === null
                  ? null
                  : (event["processed_at"] as Date).toISOString(),
            });
          }),
        ),
        invoiceFamily: Object.freeze(
          invoices.rows.map((value) => {
            const invoice = value as Record<string, unknown>;
            return Object.freeze({
              transactionId: invoice["provider_transaction_id"],
              orderId: invoice["provider_order_id"],
              parentTransactionId: invoice["parent_transaction_id"],
              relationship: invoice["relationship"],
              providerStatus: invoice["provider_status"],
              sourceAmount: invoice["source_amount"],
              sourceCurrency: invoice["source_currency"],
              cryptoAmount: invoice["crypto_amount"],
              cryptoCurrency: invoice["crypto_currency"],
              receivedAmount: invoice["received_amount"],
              switchId: invoice["switch_id"],
              firstSeenAt: (invoice["first_seen_at"] as Date).toISOString(),
              lastSeenAt: (invoice["last_seen_at"] as Date).toISOString(),
            });
          }),
        ),
        reconciliationAttempts: Object.freeze(
          attempts.rows.map((value) => {
            const attempt = value as Record<string, unknown>;
            return Object.freeze({
              trigger: attempt["trigger"],
              outcome: attempt["outcome"],
              providerStatus: attempt["provider_status"],
              errorCode: attempt["error_code"],
              safeMetadata: attempt["safe_metadata"],
              startedAt: (attempt["started_at"] as Date).toISOString(),
              completedAt: (attempt["completed_at"] as Date).toISOString(),
            });
          }),
        ),
        orders: Object.freeze(
          orders.rows.map((value) => {
            const order = value as Record<string, unknown>;
            return Object.freeze({
              orderId: order["public_order_id"],
              status: order["status"],
              finalAmount: order["final_amount"],
              currency: order["currency"],
              createdAt: (order["created_at"] as Date).toISOString(),
              completedAt:
                order["completed_at"] === null
                  ? null
                  : (order["completed_at"] as Date).toISOString(),
            });
          }),
        ),
      });
    });
  }

  keepInManualReview(input: {
    readonly publicPaymentId: string;
    readonly adminId: string;
    readonly adminSessionId: string;
    readonly reason: string;
    readonly at: Date;
  }): Promise<void> {
    return withTransaction(this.database.pool, async (transaction) => {
      const authorized = await transaction.query(
        `SELECT id FROM admin_identities WHERE id=$1 AND status='ACTIVE' FOR SHARE`,
        [input.adminId],
      );
      if (authorized.rowCount !== 1) {
        throw commerceError(
          "PAYMENT_REVIEW_PERMISSION_DENIED",
          "Active admin authority is required",
        );
      }
      const updated = await transaction.query(
        `UPDATE payments SET status='MANUAL_REVIEW',manual_review_reason=$2,
                next_reconciliation_at=NULL,updated_at=$3,version=version+1
          WHERE public_payment_id=$1 AND provider='PLISIO'
            AND status IN ('MISMATCH_REVIEW','MANUAL_REVIEW')`,
        [input.publicPaymentId, input.reason, input.at],
      );
      if (updated.rowCount !== 1) {
        throw commerceError("PAYMENT_REVIEW_NOT_PENDING", "Payment cannot enter manual review");
      }
      await transaction.query(
        `INSERT INTO security_events
           (id,principal_type,principal_id,session_id,event_type,success,metadata,created_at)
         VALUES ($1,'ADMIN',$2,$3,'PAYMENT_KEPT_IN_MANUAL_REVIEW',true,$4::jsonb,$5)`,
        [
          randomUUID(),
          input.adminId,
          input.adminSessionId,
          JSON.stringify({ paymentId: input.publicPaymentId, reason: input.reason }),
          input.at,
        ],
      );
      await recordAdminAuditEvent(transaction, {
        targetId: input.publicPaymentId,
        after: { status: "MANUAL_REVIEW", reason: input.reason },
      });
    });
  }

  private async upsertInvoice(
    transaction: DatabaseTransaction,
    paymentId: string,
    invoice: ApplyProviderObservationInput["invoice"],
    observedAt: Date,
  ): Promise<void> {
    const result = await transaction.query(
      `INSERT INTO payment_provider_invoices
         (id,payment_id,provider,provider_transaction_id,provider_order_id,parent_transaction_id,
          relationship,provider_status,source_amount,source_currency,crypto_amount,crypto_currency,
          received_amount,switch_id,safe_metadata,first_seen_at,last_seen_at)
       VALUES ($1,$2,'PLISIO',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$15)
       ON CONFLICT (provider,provider_transaction_id) DO UPDATE
         SET provider_status=EXCLUDED.provider_status,source_amount=COALESCE(EXCLUDED.source_amount,payment_provider_invoices.source_amount),
             source_currency=COALESCE(EXCLUDED.source_currency,payment_provider_invoices.source_currency),
             crypto_amount=COALESCE(EXCLUDED.crypto_amount,payment_provider_invoices.crypto_amount),
             crypto_currency=COALESCE(EXCLUDED.crypto_currency,payment_provider_invoices.crypto_currency),
             received_amount=COALESCE(EXCLUDED.received_amount,payment_provider_invoices.received_amount),
             switch_id=COALESCE(EXCLUDED.switch_id,payment_provider_invoices.switch_id),
             safe_metadata=payment_provider_invoices.safe_metadata || EXCLUDED.safe_metadata,
             last_seen_at=EXCLUDED.last_seen_at
       WHERE payment_provider_invoices.payment_id=EXCLUDED.payment_id`,
      [
        randomUUID(),
        paymentId,
        invoice.id,
        invoice.orderId ?? "unknown",
        invoice.parentId ?? invoice.switchId,
        invoice.parentId === null && invoice.switchId === null ? "ROOT" : "CHILD",
        normalizePlisioStatus(invoice.status),
        numericOrNull(invoice.amount, 8),
        invoice.currency,
        numericOrNull(invoice.cryptoAmount, 18),
        invoice.cryptoCurrency,
        numericOrNull(invoice.receivedAmount, 18),
        invoice.switchId,
        JSON.stringify({ childIds: invoice.childIds, confirmations: invoice.confirmations }),
        observedAt,
      ],
    );
    if (result.rowCount !== 1) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "Plisio transaction is already bound to a different payment",
      );
    }
  }
}
