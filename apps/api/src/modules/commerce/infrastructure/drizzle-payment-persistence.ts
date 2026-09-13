import { randomUUID } from "node:crypto";
import type { JsonObject } from "@propfirm/contracts/api";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import type {
  AdminPaymentReviewPersistencePort,
  AppliedPaymentEvent,
  ApplyPaymentEventInput,
  BindPaymentInvoiceInput,
  PaymentDeliveryInput,
  PaymentDeliveryRecord,
  PaymentIntentRecord,
  PaymentPersistencePort,
  PaymentReviewContext,
  PaymentReviewDecision,
  PaymentReviewDecisionInput,
  PaymentReviewDecisionRecord,
  PaymentReviewDecisionResult,
  PaymentReviewDetail,
  PaymentReviewEvent,
  PaymentReviewOrder,
  PaymentReviewPage,
  PaymentReviewSummary,
  ReservePaymentIntentInput,
  ReservedPaymentIntent,
} from "../application/index.js";
import {
  commerceError,
  nextPaymentStatus,
  nextPaymentStatusWithEvidence,
} from "../domain/index.js";

interface CheckoutRow extends Record<string, unknown> {
  readonly id: string;
  readonly public_checkout_id: string;
  readonly user_id: string;
  readonly total_final_amount: string;
  readonly currency: string;
  readonly status: string;
}

interface PaymentRow extends Record<string, unknown> {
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
}

interface EventRow extends Record<string, unknown> {
  readonly id: string;
  readonly payment_id: string | null;
  readonly provider_event_id: string;
  readonly normalized_status: string;
  readonly payload_hash: string;
  readonly safe_metadata: JsonObject;
  readonly processed_at: Date | null;
}

interface PaymentReviewRow extends Record<string, unknown> {
  readonly internal_payment_id: string;
  readonly public_payment_id: string;
  readonly internal_checkout_id: string;
  readonly public_checkout_id: string;
  readonly user_id: string;
  readonly total_final_amount: string;
  readonly currency: string;
  readonly checkout_status: string;
  readonly asset: string;
  readonly network: string | null;
  readonly expected_asset_quantity: string | null;
  readonly received_asset_quantity: string | null;
  readonly status: string;
  readonly provider: string;
  readonly provider_reference: string | null;
  readonly provider_status: string | null;
  readonly provider_payment_method_id: string | null;
  readonly mismatch_reason: string | null;
  readonly created_at: Date;
  readonly updated_at: Date;
}

interface PaymentReviewDecisionRow extends Record<string, unknown> {
  readonly decision: string;
  readonly admin_id: string;
  readonly reason: string;
  readonly expected_asset_quantity: string | null;
  readonly received_asset_quantity: string | null;
  readonly asset: string;
  readonly network: string | null;
  readonly created_at: Date;
}

interface PaymentReviewEventRow extends Record<string, unknown> {
  readonly provider_event_id: string;
  readonly normalized_status: string;
  readonly safe_metadata: JsonObject;
  readonly received_at: Date;
  readonly processed_at: Date | null;
}

interface PaymentReviewOrderRow extends Record<string, unknown> {
  readonly public_order_id: string;
  readonly status: string;
  readonly final_amount: string;
  readonly currency: string;
}

const PAYMENT_SELECT = `
SELECT p.id,p.public_payment_id,p.challenge_checkout_id,p.user_id,p.asset,p.network,p.status,
       p.provider,p.provider_reference,p.provider_status,p.provider_metadata,p.expires_at,
       c.public_checkout_id,c.total_final_amount,c.currency
  FROM payments p
  JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id`;

const PAYMENT_REVIEW_SELECT = `
SELECT p.id AS internal_payment_id,p.public_payment_id,
       p.challenge_checkout_id AS internal_checkout_id,c.public_checkout_id,p.user_id,
       c.total_final_amount,c.currency,c.status AS checkout_status,p.asset,p.network,p.expected_asset_quantity,
       p.received_asset_quantity,p.status,p.provider,p.provider_reference,p.provider_status,
       p.provider_metadata->>'paymentMethodId' AS provider_payment_method_id,
       p.provider_metadata->>'mismatchReason' AS mismatch_reason,p.created_at,p.updated_at
  FROM payments p
  JOIN challenge_checkouts c ON c.id=p.challenge_checkout_id
 WHERE p.purpose='CHALLENGE_PURCHASE'`;

function stringMetadata(metadata: JsonObject, field: string): string | null {
  const value = metadata[field];
  return typeof value === "string" ? value : null;
}

