import type {
  PaymentAsset,
  PaymentInvoice,
  PaymentNetwork,
  PaymentProvider,
} from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import {
  commerceError,
  invoiceBindingMismatch,
  paymentMethodEvidence,
  type PaymentMethodEvidence,
  type PaymentNetworkPolicy,
} from "../domain/index.js";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";

export type PaymentReviewDecision = "APPROVED" | "REJECTED";

export interface PaymentReviewDecisionRecord {
  readonly decision: PaymentReviewDecision;
  readonly adminId: string;
  readonly reason: string;
  readonly expectedAssetQuantity: string | null;
  readonly receivedAssetQuantity: string | null;
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork | null;
  readonly createdAt: string;
}

export interface PaymentReviewSummary {
  readonly paymentId: string;
  readonly checkoutId: string;
  readonly userId: string;
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork;
  readonly expectedAssetQuantity: string | null;
  readonly receivedAssetQuantity: string | null;
  readonly providerStatus: string | null;
  readonly mismatchReason: string | null;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PaymentReviewEvent {
  readonly providerEventId: string;
  readonly eventType: string | null;
  readonly normalizedStatus: string;
  readonly invoiceId: string | null;
  readonly originalDeliveryId: string | null;
  readonly isRedelivery: boolean | null;
  readonly manuallyMarked: boolean | null;
  readonly overPaid: boolean | null;
  readonly receivedAt: string;
  readonly processedAt: string | null;
}

export interface PaymentReviewOrder {
  readonly orderId: string;
  readonly status: string;
  readonly finalAmount: string;
  readonly currency: "USD";
}

export interface PaymentReviewDetail extends PaymentReviewSummary {
  readonly provider: "BTCPAY_SERVER";
  readonly providerReference: string | null;
  readonly expectedUsdAmount: string;
  readonly currency: "USD";
  readonly checkoutStatus: string;
  readonly orders: readonly PaymentReviewOrder[];
  readonly events: readonly PaymentReviewEvent[];
  readonly decision: PaymentReviewDecisionRecord | null;
}

export interface PaymentReviewPage {
  readonly items: readonly PaymentReviewSummary[];
  readonly pagination: Readonly<{ limit: number; offset: number; hasMore: boolean }>;
}

export interface PaymentReviewContext {
  readonly id: string;
  readonly publicPaymentId: string;
  readonly checkoutId: string;
  readonly publicCheckoutId: string;
  readonly userId: string;
  readonly expectedUsdAmount: string;
  readonly currency: "USD";
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork;
  readonly status: string;
  readonly provider: "BTCPAY_SERVER";
  readonly providerReference: string | null;
  readonly providerStatus: string | null;
  readonly providerPaymentMethodId: string;
  readonly mismatchReason: string | null;
  readonly expectedAssetQuantity: string | null;
  readonly receivedAssetQuantity: string | null;
  readonly decision: PaymentReviewDecisionRecord | null;
}

export interface PaymentReviewDecisionInput {
  readonly paymentId: string;
  readonly publicPaymentId: string;
  readonly checkoutId: string;
  readonly adminId: string;
  readonly adminSessionId: string;
  readonly reason: string;
  readonly requestId: string;
  readonly providerReference: string | null;
  readonly providerOrderId: string | null;
  readonly providerAmount: string | null;
  readonly providerCurrency: string | null;
  readonly providerStatus: string | null;
  readonly reviewMismatchReason: string;
  readonly selectedPaymentMethodId: string;
  readonly providerPaymentMethodId: string | null;
  readonly expectedAssetQuantity: string | null;
  readonly receivedAssetQuantity: string | null;
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork;
  readonly decidedAt: Date;
}

export interface PaymentReviewDecisionResult {
  readonly paymentId: string;
  readonly checkoutId: string;
  readonly internalPaymentId: string;
  readonly internalCheckoutId: string;
  readonly status: "CONFIRMED" | "FAILED";
  readonly decision: PaymentReviewDecision;
  readonly reason: string;
  readonly decidedAt: string;
  readonly replayed: boolean;
}

export interface AdminPaymentReviewPersistencePort {
  listPaymentReviews(limit: number, offset: number): Promise<PaymentReviewPage>;
  getPaymentReviewDetail(publicPaymentId: string): Promise<PaymentReviewDetail>;
  getPaymentReviewContext(publicPaymentId: string): Promise<PaymentReviewContext>;
  approvePaymentReview(input: PaymentReviewDecisionInput): Promise<PaymentReviewDecisionResult>;
  rejectPaymentReview(input: PaymentReviewDecisionInput): Promise<PaymentReviewDecisionResult>;
}

const APPROVABLE_MISMATCH_REASONS = new Set([
  "UNDERPAYMENT",
  "OVERPAYMENT",
  "MANUAL_SETTLEMENT",
  "SETTLEMENT_EVIDENCE_MISSING",
  "WRONG_PAYMENT_METHOD",
  "LATE_PAYMENT",
]);

function assertPending(context: PaymentReviewContext): void {
  if (context.decision !== null) return;
  if (context.status !== "MISMATCH_REVIEW") {
    throw commerceError("PAYMENT_REVIEW_NOT_PENDING", "Payment is not pending mismatch review");
  }
}

function assertApprovalBinding(
  context: PaymentReviewContext,
  invoice: PaymentInvoice,
  expectedStoreId: string,
): void {
  if (context.providerReference === null || invoice.id !== context.providerReference) {
    throw commerceError(
      "PAYMENT_PROVIDER_BINDING_MISMATCH",
      "Authoritative invoice does not match the durable payment binding",
    );
  }
  const mismatch = invoiceBindingMismatch(context, invoice, expectedStoreId);
  if (mismatch !== null) {
    throw commerceError(
      "PAYMENT_REVIEW_IDENTITY_MISMATCH",
      `Non-overridable payment identity mismatch: ${mismatch}`,
    );
  }
  if (invoice.status !== "Settled") {
    throw commerceError("PAYMENT_REVIEW_FUNDS_UNPROVEN", "Authoritative invoice is not settled");
  }
  if (
    invoice.additionalStatus !== null &&
    invoice.additionalStatus !== "None" &&
    invoice.additionalStatus !== "PaidOver"
  ) {
    throw commerceError(
      "PAYMENT_REVIEW_EVIDENCE_INVALID",
      "Authoritative invoice has an incompatible additional status",
    );
  }
}

export class AdminPaymentReviewUseCases {
  constructor(
    private readonly persistence: AdminPaymentReviewPersistencePort,
    private readonly provider: PaymentProvider,
    private readonly fulfillment: FulfillPaidChallengeOrderUseCase,
    private readonly policy: PaymentNetworkPolicy,
    private readonly clock: Clock,
  ) {}

