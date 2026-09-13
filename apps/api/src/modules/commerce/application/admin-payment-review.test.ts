import { MockPaymentProvider, type PaymentInvoice } from "@propfirm/providers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AdminPaymentReviewPersistencePort,
  PaymentReviewContext,
  PaymentReviewDecisionInput,
  PaymentReviewDecisionResult,
} from "./admin-payment-review.js";
import { AdminPaymentReviewUseCases } from "./admin-payment-review.js";

const PUBLIC_PAYMENT_ID = "37000000-0000-4000-8000-000000000001";
const PAYMENT_ID = "37000000-0000-4000-8000-000000000002";
const CHECKOUT_ID = "37000000-0000-4000-8000-000000000003";
const PUBLIC_CHECKOUT_ID = "37000000-0000-4000-8000-000000000004";
const ADMIN_ID = "37000000-0000-4000-8000-000000000005";
const NOW = new Date("2026-09-13T10:00:00.000Z");

const policy = {
  expectedStoreId: "mock-store",
  enabledNetworks: ["BTC:BITCOIN_MAINNET", "USDT:TRON_TRC20"],
  paymentMethodIds: {
    "BTC:BITCOIN_MAINNET": "BTC-CHAIN",
    "USDT:TRON_TRC20": "USDT-TRON",
  },
};

function invoice(overrides: Partial<PaymentInvoice> = {}): PaymentInvoice {
  return Object.freeze({
    id: "invoice-37",
    storeId: "mock-store",
    orderId: PUBLIC_PAYMENT_ID,
    amount: "16.00000000",
    currency: "USD",
    status: "Settled",
    additionalStatus: null,
    checkoutLink: null,
    expiresAt: null,
    manuallyMarked: false,
    ...overrides,
  });
}

function context(overrides: Partial<PaymentReviewContext> = {}): PaymentReviewContext {
  return Object.freeze({
    id: PAYMENT_ID,
    publicPaymentId: PUBLIC_PAYMENT_ID,
    checkoutId: CHECKOUT_ID,
    publicCheckoutId: PUBLIC_CHECKOUT_ID,
    userId: "37000000-0000-4000-8000-000000000006",
    expectedUsdAmount: "16.00000000",
    currency: "USD",
    asset: "BTC",
    network: "BITCOIN_MAINNET",
    status: "MISMATCH_REVIEW",
    provider: "BTCPAY_SERVER",
    providerReference: "invoice-37",
    providerStatus: "Settled",
    providerPaymentMethodId: "BTC-CHAIN",
    mismatchReason: "UNDERPAYMENT",
    expectedAssetQuantity: "0.002",
    receivedAssetQuantity: "0.001",
    decision: null,
    ...overrides,
  });
}

class ReviewPersistenceDouble implements AdminPaymentReviewPersistencePort {
  current = context();
  approvalInputs: PaymentReviewDecisionInput[] = [];
  rejectionInputs: PaymentReviewDecisionInput[] = [];

  listPaymentReviews() {
    return Promise.resolve({ items: [], pagination: { limit: 50, offset: 0, hasMore: false } });
  }

  getPaymentReviewDetail(): Promise<never> {
    return Promise.reject(new Error("unused"));
  }

  getPaymentReviewContext(): Promise<PaymentReviewContext> {
    return Promise.resolve(this.current);
  }

  approvePaymentReview(input: PaymentReviewDecisionInput): Promise<PaymentReviewDecisionResult> {
    this.approvalInputs.push(input);
    const decision = Object.freeze({
      decision: "APPROVED" as const,
      adminId: input.adminId,
      reason: input.reason,
      expectedAssetQuantity: input.expectedAssetQuantity,
      receivedAssetQuantity: input.receivedAssetQuantity,
      asset: input.asset,
      network: input.network,
      createdAt: input.decidedAt.toISOString(),
    });
    this.current = context({ status: "CONFIRMED", decision });
    return Promise.resolve({
      paymentId: PUBLIC_PAYMENT_ID,
      checkoutId: PUBLIC_CHECKOUT_ID,
      internalPaymentId: PAYMENT_ID,
      internalCheckoutId: CHECKOUT_ID,
      status: "CONFIRMED",
      decision: "APPROVED",
      reason: input.reason,
      decidedAt: input.decidedAt.toISOString(),
      replayed: false,
    });
  }

  rejectPaymentReview(input: PaymentReviewDecisionInput): Promise<PaymentReviewDecisionResult> {
    this.rejectionInputs.push(input);
    const decision = Object.freeze({
      decision: "REJECTED" as const,
      adminId: input.adminId,
      reason: input.reason,
      expectedAssetQuantity: input.expectedAssetQuantity,
      receivedAssetQuantity: input.receivedAssetQuantity,
      asset: input.asset,
      network: input.network,
      createdAt: input.decidedAt.toISOString(),
    });
    this.current = context({ status: "FAILED", decision });
    return Promise.resolve({
      paymentId: PUBLIC_PAYMENT_ID,
      checkoutId: PUBLIC_CHECKOUT_ID,
      internalPaymentId: PAYMENT_ID,
      internalCheckoutId: CHECKOUT_ID,
      status: "FAILED",
      decision: "REJECTED",
      reason: input.reason,
      decidedAt: input.decidedAt.toISOString(),
      replayed: false,
    });
  }
}

