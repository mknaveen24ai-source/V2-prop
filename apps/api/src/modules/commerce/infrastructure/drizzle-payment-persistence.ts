import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import type { BillingPort } from "../../billing/billing-port.js";
import { randomUUID } from "node:crypto";
import type { JsonObject } from "@propfirm/contracts/api";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
import type { PaymentInvoice } from "@propfirm/providers";
import { decimalFromString } from "@propfirm/shared/decimal";
import type {
  AdminPaymentFilters,
  AppliedProviderEvidence,
  ApplyProviderEvidenceInput,
  BindPaymentInvoiceInput,
  ClaimedInboxEntry,
  ClaimedIntentCreation,
  ClaimIntentCreationInput,
  InboxClaimInput,
  InboxDisposition,
  InsertedInboxRow,
  InsertInboxInput,
  LifecycleSweepInput,
  PaymentIntentRecord,
  PaymentPersistencePort,
  ReconciliationClaimInput,
  ReconciliationFailureInput,
  ReconciliationSuccessInput,
  ReservePaymentIntentInput,
  ReservedPaymentIntent,
} from "../application/payment-ports.js";
import {
  commerceError,
  nextPaymentStatus,
  nowPaymentsSettlementDecision,
  type NowPaymentsPolicyEvidence,
  type NowPaymentsSiblingEvidence,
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
  readonly checkout_deadline_at: Date | null;
  readonly intent_fingerprint: string | null;
  readonly reconciliation_consecutive_failures: string | number;
  readonly manual_review_reason: string | null;
}

/** Provider ids that may bind new invoices and receive new evidence. `PLISIO` is history only. */
const ACTIVE_PROVIDERS = ["NOWPAYMENTS", "MOCK"] as const;
const ACTIVE_PROVIDER_SQL = "('NOWPAYMENTS','MOCK')";

interface EvidenceRow extends Record<string, unknown> {
  readonly id: string;
  readonly payment_id: string;
  readonly provider_transaction_id: string;
  readonly provider_order_id: string;
  readonly parent_transaction_id: string | null;
  readonly provider_status: string;
  readonly source_amount: string | null;
  readonly source_currency: string | null;
  readonly crypto_amount: string | null;
  readonly crypto_currency: string | null;
  readonly received_amount: string | null;
  readonly provider_invoice_id: string | null;
  readonly network: string | null;
  readonly required_crypto_amount_first_seen: string | null;
  readonly required_crypto_amount_latest: string | null;
  readonly actually_paid_fiat: string | null;
  readonly origin_type: string | null;
  readonly provider_updated_at: Date | null;
}

const PAYMENT_SELECT = `
SELECT p.id,p.public_payment_id,p.purpose,p.billing_obligation_id,
       COALESCE(p.challenge_checkout_id,o.id) AS challenge_checkout_id,p.user_id,p.asset,p.network,p.status,
       p.provider,p.provider_reference,p.provider_status,p.provider_metadata,p.expires_at,
       p.reconciliation_attempt_count,p.checkout_deadline_at,p.intent_fingerprint,
       p.reconciliation_consecutive_failures,p.manual_review_reason,
       COALESCE(c.public_checkout_id,o.id::text) AS public_checkout_id,
       COALESCE(o.amount,c.total_final_amount) AS total_final_amount, COALESCE(c.currency,'USD') AS currency
  FROM payments p
  LEFT JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id
  LEFT JOIN billing_obligations o ON o.id=p.billing_obligation_id`;

function stringMetadata(metadata: JsonObject, field: string): string | null {
  const value = metadata[field];
  return typeof value === "string" ? value : null;
}

const PAYMENT_NETWORK_VALUES: ReadonlySet<string> = new Set([
  "PLISIO_HOSTED",
  "NOWPAYMENTS_HOSTED",
  "BITCOIN_MAINNET",
  "TRON_TRC20",
  "POLYGON_POS",
  "BSC_BEP20",
]);