  list(limit: number, offset: number): Promise<PaymentReviewPage> {
    return this.persistence.listPaymentReviews(limit, offset);
  }

  detail(publicPaymentId: string): Promise<PaymentReviewDetail> {
    return this.persistence.getPaymentReviewDetail(publicPaymentId);
  }

  async approve(input: {
    readonly publicPaymentId: string;
    readonly adminId: string;
    readonly adminSessionId: string;
    readonly reason: string;
    readonly requestId: string;
  }) {
    const context = await this.persistence.getPaymentReviewContext(input.publicPaymentId);
    assertPending(context);
    if (context.decision?.decision === "REJECTED") {
      throw commerceError("PAYMENT_REVIEW_ALREADY_REJECTED", "Payment review was already rejected");
    }
    if (context.decision?.decision === "APPROVED") {
      if (context.status !== "CONFIRMED") {
        throw commerceError(
          "PAYMENT_REVIEW_STATE_CONFLICT",
          "Approved review state is inconsistent",
        );
      }
      const fulfillment = await this.fulfillment.execute(context.checkoutId, context.id);
      return Object.freeze({
        paymentId: context.publicPaymentId,
        checkoutId: context.publicCheckoutId,
        status: "CONFIRMED" as const,
        decision: "APPROVED" as const,
        reason: context.decision.reason,
        decidedAt: context.decision.createdAt,
        replayed: true,
        fulfillment,
      });
    }
    if (
      context.mismatchReason === null ||
      !APPROVABLE_MISMATCH_REASONS.has(context.mismatchReason)
    ) {
      throw commerceError(
        "PAYMENT_REVIEW_REASON_NOT_APPROVABLE",
        "Payment mismatch is not eligible for administrative approval",
      );
    }
    if (context.providerReference === null) {
      throw commerceError(
        "PAYMENT_PROVIDER_BINDING_MISMATCH",
        "Payment has no durable provider reference",
      );
    }

    const [invoice, methods] = await Promise.all([
      this.provider.getInvoice(context.providerReference),
      this.provider.getInvoicePaymentMethods(context.providerReference),
    ]);
    assertApprovalBinding(context, invoice, this.policy.expectedStoreId);
    const evidence = paymentMethodEvidence(methods, this.policy, {
      requireReceivedFunds: true,
      preferredPaymentMethodId: context.providerPaymentMethodId,
    });
    const decision = await this.persistence.approvePaymentReview(
      this.decisionInput(input, context, invoice, evidence),
    );
    const fulfillment = await this.fulfillment.execute(
      decision.internalCheckoutId,
      decision.internalPaymentId,
    );
    return Object.freeze({
      paymentId: decision.paymentId,
      checkoutId: decision.checkoutId,
      status: decision.status,
      decision: decision.decision,
      reason: decision.reason,
      decidedAt: decision.decidedAt,
      replayed: decision.replayed,
      fulfillment,
    });
  }