function booleanMetadata(metadata: JsonObject, field: string): boolean | null {
  const value = metadata[field];
  return typeof value === "boolean" ? value : null;
}

function paymentAsset(value: string): "BTC" | "USDT" {
  if (value !== "BTC" && value !== "USDT") {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment asset is invalid");
  }
  return value;
}

function paymentNetwork(
  value: string | null,
): "BITCOIN_MAINNET" | "TRON_TRC20" | "POLYGON_POS" | "BSC_BEP20" {
  if (
    value !== "BITCOIN_MAINNET" &&
    value !== "TRON_TRC20" &&
    value !== "POLYGON_POS" &&
    value !== "BSC_BEP20"
  ) {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment network is invalid");
  }
  return value;
}

function reviewSummary(row: PaymentReviewRow): PaymentReviewSummary {
  return Object.freeze({
    paymentId: row.public_payment_id,
    checkoutId: row.public_checkout_id,
    userId: row.user_id,
    asset: paymentAsset(row.asset),
    network: paymentNetwork(row.network),
    expectedAssetQuantity: row.expected_asset_quantity,
    receivedAssetQuantity: row.received_asset_quantity,
    providerStatus: row.provider_status,
    mismatchReason: row.mismatch_reason,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function reviewDecision(
  row: PaymentReviewDecisionRow | undefined,
): PaymentReviewDecisionRecord | null {
  if (row === undefined) return null;
  if (row.decision !== "APPROVED" && row.decision !== "REJECTED") {
    throw commerceError("PAYMENT_REVIEW_STATE_CONFLICT", "Payment review decision is invalid");
  }
  return Object.freeze({
    decision: row.decision,
    adminId: row.admin_id,
    reason: row.reason,
    expectedAssetQuantity: row.expected_asset_quantity,
    receivedAssetQuantity: row.received_asset_quantity,
    asset: paymentAsset(row.asset),
    network: row.network === null ? null : paymentNetwork(row.network),
    createdAt: row.created_at.toISOString(),
  });
}

function reviewOrder(row: PaymentReviewOrderRow): PaymentReviewOrder {
  if (row.currency !== "USD") {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment review order currency is invalid");
  }
  return Object.freeze({
    orderId: row.public_order_id,
    status: row.status,
    finalAmount: row.final_amount,
    currency: "USD" as const,
  });
}

function reviewEvent(row: PaymentReviewEventRow): PaymentReviewEvent {
  return Object.freeze({
    providerEventId: row.provider_event_id,
    eventType: stringMetadata(row.safe_metadata, "eventType"),
    normalizedStatus: row.normalized_status,
    invoiceId: stringMetadata(row.safe_metadata, "invoiceId"),
    originalDeliveryId: stringMetadata(row.safe_metadata, "originalDeliveryId"),
    isRedelivery: booleanMetadata(row.safe_metadata, "isRedelivery"),
    manuallyMarked: booleanMetadata(row.safe_metadata, "manuallyMarked"),
    overPaid: booleanMetadata(row.safe_metadata, "overPaid"),
    receivedAt: row.received_at.toISOString(),
    processedAt: row.processed_at?.toISOString() ?? null,
  });
}

function paymentRecord(row: PaymentRow): PaymentIntentRecord {
  if (row.provider !== "BTCPAY_SERVER") {
    throw commerceError("PAYMENT_PROVIDER_INVALID", "Payment provider is invalid");
  }
  if (row.asset !== "BTC" && row.asset !== "USDT") {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment asset is invalid");
  }
  if (
    row.network !== "BITCOIN_MAINNET" &&
    row.network !== "TRON_TRC20" &&
    row.network !== "POLYGON_POS" &&
    row.network !== "BSC_BEP20"
  ) {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment network is invalid");
  }
  const providerPaymentMethodId = stringMetadata(row.provider_metadata, "paymentMethodId");
  if (providerPaymentMethodId === null) {
    throw commerceError("PAYMENT_STATE_INVALID", "Payment method binding is missing");
  }
  return Object.freeze({
    id: row.id,
    publicPaymentId: row.public_payment_id,
    publicCheckoutId: row.public_checkout_id,
    checkoutId: row.challenge_checkout_id,
    userId: row.user_id,
    expectedUsdAmount: row.total_final_amount,
    currency: row.currency,
    asset: row.asset,
    network: row.network,
    status: row.status,
    providerReference: row.provider_reference,
    providerStatus: row.provider_status,
    providerPaymentMethodId,
    checkoutLink: stringMetadata(row.provider_metadata, "checkoutLink"),
    expiresAt: row.expires_at,
  });
}

async function loadPayment(
  transaction: DatabaseTransaction,
  paymentId: string,
  lock: boolean,
): Promise<PaymentRow> {
  const result = await transaction.query<PaymentRow>(
    `${PAYMENT_SELECT} WHERE p.id=$1${lock ? " FOR UPDATE OF p,c" : ""}`,
    [paymentId],
  );
  const row = result.rows[0];
  if (row === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
  return row;
}

function eventMetadata(input: PaymentDeliveryInput): JsonObject {
  return {
    eventType: input.eventType,
    invoiceId: input.invoiceId,
    originalDeliveryId: input.originalDeliveryId,
    isRedelivery: input.isRedelivery,
    manuallyMarked: input.manuallyMarked,
    overPaid: input.overPaid,
  };
}

export class DrizzlePaymentPersistence
  implements PaymentPersistencePort, AdminPaymentReviewPersistencePort
{
  constructor(private readonly database: DatabaseClient) {}

  reservePaymentIntent(input: ReservePaymentIntentInput): Promise<ReservedPaymentIntent> {
    return withTransaction(this.database.pool, async (transaction) => {
      const checkoutResult = await transaction.query<CheckoutRow>(
        `SELECT id,public_checkout_id,user_id,total_final_amount,currency,status
           FROM challenge_checkouts
          WHERE public_checkout_id=$1 AND user_id=$2
          FOR UPDATE`,
        [input.publicCheckoutId, input.userId],
      );
      const checkout = checkoutResult.rows[0];
      if (checkout === undefined) {
        throw commerceError("CHALLENGE_CHECKOUT_NOT_FOUND", "ChallengeCheckout was not found");
      }
      const prior = await transaction.query<PaymentRow>(
        `${PAYMENT_SELECT} WHERE p.challenge_checkout_id=$1 AND p.purpose='CHALLENGE_PURCHASE' FOR UPDATE OF p,c`,
        [checkout.id],
      );
      const existing = prior.rows[0];
      if (existing !== undefined) {
        const payment = paymentRecord(existing);
        if (
          payment.userId !== input.userId ||
          payment.asset !== input.asset ||
          payment.network !== input.network ||
          payment.providerPaymentMethodId !== input.providerPaymentMethodId
        ) {
          throw commerceError(
            "PAYMENT_SELECTION_CONFLICT",
            "Checkout already has a different payment selection",
          );
        }
        return Object.freeze({ created: false, payment });
      }
      if (checkout.total_final_amount === "0.00000000") {
        throw commerceError(
          "CHALLENGE_CHECKOUT_NOT_PAYABLE",
          "Zero-dollar checkout is not payable",
        );
      }
      if (checkout.status !== "AWAITING_PAYMENT" || checkout.currency !== "USD") {
        throw commerceError(
          "CHALLENGE_CHECKOUT_STATE_INVALID",
          "ChallengeCheckout is not awaiting payment",
        );
      }
      const inserted = await transaction.query(
        `INSERT INTO payments
           (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,
            network,status,provider,provider_metadata,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,$6,$7,'CREATED','BTCPAY_SERVER',$8::jsonb,$9,$9,0)
         ON CONFLICT DO NOTHING`,
        [
          input.id,
          input.publicPaymentId,
          input.idempotencyKey,
          input.userId,
          checkout.id,
          input.asset,
          input.network,
          JSON.stringify({ paymentMethodId: input.providerPaymentMethodId }),
          input.createdAt,
        ],
      );
      const loaded = await transaction.query<PaymentRow>(
        `${PAYMENT_SELECT} WHERE p.challenge_checkout_id=$1 AND p.purpose='CHALLENGE_PURCHASE' FOR UPDATE OF p,c`,
        [checkout.id],
      );
      const row = loaded.rows[0];
      if (row === undefined) {
        throw commerceError("IDEMPOTENCY_CONFLICT", "Payment idempotency key is already in use");
      }
      const payment = paymentRecord(row);
      if (
        payment.userId !== input.userId ||
        payment.asset !== input.asset ||
        payment.network !== input.network ||
        payment.providerPaymentMethodId !== input.providerPaymentMethodId
      ) {
        throw commerceError(
          "PAYMENT_SELECTION_CONFLICT",
          "Checkout already has a different payment selection",
        );
      }
      return Object.freeze({ created: inserted.rowCount === 1, payment });
    });
  }

  bindPaymentInvoice(input: BindPaymentInvoiceInput): Promise<PaymentIntentRecord> {
    return withTransaction(this.database.pool, async (transaction) => {
      const row = await loadPayment(transaction, input.paymentId, true);
      if (row.provider_reference !== null && row.provider_reference !== input.invoice.id) {
        throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "Payment invoice differs");
      }
      if (
        row.public_payment_id !== input.invoice.orderId ||
        row.total_final_amount !== input.invoice.amount ||
        row.currency !== input.invoice.currency
      ) {
        throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "Payment invoice differs");
      }
      const status = nextPaymentStatus(row.status, "AWAITING_PAYMENT");
      await transaction.query(
        `UPDATE payments
            SET provider_reference=$2,provider_status=$3,status=$4,expires_at=$5,
                provider_metadata=provider_metadata || $6::jsonb,updated_at=$7,version=version+1
          WHERE id=$1`,
        [
          input.paymentId,
          input.invoice.id,
          input.invoice.status,
          status,
          input.invoice.expiresAt,
          JSON.stringify({
            paymentMethodId: input.providerPaymentMethodId,
            checkoutLink: input.invoice.checkoutLink,
            invoiceOrderId: input.invoice.orderId,
          }),
          input.boundAt,
        ],
      );
      return paymentRecord(await loadPayment(transaction, input.paymentId, false));
    });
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

  async findPaymentForInvoice(
    providerReference: string,
    orderId: string,
  ): Promise<PaymentIntentRecord | null> {
    const result = await this.database.query<PaymentRow>(
      `${PAYMENT_SELECT}
        WHERE p.provider='BTCPAY_SERVER'
          AND p.purpose='CHALLENGE_PURCHASE'
          AND (p.provider_reference=$1 OR p.public_payment_id=$2)`,
      [providerReference, orderId],
    );
    if (result.rows.length > 1) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "BTCPay invoice correlations disagree",
      );
    }
    const row = result.rows[0];
    return row === undefined ? null : paymentRecord(row);
  }

  async listPaymentReviews(limit: number, offset: number): Promise<PaymentReviewPage> {
    const result = await this.database.query<PaymentReviewRow>(
      `${PAYMENT_REVIEW_SELECT}
         AND p.status='MISMATCH_REVIEW'
       ORDER BY p.created_at ASC,p.id ASC
       LIMIT $1 OFFSET $2`,
      [limit + 1, offset],
    );
    const hasMore = result.rows.length > limit;
    return Object.freeze({
      items: Object.freeze(result.rows.slice(0, limit).map(reviewSummary)),
      pagination: Object.freeze({ limit, offset, hasMore }),
    });
  }

  async getPaymentReviewDetail(publicPaymentId: string): Promise<PaymentReviewDetail> {
    return withTransaction(this.database.pool, async (transaction) => {
      const paymentResult = await transaction.query<PaymentReviewRow>(
        `${PAYMENT_REVIEW_SELECT} AND p.public_payment_id=$1 FOR SHARE OF p,c`,
        [publicPaymentId],
      );
      const row = paymentResult.rows[0];
      if (row === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
      const eventResult = await transaction.query<PaymentReviewEventRow>(
        `SELECT provider_event_id,normalized_status,safe_metadata,received_at,processed_at
           FROM payment_events
          WHERE payment_id=$1
          ORDER BY received_at ASC,id ASC
          LIMIT 100`,
        [row.internal_payment_id],
      );
      const decisionResult = await transaction.query<PaymentReviewDecisionRow>(
        `SELECT decision,admin_id,reason,expected_asset_quantity,received_asset_quantity,
                asset,network,created_at
           FROM payment_mismatch_reviews
          WHERE payment_id=$1
          ORDER BY created_at ASC,id ASC
          LIMIT 2`,
        [row.internal_payment_id],
      );
      const orderResult = await transaction.query<PaymentReviewOrderRow>(
        `SELECT public_order_id,status,final_amount,currency
             FROM challenge_orders
            WHERE checkout_id=$1
            ORDER BY created_at ASC,id ASC`,
        [row.internal_checkout_id],
      );
      if (decisionResult.rows.length > 1) {
        throw commerceError(
          "PAYMENT_REVIEW_STATE_CONFLICT",
          "Payment has conflicting durable review decisions",
        );
      }
      const decision = reviewDecision(decisionResult.rows[0]);
      if (row.status !== "MISMATCH_REVIEW" && decision === null) {
        throw commerceError("PAYMENT_REVIEW_NOT_FOUND", "Payment has no mismatch review");
      }
      if (row.provider !== "BTCPAY_SERVER" || row.currency !== "USD") {
        throw commerceError("PAYMENT_STATE_INVALID", "Payment review authority is invalid");
      }
      return Object.freeze({
        ...reviewSummary(row),
        provider: "BTCPAY_SERVER" as const,
        providerReference: row.provider_reference,
        expectedUsdAmount: row.total_final_amount,
        currency: "USD" as const,
        checkoutStatus: row.checkout_status,
        orders: Object.freeze(orderResult.rows.map(reviewOrder)),
        events: Object.freeze(eventResult.rows.map(reviewEvent)),
        decision,
      });
    });
  }

  async getPaymentReviewContext(publicPaymentId: string): Promise<PaymentReviewContext> {
    return withTransaction(this.database.pool, async (transaction) => {
      const paymentResult = await transaction.query<PaymentReviewRow>(
        `${PAYMENT_REVIEW_SELECT} AND p.public_payment_id=$1 FOR SHARE OF p,c`,
        [publicPaymentId],
      );
      const row = paymentResult.rows[0];
      if (row === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
      const decisions = await transaction.query<PaymentReviewDecisionRow>(
        `SELECT decision,admin_id,reason,expected_asset_quantity,received_asset_quantity,
              asset,network,created_at
         FROM payment_mismatch_reviews
        WHERE payment_id=$1
        ORDER BY created_at ASC,id ASC
        LIMIT 2`,
        [row.internal_payment_id],
      );
      if (decisions.rows.length > 1) {
        throw commerceError(
          "PAYMENT_REVIEW_STATE_CONFLICT",
          "Payment has conflicting durable review decisions",
        );
      }
      if (
        row.provider !== "BTCPAY_SERVER" ||
        row.currency !== "USD" ||
        row.provider_payment_method_id === null
      ) {
        throw commerceError("PAYMENT_STATE_INVALID", "Payment review authority is invalid");
      }
      return Object.freeze({
        id: row.internal_payment_id,
        publicPaymentId: row.public_payment_id,
        checkoutId: row.internal_checkout_id,
        publicCheckoutId: row.public_checkout_id,
        userId: row.user_id,
        expectedUsdAmount: row.total_final_amount,
        currency: "USD" as const,
        asset: paymentAsset(row.asset),
        network: paymentNetwork(row.network),
        status: row.status,
        provider: "BTCPAY_SERVER" as const,
        providerReference: row.provider_reference,
        providerStatus: row.provider_status,
        providerPaymentMethodId: row.provider_payment_method_id,
        mismatchReason: row.mismatch_reason,
        expectedAssetQuantity: row.expected_asset_quantity,
        receivedAssetQuantity: row.received_asset_quantity,
        decision: reviewDecision(decisions.rows[0]),
      });
    });
  }

  approvePaymentReview(input: PaymentReviewDecisionInput): Promise<PaymentReviewDecisionResult> {
    return this.decidePaymentReview(input, "APPROVED");
  }

  rejectPaymentReview(input: PaymentReviewDecisionInput): Promise<PaymentReviewDecisionResult> {
    return this.decidePaymentReview(input, "REJECTED");
  }

  recordDelivery(input: PaymentDeliveryInput): Promise<PaymentDeliveryRecord> {
    return withTransaction(this.database.pool, async (transaction) => {
      const id = randomUUID();
      await transaction.query(
        `INSERT INTO payment_events
           (id,payment_id,provider,provider_event_id,normalized_status,payload_hash,safe_metadata,received_at,processed_at)
         VALUES ($1,NULL,'BTCPAY_SERVER',$2,$3,$4,$5::jsonb,$6,NULL)
         ON CONFLICT (provider,provider_event_id) DO NOTHING`,
        [
          id,
          input.deliveryId,
          input.normalizedStatus,
          input.payloadHash,
          JSON.stringify(eventMetadata(input)),
          input.receivedAt,
        ],
      );
      const result = await transaction.query<EventRow>(
        `SELECT id,payment_id,provider_event_id,normalized_status,payload_hash,safe_metadata,processed_at
           FROM payment_events
          WHERE provider='BTCPAY_SERVER' AND provider_event_id=$1
          FOR UPDATE`,
        [input.deliveryId],
      );
      const row = result.rows[0];
      if (row === undefined)
        throw commerceError("PAYMENT_EVENT_INVALID", "Payment event is missing");
      if (
        row.payload_hash !== input.payloadHash ||
        stringMetadata(row.safe_metadata, "eventType") !== input.eventType ||
        stringMetadata(row.safe_metadata, "invoiceId") !== input.invoiceId
      ) {
        throw commerceError("PAYMENT_EVENT_CONFLICT", "Payment event delivery identity conflicts");
      }
      return Object.freeze({ id: row.id, processed: row.processed_at !== null });
    });
  }

  applyPaymentEvent(input: ApplyPaymentEventInput): Promise<AppliedPaymentEvent> {
    return withTransaction(this.database.pool, async (transaction) => {
      const eventResult = await transaction.query<EventRow>(
        `SELECT id,payment_id,provider_event_id,normalized_status,payload_hash,safe_metadata,processed_at
           FROM payment_events WHERE id=$1 FOR UPDATE`,
        [input.eventId],
      );
      const event = eventResult.rows[0];
      if (event === undefined)
        throw commerceError("PAYMENT_EVENT_INVALID", "Payment event is missing");
      const row = await loadPayment(transaction, input.paymentId, true);
      if (event.payment_id !== null && event.payment_id !== row.id) {
        throw commerceError("PAYMENT_EVENT_CONFLICT", "Payment event is linked elsewhere");
      }
      if (event.processed_at !== null) {
        return Object.freeze({
          paymentId: row.id,
          checkoutId: row.challenge_checkout_id,
          status: row.status,
          shouldFulfill: false,
          alreadyProcessed: true,
        });
      }
      if (row.provider_reference !== null && row.provider_reference !== input.invoice.id) {
        throw commerceError("PAYMENT_PROVIDER_BINDING_MISMATCH", "Payment invoice differs");
      }
      if (input.targetStatus === "CONFIRMED") {
        if (
          row.public_payment_id !== input.invoice.orderId ||
          row.total_final_amount !== input.invoice.amount ||
          row.currency !== input.invoice.currency ||
          input.invoice.status !== "Settled" ||
          input.invoice.manuallyMarked === true ||
          input.invoice.additionalStatus === "PaidOver" ||
          (input.invoice.additionalStatus !== null && input.invoice.additionalStatus !== "None") ||
          input.manuallyMarked !== false ||
          input.overPaid !== false ||
          input.providerPaymentMethodId !== stringMetadata(row.provider_metadata, "paymentMethodId")
        ) {
          throw commerceError(
            "PAYMENT_SETTLEMENT_NOT_AUTHORITATIVE",
            "Payment cannot be authoritatively confirmed",
          );
        }
      }
      if (input.authoritativeLateSettlement) {
        if (
          row.status !== "EXPIRED" ||
          input.targetStatus !== "MISMATCH_REVIEW" ||
          input.mismatchReason !== "LATE_PAYMENT" ||
          input.invoice.status !== "Settled" ||
          input.providerPaymentMethodId === null ||
          input.expectedAssetQuantity === null ||
          input.receivedAssetQuantity === null ||
          !decimalFromString(input.receivedAssetQuantity).greaterThan(0)
        ) {
          throw commerceError(
            "PAYMENT_LATE_SETTLEMENT_INVALID",
            "Late payment evidence is not authoritative",
          );
        }
      }
      const status = nextPaymentStatusWithEvidence(
        row.status,
        input.targetStatus,
        input.authoritativeLateSettlement === true,
      );
      const safeProviderMetadata: JsonObject = {
        invoiceOrderId: input.invoice.orderId,
        checkoutLink: input.invoice.checkoutLink,
        webhookManuallyMarked: input.manuallyMarked ?? null,
        webhookOverPaid: input.overPaid ?? null,
        invoiceAdditionalStatus: input.invoice.additionalStatus,
        ...(input.providerPaymentMethodId === null
          ? {}
          : { actualPaymentMethodId: input.providerPaymentMethodId }),
        ...(input.mismatchReason === null ? {} : { mismatchReason: input.mismatchReason }),
      };
      await transaction.query(
        `UPDATE payments
            SET provider_reference=COALESCE(provider_reference,$2),provider_status=$3,status=$4,
                expected_asset_quantity=COALESCE($5,expected_asset_quantity),
                received_asset_quantity=COALESCE($6,received_asset_quantity),expires_at=COALESCE($7,expires_at),
                detected_at=CASE WHEN $4 IN ('DETECTED','CONFIRMING','CONFIRMED') THEN COALESCE(detected_at,$8) ELSE detected_at END,
                confirmed_at=CASE WHEN $4='CONFIRMED' THEN COALESCE(confirmed_at,$8) ELSE confirmed_at END,
                reconciled_at=$8,provider_metadata=provider_metadata || $9::jsonb,
                updated_at=$8,version=version+1
          WHERE id=$1`,
        [
          row.id,
          input.invoice.id,
          input.invoice.status,
          status,
          input.expectedAssetQuantity,
          input.receivedAssetQuantity,
          input.invoice.expiresAt,
          input.appliedAt,
          JSON.stringify(safeProviderMetadata),
        ],
      );
      const shouldFulfill = status === "CONFIRMED";
      await transaction.query(
        `UPDATE payment_events
            SET payment_id=$2,normalized_status=$3,
                processed_at=CASE WHEN $4::boolean THEN NULL::timestamptz ELSE $5::timestamptz END
          WHERE id=$1`,
        [input.eventId, row.id, status, shouldFulfill, input.appliedAt],
      );
      if (row.status === "EXPIRED" && status === "MISMATCH_REVIEW") {
        await transaction.query(
          `INSERT INTO security_events
             (id,principal_type,principal_id,event_type,success,metadata,created_at)
           VALUES ($1,'TRADER',$2,'PAYMENT_LATE_MOVED_TO_REVIEW',true,$3::jsonb,$4)`,
          [
            randomUUID(),
            row.user_id,
            JSON.stringify({
              paymentId: row.public_payment_id,
              oldStatus: "EXPIRED",
              newStatus: "MISMATCH_REVIEW",
              reason: "LATE_PAYMENT",
              providerEventId: event.provider_event_id,
            }),
            input.appliedAt,
          ],
        );
      }
      return Object.freeze({
        paymentId: row.id,
        checkoutId: row.challenge_checkout_id,
        status,
        shouldFulfill,
        alreadyProcessed: false,
      });
    });
  }

  async markDeliveryProcessed(eventId: string, processedAt: Date): Promise<void> {
    const result = await this.database.query(
      "UPDATE payment_events SET processed_at=COALESCE(processed_at,$2) WHERE id=$1 AND payment_id IS NOT NULL",
      [eventId, processedAt],
    );
    if (result.rowCount !== 1) {
      throw commerceError("PAYMENT_EVENT_INVALID", "Payment event cannot be completed");
    }
  }

  async markUnknownDeliveryProcessed(eventId: string, processedAt: Date): Promise<void> {
    const result = await this.database.query(
      "UPDATE payment_events SET processed_at=COALESCE(processed_at,$2) WHERE id=$1 AND payment_id IS NULL",
      [eventId, processedAt],
    );
    if (result.rowCount !== 1) {
      throw commerceError("PAYMENT_EVENT_INVALID", "Unknown payment event cannot be completed");
    }
  }

  private decidePaymentReview(
    input: PaymentReviewDecisionInput,
    decision: PaymentReviewDecision,
  ): Promise<PaymentReviewDecisionResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      if (
        decision === "APPROVED" &&
        (input.providerReference === null ||
          input.providerOrderId === null ||
          input.providerAmount === null ||
          input.providerCurrency === null ||
          input.providerStatus === null ||
          input.providerPaymentMethodId === null ||
          input.expectedAssetQuantity === null ||
          input.receivedAssetQuantity === null ||
          !decimalFromString(input.receivedAssetQuantity).greaterThan(0))
      ) {
        throw commerceError(
          "PAYMENT_REVIEW_FUNDS_UNPROVEN",
          "Approval requires authoritative financial evidence",
        );
      }
      const authorized = await transaction.query(
        `SELECT id FROM admin_identities
          WHERE id=$1 AND role='SUPER_ADMIN' AND status='ACTIVE'
          FOR SHARE`,
        [input.adminId],
      );
      if (authorized.rowCount !== 1) {
        throw commerceError(
          "PAYMENT_REVIEW_PERMISSION_DENIED",
          "Active SUPER_ADMIN authority is required",
        );
      }
      const paymentResult = await transaction.query<PaymentReviewRow>(
        `${PAYMENT_REVIEW_SELECT}
           AND p.id=$1 AND p.public_payment_id=$2
          FOR UPDATE OF p,c`,
        [input.paymentId, input.publicPaymentId],
      );
      const payment = paymentResult.rows[0];
      if (payment === undefined) throw commerceError("PAYMENT_NOT_FOUND", "Payment was not found");
      const decisions = await transaction.query<PaymentReviewDecisionRow>(
        `SELECT decision,admin_id,reason,expected_asset_quantity,received_asset_quantity,
                asset,network,created_at
           FROM payment_mismatch_reviews
          WHERE payment_id=$1
          ORDER BY created_at ASC,id ASC
          FOR UPDATE`,
        [payment.internal_payment_id],
      );
      if (decisions.rows.length > 1) {
        throw commerceError(
          "PAYMENT_REVIEW_STATE_CONFLICT",
          "Payment has conflicting durable review decisions",
        );
      }
      const existing = reviewDecision(decisions.rows[0]);
      const expectedStatus = decision === "APPROVED" ? "CONFIRMED" : "FAILED";
      if (existing !== null) {
        if (existing.decision !== decision) {
          throw commerceError(
            existing.decision === "APPROVED"
              ? "PAYMENT_REVIEW_ALREADY_APPROVED"
              : "PAYMENT_REVIEW_ALREADY_REJECTED",
            `Payment review was already ${existing.decision.toLowerCase()}`,
          );
        }
        if (payment.status !== expectedStatus) {
          throw commerceError(
            "PAYMENT_REVIEW_STATE_CONFLICT",
            "Durable payment and review decision are inconsistent",
          );
        }
        return Object.freeze({
          paymentId: payment.public_payment_id,
          checkoutId: payment.public_checkout_id,
          internalPaymentId: payment.internal_payment_id,
          internalCheckoutId: payment.internal_checkout_id,
          status: expectedStatus,
          decision,
          reason: existing.reason,
          decidedAt: existing.createdAt,
          replayed: true,
        });
      }
      if (payment.status !== "MISMATCH_REVIEW") {
        throw commerceError("PAYMENT_REVIEW_NOT_PENDING", "Payment is not pending mismatch review");
      }
      if (
        payment.provider !== "BTCPAY_SERVER" ||
        payment.provider_reference !== input.providerReference ||
        payment.internal_checkout_id !== input.checkoutId ||
        (decision === "APPROVED" && payment.public_payment_id !== input.providerOrderId) ||
        (decision === "APPROVED" && payment.total_final_amount !== input.providerAmount) ||
        (decision === "APPROVED" && payment.currency !== input.providerCurrency) ||
        payment.mismatch_reason !== input.reviewMismatchReason ||
        payment.provider_payment_method_id !== input.selectedPaymentMethodId
      ) {
        throw commerceError(
          "PAYMENT_PROVIDER_BINDING_MISMATCH",
          "Payment provider binding changed before review decision",
        );
      }
      await transaction.query(
        `INSERT INTO payment_mismatch_reviews
           (id,payment_id,admin_id,decision,reason,expected_asset_quantity,
            received_asset_quantity,asset,network,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          randomUUID(),
          payment.internal_payment_id,
          input.adminId,
          decision,
          input.reason,
          input.expectedAssetQuantity,
          input.receivedAssetQuantity,
          input.asset,
          input.network,
          input.decidedAt,
        ],
      );
      const updated = await transaction.query(
        `UPDATE payments
            SET status=$2,provider_status=$3,
                expected_asset_quantity=$4,received_asset_quantity=$5,
                confirmed_at=CASE WHEN $2='CONFIRMED' THEN COALESCE(confirmed_at,$6) ELSE confirmed_at END,
                reconciled_at=$6,updated_at=$6,version=version+1,
                provider_metadata=provider_metadata || $7::jsonb
          WHERE id=$1 AND status='MISMATCH_REVIEW'`,
        [
          payment.internal_payment_id,
          expectedStatus,
          input.providerStatus,
          input.expectedAssetQuantity,
          input.receivedAssetQuantity,
          input.decidedAt,
          JSON.stringify({
            reviewDecision: decision,
            reviewedPaymentMethodId: input.providerPaymentMethodId,
          }),
        ],
      );
      if (updated.rowCount !== 1) {
        throw commerceError("PAYMENT_REVIEW_STATE_CONFLICT", "Payment review transition failed");
      }
      await transaction.query(
        `INSERT INTO security_events
           (id,principal_type,principal_id,session_id,event_type,success,metadata,created_at)
         VALUES ($1,'ADMIN',$2,$3,$4,true,$5::jsonb,$6)`,
        [
          randomUUID(),
          input.adminId,
          input.adminSessionId,
          decision === "APPROVED" ? "PAYMENT_MISMATCH_APPROVED" : "PAYMENT_MISMATCH_REJECTED",
          JSON.stringify({
            paymentId: payment.public_payment_id,
            oldStatus: "MISMATCH_REVIEW",
            newStatus: expectedStatus,
            decision,
            reason: input.reason,
            requestId: input.requestId,
          }),
          input.decidedAt,
        ],
      );
      return Object.freeze({
        paymentId: payment.public_payment_id,
        checkoutId: payment.public_checkout_id,
        internalPaymentId: payment.internal_payment_id,
        internalCheckoutId: payment.internal_checkout_id,
        status: expectedStatus,
        decision,
        reason: input.reason,
        decidedAt: input.decidedAt.toISOString(),
        replayed: false,
      });
    });
  }
}