function paymentRecord(row: PaymentRow): PaymentIntentRecord {
  // PLISIO and BTCPAY_SERVER stay readable as history; new provider identities are explicit.
  if (
    row.provider !== "PLISIO" &&
    row.provider !== "BTCPAY_SERVER" &&
    row.provider !== "NOWPAYMENTS" &&
    row.provider !== "MOCK"
  ) {
    throw commerceError("PAYMENT_PROVIDER_INVALID", "Payment provider is invalid");
  }
  if (row.asset !== "CRYPTO" && row.asset !== "BTC" && row.asset !== "USDT") {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment asset is invalid");
  }
  if (row.network !== null && !PAYMENT_NETWORK_VALUES.has(row.network)) {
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
    network: row.network as PaymentIntentRecord["network"],
    provider: row.provider,
    status: row.status,
    providerReference: row.provider_reference,
    providerStatus: row.provider_status,
    checkoutLink: stringMetadata(row.provider_metadata, "checkoutLink"),
    expiresAt: row.expires_at,
    reconciliationAttemptCount: Number(row.reconciliation_attempt_count),
    checkoutDeadlineAt: row.checkout_deadline_at,
    intentFingerprint: row.intent_fingerprint,
    reconciliationConsecutiveFailures: Number(row.reconciliation_consecutive_failures),
    manualReviewReason: row.manual_review_reason,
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

/**
 * Exact provider money to a column value. Plain decimal text within the column scale and integer
 * width, otherwise it throws (the old `numericOrNull` silently dropped bad values).
 */
export function exactProviderDecimal(
  value: string | null,
  precision: number,
  scale: number,
  field: string,
): string | null {
  if (value === null) return null;
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  if (
    match === null ||
    (match[2]?.length ?? 0) > scale ||
    (match[1]?.length ?? 0) > precision - scale
  ) {
    throw commerceError(
      "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
      `${field} is not an exact decimal within numeric(${precision},${scale})`,
    );
  }
  return value;
}

const USD = (value: string | null, field: string) => exactProviderDecimal(value, 24, 8, field);
const CRYPTO = (value: string | null, field: string) => exactProviderDecimal(value, 38, 18, field);

const STICKY_PAYMENT_STATUSES: ReadonlySet<string> = new Set([
  "MANUAL_REVIEW",
  "MISMATCH_REVIEW",
  "REFUNDED",
]);

/** The reason an automatic outage escalation writes (an Admin retry may return the payment). */
export const RECONCILIATION_EXHAUSTED_REASON = "RECONCILIATION_FAILURES_EXHAUSTED";

const PENDING_STATUSES: ReadonlySet<string> = new Set([
  "AWAITING_PAYMENT",
  "DETECTED",
  "CONFIRMING",
]);

/** The invoice-shaped view billing consumes: `id` is the bound hosted invoice id (settlement key). */
function billingInvoiceView(
  row: PaymentRow,
  evidence: ApplyProviderEvidenceInput["evidence"],
): PaymentInvoice {
  const invoiceId = row.provider_reference ?? "";
  return Object.freeze({
    id: invoiceId,
    providerInvoiceId: invoiceId,
    orderId: evidence.orderId,
    amount: evidence.priceAmount,
    currency: evidence.priceCurrency.trim().toUpperCase(),
    status: evidence.status,
    checkoutLink: null,
    expiresAt: row.checkout_deadline_at,
    validUntil: null,
    validUntilSource: "LOCAL_CHECKOUT" as const,
    createdAt: null,
    cryptoAmount: evidence.payAmount,
    cryptoCurrency: evidence.payCurrency,
    receivedAmount: evidence.actuallyPaid,
    confirmations: null,
    parentId: null,
    childIds: Object.freeze([]),
    switchId: null,
  });
}

function policyEvidence(stored: EvidenceRow): NowPaymentsPolicyEvidence {
  return {
    providerPaymentId: stored.provider_transaction_id,
    providerInvoiceId: stored.provider_invoice_id,
    parentPaymentId: stored.parent_transaction_id,
    originType: stored.origin_type,
    orderId: stored.provider_order_id,
    status: stored.provider_status,
    priceAmount: stored.source_amount ?? "",
    priceCurrency: stored.source_currency ?? "",
    payCurrency: stored.crypto_currency ?? "",
    network: stored.network,
    payAmount: stored.required_crypto_amount_latest ?? stored.crypto_amount ?? "",
    actuallyPaid: stored.received_amount ?? "",
    actuallyPaidAtFiat: stored.actually_paid_fiat,
    requiredCryptoAmountFirstSeen: stored.required_crypto_amount_first_seen,
  };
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
         VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'CRYPTO',$7,'CREATED',$8,'{}'::jsonb,$6,$6,0)
         ON CONFLICT DO NOTHING`,
        [
          input.id,
          input.publicPaymentId,
          input.idempotencyKey,
          input.userId,
          checkout.id,
          input.createdAt,
          input.network,
          input.provider,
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

  claimIntentCreation(input: ClaimIntentCreationInput): Promise<ClaimedIntentCreation> {
    return withTransaction(this.database.pool, async (transaction) => {
      const row = await loadPayment(transaction, input.paymentId, true);
      if (
        row.status !== "CREATED" ||
        row.provider_reference !== null ||
        row.intent_fingerprint !== null ||
        !ACTIVE_PROVIDERS.includes(row.provider as (typeof ACTIVE_PROVIDERS)[number])
      ) {
        return Object.freeze({ claimed: false, payment: paymentRecord(row) });
      }
      // The deadline is measured on the application clock the binder verifies against.
      const now = input.now;
      const deadlineAt = new Date(now.getTime() + input.ttlMinutes * 60_000);
      const fingerprint = input.fingerprintOf({
        deadlineAt,
        expectedUsdAmount: row.total_final_amount,
        obligationOrCheckoutId: row.billing_obligation_id ?? row.challenge_checkout_id,
      });
      const claimed = await transaction.query(
        `UPDATE payments
            SET intent_fingerprint=$2,checkout_deadline_at=$3,updated_at=$4,version=version+1
          WHERE id=$1 AND status='CREATED' AND provider_reference IS NULL AND intent_fingerprint IS NULL`,
        [row.id, fingerprint, deadlineAt, now],
      );
      if (claimed.rowCount !== 1) {
        return Object.freeze({
          claimed: false,
          payment: paymentRecord(await loadPayment(transaction, row.id, false)),
        });
      }
      return Object.freeze({
        claimed: true,
        payment: paymentRecord(await loadPayment(transaction, row.id, false)),
      });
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
        if (!ACTIVE_PROVIDERS.includes(row.provider as (typeof ACTIVE_PROVIDERS)[number])) {
          throw commerceError(
            "PAYMENT_PROVIDER_INVALID",
            "Only an active provider's payments can bind new invoices",
          );
        }
        if (row.provider_reference !== null && row.provider_reference !== input.invoice.id) {
          throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "Payment invoice differs");
        }
        if (
          row.public_payment_id !== input.invoice.orderId ||
          input.invoice.amount === null ||
          input.invoice.currency !== row.currency ||
          input.invoice.providerInvoiceId !== input.invoice.id ||
          !decimalFromString(row.total_final_amount).equals(decimalFromString(input.invoice.amount))
        ) {
          throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "Payment invoice differs");
        }
        // The binder's validity is the local checkout deadline written before the provider call.
        if (
          row.checkout_deadline_at !== null &&
          (input.invoice.expiresAt === null ||
            input.invoice.expiresAt.getTime() !== row.checkout_deadline_at.getTime())
        ) {
          throw commerceError(
            "PAYMENT_PROVIDER_BINDING_MISMATCH",
            "Invoice validity must equal the local checkout deadline",
          );
        }
        await this.billing?.bindInvoice(transaction, row.id, input.invoice, input.boundAt);
        const status = nextPaymentStatus(row.status, "AWAITING_PAYMENT");
        await transaction.query(
          `UPDATE payments
            SET provider_reference=$2,provider_status=$3,status=$4,expires_at=$5,
                expected_asset_quantity=COALESCE(NULLIF($6::numeric,0),expected_asset_quantity),
                provider_expires_at=COALESCE($11,provider_expires_at),
                provider_metadata=provider_metadata || $7::jsonb,last_provider_contact_at=$8,
                next_reconciliation_at=$9,reconciliation_claim_id=CASE WHEN $10::uuid IS NULL THEN NULL ELSE reconciliation_claim_id END,reconciliation_claimed_at=CASE WHEN $10::uuid IS NULL THEN NULL ELSE reconciliation_claimed_at END,
                manual_review_reason=CASE WHEN $4='AWAITING_PAYMENT' AND status='CREATE_UNKNOWN' THEN NULL ELSE manual_review_reason END,
                updated_at=$8,version=version+1
          WHERE id=$1`,
          [
            row.id,
            input.invoice.id,
            input.invoice.status.trim().toLowerCase(),
            status,
            input.invoice.expiresAt,
            CRYPTO(input.invoice.cryptoAmount, "invoice.cryptoAmount"),
            JSON.stringify({
              checkoutLink: input.invoice.checkoutLink,
              invoiceOrderId: input.invoice.orderId,
              cryptoCurrency: input.invoice.cryptoCurrency,
            }),
            input.boundAt,
            input.nextReconciliationAt,
            input.claimId ?? null,
            input.invoice.validUntilSource === "PROVIDER" ? input.invoice.validUntil : null,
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
              next_reconciliation_at=NULL,updated_at=$3,version=version+1
        WHERE id=$1 AND provider IN ${ACTIVE_PROVIDER_SQL} AND status IN ('CREATED','CREATE_UNKNOWN')`,
      [paymentId, errorCode, at],
    );
  }

  async markCreateFailed(paymentId: string, errorCode: string, at: Date): Promise<void> {
    await this.database.query(
      `UPDATE payments
          SET status='FAILED',provider_status='create_failed',manual_review_reason=$2,
              next_reconciliation_at=NULL,updated_at=$3,version=version+1
        WHERE id=$1 AND provider IN ${ACTIVE_PROVIDER_SQL} AND status='CREATED'`,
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

  async findPaymentForOrder(orderId: string): Promise<PaymentIntentRecord | null> {
    const result = await this.database.query<PaymentRow>(
      `${PAYMENT_SELECT}
        WHERE p.provider IN ${ACTIVE_PROVIDER_SQL} AND p.public_payment_id=$1
          AND p.purpose IN ('CHALLENGE_PURCHASE','SUBSCRIPTION_PURCHASE','SUBSCRIPTION_RENEWAL','FUNDED_UNLOCK','FUNDED_ACTIVATION')`,
      [orderId],
    );
    const row = result.rows[0];
    return row === undefined ? null : paymentRecord(row);
  }

  async listKnownProviderPaymentIds(paymentId: string): Promise<readonly string[]> {
    const result = await this.database.query<{ id: string } & Record<string, unknown>>(
      `SELECT provider_transaction_id AS id FROM payment_provider_invoices
        WHERE payment_id=$1 AND provider IN ${ACTIVE_PROVIDER_SQL}
        ORDER BY first_seen_at,id`,
      [paymentId],
    );
    return Object.freeze(result.rows.map((row) => row.id));
  }

  async insertInboxRow(input: InsertInboxInput): Promise<InsertedInboxRow> {
    const id = randomUUID();
    const inserted = await this.database.query<{ id: string } & Record<string, unknown>>(
      `INSERT INTO payment_provider_inbox
         (id,provider,raw_body_sha256,financial_identity,signature_profile,provider_payment_id,
          provider_order_id,provider_status,evidence,body_bytes,received_at,due_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$11)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        id,
        input.provider,
        input.rawBodySha256,
        input.financialIdentity,
        input.signatureProfile,
        input.providerPaymentId,
        input.providerOrderId,
        input.providerStatus,
        JSON.stringify(input.evidence),
        input.bodyBytes,
        input.receivedAt,
      ],
    );
    if (inserted.rows[0] !== undefined)
      return Object.freeze({ id: inserted.rows[0].id, inserted: true });
    // A replay: either unique key recognised it (identical bytes or a reserialized duplicate).
    const existing = await this.database.query<{ id: string } & Record<string, unknown>>(
      `SELECT id FROM payment_provider_inbox
        WHERE provider=$1 AND (raw_body_sha256=$2 OR financial_identity=$3)
        ORDER BY received_at LIMIT 1`,
      [input.provider, input.rawBodySha256, input.financialIdentity],
    );
    const row = existing.rows[0];
    if (row === undefined) throw new Error("PAYMENT_INBOX_INSERT_LOST");
    return Object.freeze({ id: row.id, inserted: false });
  }

  async recordInvalidSignature(input: {
    readonly fingerprint: string;
    readonly bodyBytes: number;
    readonly receivedAt: Date;
  }): Promise<void> {
    await this.database.query(
      `INSERT INTO security_events
         (id,principal_type,principal_id,event_type,success,metadata,created_at)
       VALUES ($1,'ADMIN',NULL,'NOWPAYMENTS_IPN_SIGNATURE_INVALID',false,$2::jsonb,$3)`,
      [
        randomUUID(),
        JSON.stringify({ fingerprint: input.fingerprint, bodyBytes: input.bodyBytes }),
        input.receivedAt,
      ],
    );
  }

  async recordUnparseableIpn(input: {
    readonly providerPaymentId: string | null;
    readonly reason: string;
    readonly bodyBytes: number;
    readonly receivedAt: Date;
  }): Promise<void> {
    await this.database.query(
      `INSERT INTO security_events
         (id,principal_type,principal_id,event_type,success,metadata,created_at)
       VALUES ($1,'ADMIN',NULL,'NOWPAYMENTS_IPN_UNPARSEABLE',false,$2::jsonb,$3)`,
      [
        randomUUID(),
        JSON.stringify({
          providerPaymentId: input.providerPaymentId,
          reason: input.reason,
          bodyBytes: input.bodyBytes,
        }),
        input.receivedAt,
      ],
    );
  }

  claimInboxBatch(input: InboxClaimInput): Promise<readonly ClaimedInboxEntry[]> {
    return withTransaction(this.database.pool, async (transaction) => {
      const candidates = await transaction.query<{ id: string } & Record<string, unknown>>(
        `SELECT id FROM payment_provider_inbox
          WHERE provider=$1
            AND ((state IN ('PENDING','UNBOUND') AND due_at <= $2)
              OR (state='PROCESSING' AND claimed_at < $3))
          ORDER BY due_at,id
          FOR UPDATE SKIP LOCKED
          LIMIT $4`,
        [input.provider, input.now, input.claimExpiredBefore, input.batchSize],
      );
      const ids = candidates.rows.map((row) => row.id);
      if (ids.length === 0) return Object.freeze([]);
      const claimed = await transaction.query<
        {
          id: string;
          provider: string;
          provider_payment_id: string;
          provider_order_id: string | null;
          provider_status: string | null;
          state: string;
          consecutive_failures: number;
          claim_id: string;
          claim_generation: string | number;
          received_at: Date;
        } & Record<string, unknown>
      >(
        `UPDATE payment_provider_inbox
            SET state='PROCESSING',claim_id=$2,claimed_at=$3,claim_generation=claim_generation+1
          WHERE id=ANY($1::uuid[])
          RETURNING id,provider,provider_payment_id,provider_order_id,provider_status,state,
                    consecutive_failures,claim_id,claim_generation,received_at`,
        [ids, input.claimId, input.now],
      );
      return Object.freeze(
        [...claimed.rows]
          .sort((a, b) => a.received_at.getTime() - b.received_at.getTime())
          .map((row) =>
            Object.freeze({
              id: row.id,
              provider: row.provider as ClaimedInboxEntry["provider"],
              providerPaymentId: row.provider_payment_id,
              providerOrderId: row.provider_order_id,
              providerStatus: row.provider_status,
              state: row.state,
              consecutiveFailures: Number(row.consecutive_failures),
              claimId: row.claim_id,
              claimGeneration: Number(row.claim_generation),
              receivedAt: row.received_at,
            }),
          ),
      );
    });
  }

  async settleInboxEntry(
    entry: ClaimedInboxEntry,
    disposition: InboxDisposition,
    at: Date,
  ): Promise<boolean> {
    const fence = "WHERE id=$1 AND claim_id=$2 AND claim_generation=$3 AND state='PROCESSING'";
    const base = [entry.id, entry.claimId, entry.claimGeneration] as const;
    let result;
    if (disposition.kind === "COMPLETED") {
      result = await this.database.query(
        `UPDATE payment_provider_inbox
            SET state='COMPLETED',completion=$4,completed_at=$5,claim_id=NULL,claimed_at=NULL,
                consecutive_failures=0,last_error_code=NULL
          ${fence}`,
        [...base, disposition.completion, at],
      );
    } else if (disposition.kind === "UNBOUND") {
      result = await this.database.query(
        `UPDATE payment_provider_inbox
            SET state=CASE WHEN $6::boolean THEN 'FAILED_REVIEW' ELSE 'UNBOUND' END,due_at=$4,
                last_error_code=$5,claim_id=NULL,claimed_at=NULL
          ${fence}`,
        [...base, disposition.dueAt, disposition.reason, disposition.give],
      );
    } else {
      result = await this.database.query(
        `UPDATE payment_provider_inbox
            SET state=CASE WHEN $6::boolean THEN 'FAILED_REVIEW' ELSE 'PENDING' END,
                due_at=$4,last_error_code=$5,consecutive_failures=consecutive_failures+1,
                claim_id=NULL,claimed_at=NULL
          ${fence}`,
        [...base, disposition.retryAt, disposition.errorCode, disposition.escalate],
      );
    }
    return result.rowCount === 1;
  }

  /**
   * One locked settlement transaction (F1). Lock order is the established one: billing authority
   * (parent, lifecycle, subscription, obligation) first, then the payment row. The decision is
   * recomputed here from the evidence row just stored plus the locked payment, never from a
   * pre-lock read. Receipt, grant, commission, obligation settlement, inbox completion and the
   * outbox commit together or not at all (the fence check throws and everything rolls back).
   */
  applyProviderEvidence(input: ApplyProviderEvidenceInput): Promise<AppliedProviderEvidence> {
    return withTransaction(
      this.database.pool,
      async (transaction) => {
        await this.billing?.lockPaymentAuthority(transaction, input.paymentId);
        const row = await loadPayment(transaction, input.paymentId, true);
        if (row.billing_obligation_id && !this.billing)
          throw new Error("BILLING_FULFILLMENT_REQUIRED");
        if (
          row.provider !== input.provider ||
          !ACTIVE_PROVIDERS.includes(row.provider as (typeof ACTIVE_PROVIDERS)[number])
        ) {
          throw commerceError("PAYMENT_PROVIDER_INVALID", "Historical providers are read-only");
        }
        if (input.inbox !== undefined) {
          const fenced = await transaction.query(
            `SELECT id FROM payment_provider_inbox
              WHERE id=$1 AND claim_id=$2 AND claim_generation=$3 AND state='PROCESSING'
              FOR UPDATE`,
            [input.inbox.id, input.inbox.claimId, input.inbox.claimGeneration],
          );
          if (fenced.rowCount !== 1) {
            throw commerceError(
              "PAYMENT_INBOX_CLAIM_LOST",
              "Inbox claim is no longer authoritative",
            );
          }
        }
        if (input.claimId !== undefined) {
          const fenced = await transaction.query(
            "SELECT id FROM payments WHERE id=$1 AND reconciliation_claim_id=$2",
            [row.id, input.claimId],
          );
          if (fenced.rowCount !== 1) {
            throw commerceError(
              "PAYMENT_RECONCILIATION_CLAIM_LOST",
              "Payment claim is no longer authoritative",
            );
          }
        }

        const stored = await this.upsertEvidence(transaction, row, input);
        const knownSiblings = await transaction.query<
          {
            provider_transaction_id: string;
            provider_status: string;
            received_amount: string | null;
          } & Record<string, unknown>
        >(
          `SELECT provider_transaction_id,provider_status,received_amount
             FROM payment_provider_invoices
            WHERE payment_id=$1 AND provider=$2 AND provider_transaction_id<>$3`,
          [row.id, row.provider, stored.provider_transaction_id],
        );
        const siblingMap = new Map<string, NowPaymentsSiblingEvidence>();
        for (const sibling of input.listedSiblings) {
          siblingMap.set(sibling.providerPaymentId, sibling);
        }
        for (const sibling of knownSiblings.rows) {
          // Stored evidence is the stronger record for a payment this system already knows.
          siblingMap.set(sibling.provider_transaction_id, {
            providerPaymentId: sibling.provider_transaction_id,
            status: sibling.provider_status,
            actuallyPaid: sibling.received_amount,
          });
        }

        // An automatic outage escalation is not a verdict on the money: an Admin retry returns it.
        const restored =
          row.status === "MANUAL_REVIEW" &&
          row.manual_review_reason === RECONCILIATION_EXHAUSTED_REASON &&
          input.trigger === "ADMIN";
        const currentStatus = restored ? "AWAITING_PAYMENT" : row.status;
        const computed = nowPaymentsSettlementDecision({
          payment: {
            publicPaymentId: row.public_payment_id,
            expectedUsdAmount: row.total_final_amount,
            currency: row.currency,
            boundInvoiceId: row.provider_reference,
            currentStatus,
            hasBillingObligation: row.billing_obligation_id !== null,
          },
          evidence: policyEvidence(stored),
          allowlist: input.acceptedCoins,
          siblings: [...siblingMap.values()],
          invoiceMembership: input.invoiceMembership,
        });
        // A payment already in review or refunded never confirms from a later observation.
        const decision =
          STICKY_PAYMENT_STATUSES.has(currentStatus) && computed.kind === "CONFIRMED"
            ? Object.freeze({
                ...computed,
                kind: "REVIEW" as const,
                targetStatus: "MISMATCH_REVIEW" as const,
                reason: null,
                authoritativeLateSettlement: false,
              })
            : computed;

        const invoiceView = billingInvoiceView(row, input.evidence);
        const correction = await this.billing?.observeCorrection(
          transaction,
          row.id,
          invoiceView,
          input.appliedAt,
        );
        const status = correction
          ? "MANUAL_REVIEW"
          : row.billing_obligation_id !== null &&
              (currentStatus === "EXPIRED" || currentStatus === "FAILED") &&
              decision.kind === "CONFIRMED"
            ? "CONFIRMED"
            : nextPaymentStatus(
                currentStatus,
                decision.targetStatus,
                decision.authoritativeLateSettlement,
              );
        const shouldFulfill =
          status === "CONFIRMED" &&
          decision.kind === "CONFIRMED" &&
          (row.status !== "CONFIRMED" ||
            (input.trigger !== "INBOX" && input.trigger !== "CALLBACK"));

        const enteringReview =
          decision.kind === "REVIEW" &&
          decision.reason !== null &&
          status === "MISMATCH_REVIEW" &&
          currentStatus !== "MISMATCH_REVIEW";
        const reviewReason = correction
          ? "BILLING_PROVIDER_CORRECTION_REVIEW_REQUIRED"
          : enteringReview
            ? decision.reason
            : null;
        const pollAt = new Date(input.appliedAt.getTime() + input.pendingPollSeconds * 1_000);
        const pending = PENDING_STATUSES.has(status);
        const providerMetadata = {
          invoiceOrderId: input.evidence.orderId,
          providerPaymentId: input.evidence.providerPaymentId,
          payCurrency: input.evidence.payCurrency,
          network: input.evidence.network,
          decision: decision.kind,
          decisionRule: decision.rule,
          ...(decision.reason === null ? {} : { decisionReason: decision.reason }),
        };
        await transaction.query(
          `UPDATE payments
              SET provider_status=$2,status=$3,
                  expected_asset_quantity=COALESCE(NULLIF($4::numeric,0),expected_asset_quantity),
                  received_asset_quantity=COALESCE($5::numeric,received_asset_quantity),
                  provider_expires_at=COALESCE($6,provider_expires_at),
                  detected_at=CASE WHEN $3 IN ('DETECTED','CONFIRMING','CONFIRMED') AND COALESCE($5::numeric,0)>0 THEN COALESCE(detected_at,$7) ELSE detected_at END,
                  confirmed_at=CASE WHEN $3='CONFIRMED' THEN COALESCE(confirmed_at,$7) ELSE confirmed_at END,
                  reconciled_at=$7,last_provider_contact_at=$7,
                  next_reconciliation_at=CASE WHEN $8::boolean THEN COALESCE(CASE WHEN $9='INBOX' THEN next_reconciliation_at END,$10) ELSE NULL END,
                  reconciliation_consecutive_failures=0,
                  manual_review_reason=CASE WHEN $11::text IS NOT NULL THEN $11 WHEN $12::boolean THEN NULL ELSE manual_review_reason END,
                  provider_metadata=provider_metadata || $13::jsonb,
                  updated_at=$7,version=version+1
            WHERE id=$1`,
          [
            row.id,
            stored.provider_status,
            status,
            stored.required_crypto_amount_first_seen,
            stored.received_amount,
            input.evidence.expirationEstimateDate,
            input.appliedAt,
            pending,
            input.trigger,
            pollAt,
            reviewReason,
            restored,
            JSON.stringify(providerMetadata),
          ],
        );
        await transaction.query(
          `INSERT INTO payment_reconciliation_attempts
             (id,payment_id,provider,trigger,outcome,provider_status,error_code,safe_metadata,started_at,completed_at)
           VALUES ($1,$2,$3,$4,'SUCCEEDED',$5,NULL,$6::jsonb,$7,$7)`,
          [
            randomUUID(),
            row.id,
            row.provider,
            input.trigger,
            stored.provider_status,
            JSON.stringify({
              providerPaymentId: stored.provider_transaction_id,
              targetStatus: status,
              decision: decision.kind,
              ...(decision.reason === null ? {} : { reason: decision.reason }),
            }),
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
                reason: decision.reason,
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
          // NP-FIX H1: the binder's invoice-validity gate compares the EARLIEST authenticated funds
          // observation with the checkout deadline, not the (possibly much later) retrieval of the
          // `finished` evidence. `detected_at` is written only by this transaction from an
          // authenticated retrieval that showed funds (our clock, never an IPN-body or provider
          // timestamp), so it is the first such observation; a first observation that is already
          // `finished` falls back to this retrieval time.
          const detected = await transaction.query<
            { detected_at: Date | null } & Record<string, unknown>
          >("SELECT detected_at FROM payments WHERE id=$1", [row.id]);
          const detectedAt = detected.rows[0]?.detected_at ?? null;
          const verifiedAt =
            detectedAt !== null && detectedAt.getTime() < input.retrievedAt.getTime()
              ? detectedAt
              : input.retrievedAt;
          const capability = paymentSettlementTransactionForDatabaseTransaction(transaction);
          await input.fulfill(
            capability,
            row.challenge_checkout_id,
            row.id,
            verifiedAt,
            invoiceView,
          );
        }
        if (status === "CONFIRMED") {
          // A confirmed receipt whose obligation is still DUE keeps a due recheck; otherwise none.
          await transaction.query(
            `UPDATE payments p
                SET next_reconciliation_at=CASE WHEN EXISTS (
                      SELECT 1 FROM billing_obligations o WHERE o.id=p.billing_obligation_id AND o.state='DUE'
                    ) THEN $2::timestamptz ELSE NULL END
              WHERE p.id=$1`,
            [row.id, pollAt],
          );
        }
        if (input.inbox !== undefined) {
          const completed = await transaction.query(
            `UPDATE payment_provider_inbox
                SET state='COMPLETED',payment_id=$4,completion=$5,completed_at=$6,
                    claim_id=NULL,claimed_at=NULL,consecutive_failures=0,last_error_code=NULL
              WHERE id=$1 AND claim_id=$2 AND claim_generation=$3 AND state='PROCESSING'`,
            [
              input.inbox.id,
              input.inbox.claimId,
              input.inbox.claimGeneration,
              row.id,
              `${decision.kind}:${status}`,
              input.appliedAt,
            ],
          );
          if (completed.rowCount !== 1) {
            throw commerceError(
              "PAYMENT_INBOX_CLAIM_LOST",
              "Inbox claim is no longer authoritative",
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
            providerStatus: input.evidence.status,
            fulfilled: shouldFulfill,
          },
        });
        return Object.freeze({
          paymentId: row.id,
          checkoutId: row.challenge_checkout_id,
          status,
          decision: decision.kind,
          reason: decision.reason,
          shouldFulfill,
        });
      },
      { maximumAttempts: 3 },
    );
  }

  async sweepPaymentLifecycle(
    input: LifecycleSweepInput,
  ): Promise<Readonly<{ createUnknown: number; expired: number }>> {
    // A claimed fingerprint with no invoice binding after the stale window is an unknown creation
    // outcome: it is never retried or recreated, only held visible for an operator.
    const unknown = await this.database.query(
      `UPDATE payments
          SET status='CREATE_UNKNOWN',provider_status='create_unknown',
              manual_review_reason='CREATE_OUTCOME_UNKNOWN',next_reconciliation_at=NULL,
              updated_at=$2,version=version+1
        WHERE provider=$1 AND status='CREATED' AND intent_fingerprint IS NOT NULL
          AND provider_reference IS NULL AND updated_at < $3`,
      [input.provider, input.now, input.staleCreatedBefore],
    );
    // Unpaid checkouts keep being watched past the deadline, then become visibly EXPIRED. Funds in
    // flight (DETECTED or CONFIRMING) are never expired by time: the provider resolves them.
    const expired = await this.database.query(
      `UPDATE payments
          SET status='EXPIRED',provider_status='expired',next_reconciliation_at=NULL,
              updated_at=$2,version=version+1
        WHERE provider=$1 AND status='AWAITING_PAYMENT' AND checkout_deadline_at IS NOT NULL
          AND checkout_deadline_at + make_interval(secs => $3::double precision) < $2`,
      [input.provider, input.now, input.lateWatchSeconds],
    );
    return Object.freeze({
      createUnknown: unknown.rowCount ?? 0,
      expired: expired.rowCount ?? 0,
    });
  }

  claimReconciliationBatch(
    input: ReconciliationClaimInput,
  ): Promise<readonly PaymentIntentRecord[]> {
    return withTransaction(this.database.pool, async (transaction) => {
      // Provider-filtered (retired PLISIO rows are never polled) and with no cumulative attempt
      // cap: a pending payment that is polled successfully a hundred times keeps being scheduled.
      const candidates = await transaction.query<{ id: string } & Record<string, unknown>>(
        `SELECT p.id
           FROM payments p
          WHERE p.provider=$4
            AND p.status IN ('AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED')
            AND p.next_reconciliation_at IS NOT NULL AND p.next_reconciliation_at <= $1
            AND (p.reconciliation_claim_id IS NULL OR p.reconciliation_claimed_at < $2)
          ORDER BY p.next_reconciliation_at,p.id
          FOR UPDATE OF p SKIP LOCKED
          LIMIT $3`,
        [input.now, input.claimExpiredBefore, input.batchSize, input.provider],
      );
      const ids = candidates.rows.map((row) => row.id);
      if (ids.length === 0) return Object.freeze([]);
      await transaction.query(
        `UPDATE payments SET reconciliation_claim_id=$2,reconciliation_claimed_at=$3
          WHERE id=ANY($1::uuid[])`,
        [ids, input.claimId, input.now],
      );
      const loaded = await transaction.query<PaymentRow>(
        `${PAYMENT_SELECT} WHERE p.id=ANY($1::uuid[]) ORDER BY p.next_reconciliation_at,p.id`,
        [ids],
      );
      return Object.freeze(loaded.rows.map(paymentRecord));
    });
  }

  recordReconciliationFailure(input: ReconciliationFailureInput): Promise<void> {
    return withTransaction(this.database.pool, async (transaction) => {
      // F3: a failure counts only here, consecutively; reaching the maximum escalates visibly.
      const updated = await transaction.query<
        { reconciliation_consecutive_failures: number; status: string } & Record<string, unknown>
      >(
        `UPDATE payments
            SET reconciliation_consecutive_failures=reconciliation_consecutive_failures+1,
                reconciliation_claim_id=NULL,reconciliation_claimed_at=NULL,
                last_provider_contact_at=$3,
                status=CASE WHEN reconciliation_consecutive_failures+1 >= $5
                              AND status IN ('AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED')
                            THEN 'MANUAL_REVIEW' ELSE status END,
                manual_review_reason=CASE WHEN reconciliation_consecutive_failures+1 >= $5
                              AND status IN ('AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED')
                            THEN '${RECONCILIATION_EXHAUSTED_REASON}' ELSE manual_review_reason END,
                next_reconciliation_at=CASE WHEN reconciliation_consecutive_failures+1 >= $5
                              AND status IN ('AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED')
                            THEN NULL ELSE $4::timestamptz END,
                updated_at=$3,version=version+1
          WHERE id=$1 AND provider=$6 AND reconciliation_claim_id=$2
          RETURNING reconciliation_consecutive_failures,status`,
        [
          input.paymentId,
          input.claimId,
          input.attemptedAt,
          input.retryAt,
          input.maximumConsecutiveFailures,
          input.provider,
        ],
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
         VALUES ($1,$2,$3,$4,'FAILED',NULL,$5,$6::jsonb,$7,$7)`,
        [
          randomUUID(),
          input.paymentId,
          input.provider,
          input.trigger,
          input.errorCode,
          JSON.stringify({
            consecutiveFailures: updated.rows[0]?.reconciliation_consecutive_failures ?? null,
            status: updated.rows[0]?.status ?? null,
          }),
          input.attemptedAt,
        ],
      );
    });
  }

  async recordReconciliationSuccess(input: ReconciliationSuccessInput): Promise<void> {
    // F3: a successful observation (pending or not) resets the failures and is counted separately;
    // it never counts against any cap. Terminal payments get no further due time.
    const updated = await this.database.query(
      `UPDATE payments
          SET reconciliation_consecutive_failures=0,
              reconciliation_success_count=reconciliation_success_count+1,
              last_reconciliation_success_at=$3,last_provider_contact_at=$3,
              reconciliation_claim_id=NULL,reconciliation_claimed_at=NULL,
              next_reconciliation_at=CASE
                WHEN status IN ('AWAITING_PAYMENT','DETECTED','CONFIRMING')
                  THEN $3::timestamptz + make_interval(secs => $4::double precision)
                WHEN status='CONFIRMED' AND next_reconciliation_at IS NOT NULL
                  THEN $3::timestamptz + make_interval(secs => $4::double precision)
                ELSE NULL END,
              updated_at=$3,version=version+1
        WHERE id=$1 AND provider=$5 AND reconciliation_claim_id=$2`,
      [input.paymentId, input.claimId, input.at, input.pendingPollSeconds, input.provider],
    );
    if (updated.rowCount !== 1) {
      throw commerceError(
        "PAYMENT_RECONCILIATION_CLAIM_LOST",
        "Payment claim is no longer authoritative",
      );
    }
  }

  private async upsertEvidence(
    transaction: DatabaseTransaction,
    payment: PaymentRow,
    input: ApplyProviderEvidenceInput,
  ): Promise<EvidenceRow> {
    const evidence = input.evidence;
    const priceAmount = USD(evidence.priceAmount, "price_amount");
    const payAmount = CRYPTO(evidence.payAmount, "pay_amount");
    const actuallyPaid = CRYPTO(evidence.actuallyPaid, "actually_paid");
    const outcomeAmount = CRYPTO(evidence.outcomeAmount, "outcome_amount");
    const paidFiat = USD(evidence.actuallyPaidAtFiat, "actually_paid_at_fiat");
    const existing = (
      await transaction.query<EvidenceRow>(
        `SELECT * FROM payment_provider_invoices
          WHERE provider=$1 AND provider_transaction_id=$2 FOR UPDATE`,
        [payment.provider, evidence.providerPaymentId],
      )
    ).rows[0];
    if (existing !== undefined && existing.payment_id !== payment.id) {
      // A provider payment belongs to exactly one local intent.
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "Provider payment is already bound to a different payment",
      );
    }
    if (
      existing !== undefined &&
      existing.provider_invoice_id !== null &&
      evidence.providerInvoiceId !== null &&
      existing.provider_invoice_id !== evidence.providerInvoiceId
    ) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "Provider payment invoice identity changed",
      );
    }
    const stale =
      existing !== undefined &&
      existing.provider_updated_at !== null &&
      evidence.updatedAt !== null &&
      evidence.updatedAt.getTime() < existing.provider_updated_at.getTime();
    if (existing !== undefined && stale) return existing;
    const metadata = JSON.stringify({
      expirationEstimateDate: evidence.expirationEstimateDate?.toISOString() ?? null,
    });
    const status = evidence.status.trim().toLowerCase();
    if (existing === undefined) {
      const inserted = await transaction.query<EvidenceRow>(
        `INSERT INTO payment_provider_invoices
           (id,payment_id,provider,provider_transaction_id,provider_order_id,parent_transaction_id,
            relationship,provider_status,source_amount,source_currency,crypto_amount,crypto_currency,
            received_amount,switch_id,safe_metadata,first_seen_at,last_seen_at,provider_invoice_id,
            network,required_crypto_amount_first_seen,required_crypto_amount_latest,outcome_amount,
            outcome_currency,actually_paid_fiat,origin_type,provider_created_at,provider_updated_at,
            provider_expiry_estimate_at,evidence_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NULL,$14::jsonb,$15,$15,$16,$17,$11,$11,
                 $18,$19,$20,$21,$22,$23,$24,$25)
         RETURNING *`,
        [
          randomUUID(),
          payment.id,
          payment.provider,
          evidence.providerPaymentId,
          evidence.orderId,
          evidence.parentPaymentId,
          evidence.parentPaymentId === null ? "ROOT" : "CHILD",
          status,
          priceAmount,
          evidence.priceCurrency.trim().toLowerCase(),
          payAmount,
          evidence.payCurrency.trim().toLowerCase(),
          actuallyPaid,
          metadata,
          input.appliedAt,
          evidence.providerInvoiceId,
          evidence.network,
          outcomeAmount,
          evidence.outcomeCurrency,
          paidFiat,
          evidence.originType,
          evidence.createdAt,
          evidence.updatedAt,
          evidence.expirationEstimateDate,
          evidence.evidenceHash,
        ],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new Error("PAYMENT_EVIDENCE_INSERT_LOST");
      return row;
    }
    const updated = await transaction.query<EvidenceRow>(
      `UPDATE payment_provider_invoices
          SET provider_status=$3,source_amount=$4,source_currency=$5,crypto_amount=$6,
              crypto_currency=$7,received_amount=$8,safe_metadata=safe_metadata || $9::jsonb,
              last_seen_at=$10,network=COALESCE($11,network),
              required_crypto_amount_first_seen=COALESCE(required_crypto_amount_first_seen,$6),
              required_crypto_amount_latest=$6,outcome_amount=$12,outcome_currency=$13,
              actually_paid_fiat=$14,origin_type=COALESCE($15,origin_type),
              provider_created_at=COALESCE(provider_created_at,$16),provider_updated_at=$17,
              provider_expiry_estimate_at=COALESCE($18,provider_expiry_estimate_at),evidence_hash=$19,
              parent_transaction_id=COALESCE(parent_transaction_id,$20),
              provider_invoice_id=COALESCE(provider_invoice_id,$22)
        WHERE provider=$1 AND provider_transaction_id=$2 AND payment_id=$21
        RETURNING *`,
      [
        payment.provider,
        evidence.providerPaymentId,
        status,
        priceAmount,
        evidence.priceCurrency.trim().toLowerCase(),
        payAmount,
        evidence.payCurrency.trim().toLowerCase(),
        actuallyPaid,
        metadata,
        input.appliedAt,
        evidence.network,
        outcomeAmount,
        evidence.outcomeCurrency,
        paidFiat,
        evidence.originType,
        evidence.createdAt,
        evidence.updatedAt,
        evidence.expirationEstimateDate,
        evidence.evidenceHash,
        evidence.parentPaymentId,
        payment.id,
        evidence.providerInvoiceId,
      ],
    );
    const row = updated.rows[0];
    if (row === undefined) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "Provider payment is already bound to a different payment",
      );
    }
    return row;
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
          WHERE public_payment_id=$1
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
}
