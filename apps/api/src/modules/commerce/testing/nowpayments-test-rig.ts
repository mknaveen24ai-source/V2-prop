import { createHash } from "node:crypto";
import {
  type MockPaymentProvider,
  type PaymentInvoice,
  type ProviderPaymentEvidence,
} from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import type { BillingPort } from "../../billing/billing-port.js";
import type { FulfillPaidChallengeOrderUseCase } from "../application/fulfill-paid-challenge-order.js";
import type {
  AppliedProviderEvidence,
  PaymentPersistencePort,
  PaymentReconciliationTrigger,
} from "../application/payment-ports.js";
import { PaymentSettlementService } from "../application/payment-settlement.js";
import {
  ProcessPaymentInboxUseCase,
  discoverInvoicePayments,
  type PaymentInboxConfig,
  type PaymentInboxCounts,
} from "../application/process-payment-inbox.js";
import { ReceivePaymentIpnUseCase } from "../application/receive-payment-ipn.js";
import {
  ReconcilePaymentsUseCase,
  type PaymentReconciliationConfig,
} from "../application/reconcile-payments.js";
import type { StandalonePurchaseRetirementPort } from "../application/standalone-purchase-retirement.js";
import type { PaymentPolicy } from "../domain/payment-policy.js";

/**
 * Test-only wiring of the NOWPayments settlement pipeline over the fake provider (never imported by
 * runtime code). It lets integration suites drive the REAL application services with provider
 * evidence shaped like `GET /v1/payment/{id}` instead of calling private persistence methods.
 */

export const TEST_ACCEPTED_COINS = Object.freeze([
  Object.freeze({ code: "btc", asset: "BTC", network: "BITCOIN_MAINNET" }),
  Object.freeze({ code: "usdttrc20", asset: "USDT", network: "TRON_TRC20" }),
]);

export function testPaymentPolicy(overrides: Partial<PaymentPolicy> = {}): PaymentPolicy {
  return Object.freeze({
    sourceCurrency: "USD" as const,
    providerId: "MOCK" as const,
    acceptedCoins: TEST_ACCEPTED_COINS,
    checkoutTtlMinutes: 60,
    createEnabled: true,
    pendingPollSeconds: 60,
    lateWatchSeconds: 168 * 3_600,
    ...overrides,
  });
}

export const TEST_INBOX_CONFIG: PaymentInboxConfig = Object.freeze({
  batchSize: 50,
  claimTtlSeconds: 60,
  maximumConsecutiveFailures: 10,
  baseBackoffSeconds: 1,
});

export const TEST_RECONCILIATION_CONFIG: PaymentReconciliationConfig = Object.freeze({
  batchSize: 1_000,
  claimTtlSeconds: 60,
  maximumConsecutiveFailures: 10,
  pendingPollSeconds: 60,
  baseBackoffSeconds: 1,
  lateWatchSeconds: 168 * 3_600,
});

export interface TestEvidenceInput {
  readonly providerPaymentId: string;
  readonly providerInvoiceId?: string | null;
  readonly parentPaymentId?: string | null;
  readonly orderId: string;
  readonly status: string;
  readonly priceAmount?: string;
  readonly payCurrency?: string;
  readonly network?: string | null;
  readonly payAmount?: string;
  readonly actuallyPaid?: string;
  readonly actuallyPaidAtFiat?: string | null;
  readonly updatedAt?: Date | null;
}

/** Provider evidence with exact string money, as the client would return it. */
export function testEvidence(input: TestEvidenceInput): ProviderPaymentEvidence {
  const base = {
    providerPaymentId: input.providerPaymentId,
    providerInvoiceId: input.providerInvoiceId ?? null,
    parentPaymentId: input.parentPaymentId ?? null,
    originType: null,
    orderId: input.orderId,
    status: input.status,
    priceAmount: input.priceAmount ?? "9.00000000",
    priceCurrency: "usd",
    payCurrency: input.payCurrency ?? "btc",
    network: input.network === undefined ? "btc" : input.network,
    payAmount: input.payAmount ?? "0.001000000000000000",
    actuallyPaid: input.actuallyPaid ?? "0",
    outcomeAmount: null,
    outcomeCurrency: null,
    actuallyPaidAtFiat: input.actuallyPaidAtFiat ?? null,
    createdAt: null,
    updatedAt: input.updatedAt ?? null,
    expirationEstimateDate: null,
  };
  return Object.freeze({
    ...base,
    evidenceHash: createHash("sha256").update(JSON.stringify(base)).digest("hex"),
  });
}

/** Legacy invoice statuses used by older suites, mapped to NOWPayments payment statuses. */
const STATUS_MAP: Readonly<Record<string, string>> = Object.freeze({
  new: "waiting",
  pending: "confirming",
  "pending internal": "confirming",
  completed: "finished",
  mismatch: "partially_paid",
  expired: "expired",
  cancelled: "failed",
  error: "failed",
  refunded: "refunded",
});