describe("Day 37 admin payment review use cases", () => {
  let persistence: ReviewPersistenceDouble;
  let provider: MockPaymentProvider;
  let fulfill: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    persistence = new ReviewPersistenceDouble();
    provider = new MockPaymentProvider();
    provider.putInvoice(invoice(), [{ paymentMethodId: "BTC-CHAIN", due: "0.001", paid: "0.001" }]);
    fulfill = vi.fn().mockResolvedValue({ checkoutId: CHECKOUT_ID, status: "COMPLETED" });
  });

  function reviews() {
    return new AdminPaymentReviewUseCases(
      persistence,
      provider,
      { execute: fulfill } as never,
      policy,
      { now: () => new Date(NOW) },
    );
  }

  const request = {
    publicPaymentId: PUBLIC_PAYMENT_ID,
    adminId: ADMIN_ID,
    adminSessionId: "37000000-0000-4000-8000-000000000007",
    reason: "Provider evidence reconciled",
    requestId: "request-37",
  };

  it("approves received underpayment evidence and invokes existing fulfillment", async () => {
    await expect(reviews().approve(request)).resolves.toMatchObject({
      status: "CONFIRMED",
      decision: "APPROVED",
      replayed: false,
    });
    expect(persistence.approvalInputs).toHaveLength(1);
    expect(persistence.approvalInputs[0]).toMatchObject({
      expectedAssetQuantity: "0.002",
      receivedAssetQuantity: "0.001",
      asset: "BTC",
      network: "BITCOIN_MAINNET",
    });
    expect(fulfill).toHaveBeenCalledOnce();
    expect(fulfill).toHaveBeenCalledWith(CHECKOUT_ID, PAYMENT_ID);
  });

  it.each([
    ["UNDERPAYMENT", "0.001"],
    ["OVERPAYMENT", "-0.001"],
  ])("permits review-class %s only when current funds exist", async (reason, due) => {
    persistence.current = context({ mismatchReason: reason });
    provider.putInvoice(invoice(), [{ paymentMethodId: "BTC-CHAIN", due, paid: "0.002" }]);
    await expect(reviews().approve(request)).resolves.toMatchObject({ decision: "APPROVED" });
  });

  it("replays an approved decision without a second review and completes fulfillment", async () => {
    await reviews().approve(request);
    await expect(reviews().approve(request)).resolves.toMatchObject({ replayed: true });
    expect(persistence.approvalInputs).toHaveLength(1);
    expect(fulfill).toHaveBeenCalledTimes(2);
  });

  it("recovers a crash after approval commit and before fulfillment", async () => {
    fulfill.mockRejectedValueOnce(new Error("simulated process crash"));
    await expect(reviews().approve(request)).rejects.toThrow("simulated process crash");
    fulfill.mockResolvedValue({ checkoutId: CHECKOUT_ID, status: "COMPLETED" });
    await expect(reviews().approve(request)).resolves.toMatchObject({ replayed: true });
    expect(persistence.approvalInputs).toHaveLength(1);
  });

  it("rejects and replays one durable rejection without fulfillment", async () => {
    await expect(reviews().reject(request)).resolves.toMatchObject({
      status: "FAILED",
      decision: "REJECTED",
      replayed: false,
    });
    await expect(reviews().reject(request)).resolves.toMatchObject({ replayed: true });
    expect(persistence.rejectionInputs).toHaveLength(1);
    expect(fulfill).not.toHaveBeenCalled();
  });

  it("blocks a manually marked invoice when authoritative methods prove no funds", async () => {
    persistence.current = context({ mismatchReason: "MANUAL_SETTLEMENT" });
    provider.putInvoice(invoice({ manuallyMarked: true }), [
      { paymentMethodId: "BTC-CHAIN", due: "0.002", paid: "0" },
    ]);
    await expect(reviews().approve(request)).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_FUNDS_UNPROVEN",
    });
    expect(persistence.approvalInputs).toHaveLength(0);
  });

  it.each([
    ["foreign store", { storeId: "foreign-store" }],
    ["foreign order", { orderId: "37000000-0000-4000-8000-000000000099" }],
  ])("blocks non-overridable %s identity", async (_case, override) => {
    provider.putInvoice(invoice(override), [
      { paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.002" },
    ]);
    await expect(reviews().approve(request)).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_IDENTITY_MISMATCH",
    });
    expect(persistence.approvalInputs).toHaveLength(0);
  });

  it("blocks an identity-class mismatch even when the current invoice looks settled", async () => {
    persistence.current = context({ mismatchReason: "WRONG_STORE" });
    await expect(reviews().approve(request)).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_REASON_NOT_APPROVABLE",
    });
  });

  it("rejects a non-overridable identity mismatch without financial quantities", async () => {
    persistence.current = context({
      mismatchReason: "WRONG_STORE",
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
    });
    provider.putInvoice(invoice({ storeId: "foreign-store" }), []);

    await expect(reviews().approve(request)).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_REASON_NOT_APPROVABLE",
    });
    await expect(reviews().reject(request)).resolves.toMatchObject({
      status: "FAILED",
      decision: "REJECTED",
    });
    await expect(reviews().reject(request)).resolves.toMatchObject({ replayed: true });
    await expect(reviews().approve(request)).rejects.toMatchObject({
      code: "PAYMENT_REVIEW_ALREADY_REJECTED",
    });
    expect(persistence.approvalInputs).toHaveLength(0);
    expect(persistence.rejectionInputs).toHaveLength(1);
    expect(persistence.rejectionInputs[0]).toMatchObject({
      expectedAssetQuantity: null,
      receivedAssetQuantity: null,
      providerPaymentMethodId: null,
    });
  });
});