  async reject(input: {
    readonly publicPaymentId: string;
    readonly adminId: string;
    readonly adminSessionId: string;
    readonly reason: string;
    readonly requestId: string;
  }) {
    const context = await this.persistence.getPaymentReviewContext(input.publicPaymentId);
    assertPending(context);
    if (context.decision?.decision === "APPROVED") {
      throw commerceError("PAYMENT_REVIEW_ALREADY_APPROVED", "Payment review was already approved");
    }
    if (context.decision?.decision === "REJECTED") {
      if (context.status !== "FAILED") {
        throw commerceError(
          "PAYMENT_REVIEW_STATE_CONFLICT",
          "Rejected review state is inconsistent",
        );
      }
      return Object.freeze({
        paymentId: context.publicPaymentId,
        checkoutId: context.publicCheckoutId,
        status: "FAILED" as const,
        decision: "REJECTED" as const,
        reason: context.decision.reason,
        decidedAt: context.decision.createdAt,
        replayed: true,
      });
    }
    const [invoice, evidence] = await this.rejectionEvidence(context);
    const decision = await this.persistence.rejectPaymentReview(
      this.decisionInput(input, context, invoice, evidence),
    );
    return Object.freeze({
      paymentId: decision.paymentId,
      checkoutId: decision.checkoutId,
      status: decision.status,
      decision: decision.decision,
      reason: decision.reason,
      decidedAt: decision.decidedAt,
      replayed: decision.replayed,
    });
  }

  private async rejectionEvidence(
    context: PaymentReviewContext,
  ): Promise<readonly [PaymentInvoice | null, PaymentMethodEvidence | null]> {
    const providerReference = context.providerReference;
    if (providerReference === null) return Object.freeze([null, null] as const);

    let invoice: PaymentInvoice | null = null;
    try {
      const candidate = await this.provider.getInvoice(providerReference);
      if (candidate.id === providerReference) invoice = candidate;
    } catch {
      // Rejection is fail-closed and does not require provider availability.
    }
    if (invoice === null) return Object.freeze([null, null] as const);

    let evidence: PaymentMethodEvidence | null = null;
    try {
      const methods = await this.provider.getInvoicePaymentMethods(providerReference);
      evidence = paymentMethodEvidence(methods, this.policy, {
        requireReceivedFunds: false,
        preferredPaymentMethodId: context.providerPaymentMethodId,
      });
    } catch {
      // Preserve unavailable financial quantities as null instead of fabricating evidence.
    }
    return Object.freeze([invoice, evidence] as const);
  }

  private decisionInput(
    input: {
      readonly publicPaymentId: string;
      readonly adminId: string;
      readonly adminSessionId: string;
      readonly reason: string;
      readonly requestId: string;
    },
    context: PaymentReviewContext,
    invoice: PaymentInvoice | null,
    evidence: PaymentMethodEvidence | null,
  ): PaymentReviewDecisionInput {
    return Object.freeze({
      paymentId: context.id,
      publicPaymentId: context.publicPaymentId,
      checkoutId: context.checkoutId,
      adminId: input.adminId,
      adminSessionId: input.adminSessionId,
      reason: input.reason,
      requestId: input.requestId,
      providerReference: context.providerReference,
      providerOrderId: invoice?.orderId ?? null,
      providerAmount: invoice?.amount ?? null,
      providerCurrency: invoice?.currency ?? null,
      providerStatus: invoice?.status ?? context.providerStatus,
      reviewMismatchReason: context.mismatchReason ?? "",
      selectedPaymentMethodId: context.providerPaymentMethodId,
      providerPaymentMethodId: evidence?.paymentMethodId ?? null,
      expectedAssetQuantity: evidence?.expectedAssetQuantity ?? context.expectedAssetQuantity,
      receivedAssetQuantity: evidence?.receivedAssetQuantity ?? context.receivedAssetQuantity,
      asset: evidence?.asset ?? context.asset,
      network: evidence?.network ?? context.network,
      decidedAt: this.clock.now(),
    });
  }
}