export interface RigDependencies {
  readonly persistence: PaymentPersistencePort;
  readonly provider: MockPaymentProvider;
  readonly fulfillment: FulfillPaidChallengeOrderUseCase;
  readonly clock: Clock;
  readonly billing?: BillingPort;
  readonly standaloneRetirement?: StandalonePurchaseRetirementPort;
  readonly policy?: PaymentPolicy;
}

export class NowPaymentsTestRig {
  readonly policy: PaymentPolicy;
  readonly service: PaymentSettlementService;
  readonly inbox: ProcessPaymentInboxUseCase;
  readonly receiver: ReceivePaymentIpnUseCase;
  readonly reconciliation: ReconcilePaymentsUseCase;

  constructor(private readonly deps: RigDependencies) {
    this.policy = deps.policy ?? testPaymentPolicy();
    this.service = new PaymentSettlementService(
      deps.persistence,
      deps.fulfillment,
      this.policy,
      deps.clock,
      deps.billing,
      deps.standaloneRetirement,
    );
    this.inbox = new ProcessPaymentInboxUseCase(
      deps.persistence,
      deps.provider,
      this.service,
      deps.clock,
      TEST_INBOX_CONFIG,
    );
    this.receiver = new ReceivePaymentIpnUseCase(
      deps.persistence,
      deps.provider,
      deps.clock,
      65_536,
    );
    this.reconciliation = new ReconcilePaymentsUseCase(
      deps.persistence,
      deps.provider,
      this.service,
      deps.clock,
      TEST_RECONCILIATION_CONFIG,
    );
  }

  /** The evidence a legacy-shaped invoice snapshot stands for (one provider payment per invoice). */
  evidenceForInvoice(
    invoice: PaymentInvoice,
    overrides: Partial<TestEvidenceInput> = {},
  ): ProviderPaymentEvidence {
    const status = STATUS_MAP[invoice.status.trim().toLowerCase()] ?? invoice.status;
    const payAmount = overrides.payAmount ?? "0.001000000000000000";
    const finished = status === "finished";
    return testEvidence({
      providerPaymentId: `pay-${invoice.id}`,
      providerInvoiceId: invoice.id,
      orderId: invoice.orderId ?? "",
      status,
      priceAmount: invoice.amount ?? "9.00000000",
      payAmount,
      actuallyPaid: finished ? payAmount : (invoice.receivedAmount ?? "0"),
      ...overrides,
    });
  }

  /**
   * Puts the invoice's payment evidence on the fake provider and applies it through the locked
   * settlement pipeline (the shape of the old `settlement.apply({ invoice, trigger })`).
   */
  async apply(input: {
    readonly invoice: PaymentInvoice;
    readonly trigger?: PaymentReconciliationTrigger | "SCHEDULED";
    readonly evidence?: Partial<TestEvidenceInput>;
  }): Promise<AppliedProviderEvidence> {
    const payment = await this.deps.persistence.getPaymentByPublicId(input.invoice.orderId ?? "");
    const evidence = this.evidenceForInvoice(input.invoice, input.evidence);
    this.deps.provider.putPaymentEvidence(evidence);
    const discovery = await discoverInvoicePayments(this.deps.provider, payment, evidence);
    return this.service.applyEvidence({
      payment,
      evidence,
      trigger: input.trigger ?? "SCHEDULED",
      listedSiblings: discovery.siblings,
      invoiceMembership: discovery.membership,
      retrievedAt: this.deps.clock.now(),
    });
  }

  /** The signed IPN body for evidence (documented recursive-sort profile). */
  ipnRequest(evidence: ProviderPaymentEvidence): { body: Buffer; signature: string } {
    return this.deps.provider.callbackRequest({
      payment_id: evidence.providerPaymentId,
      payment_status: evidence.status,
      order_id: evidence.orderId,
      invoice_id: evidence.providerInvoiceId,
      price_amount: evidence.priceAmount,
      price_currency: evidence.priceCurrency,
      pay_currency: evidence.payCurrency,
      pay_amount: evidence.payAmount,
      actually_paid: evidence.actuallyPaid,
      updated_at: evidence.updatedAt?.toISOString() ?? null,
    });
  }

  /** Receives an exact raw body signed with the documented profile (durable inbox insert only). */
  receiveBody(body: Buffer) {
    return this.receiver.execute({
      rawBody: body,
      signatureHeader: this.deps.provider.callbackSignature(body),
      sourceFingerprint: "test-source",
    });
  }

  /** Receives a signed IPN for the evidence (durable inbox insert only). */
  async receive(evidence: ProviderPaymentEvidence) {
    const request = this.ipnRequest(evidence);
    return this.receiver.execute({
      rawBody: request.body,
      signatureHeader: request.signature,
      sourceFingerprint: "test-source",
    });
  }

  /** IPN delivery for the invoice's evidence followed by one inbox drain. */
  async deliver(
    invoice: PaymentInvoice,
    overrides: Partial<TestEvidenceInput> = {},
  ): Promise<PaymentInboxCounts> {
    const evidence = this.evidenceForInvoice(invoice, overrides);
    this.deps.provider.putPaymentEvidence(evidence);
    await this.receive(evidence);
    return this.inbox.executeBatch();
  }
}
