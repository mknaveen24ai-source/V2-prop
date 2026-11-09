/**
 * PV-ROLLING-MODEL-002 Phase 5 (design 4.4/4.5): the billing contract the payment pipeline uses.
 *
 * `RollingBillingService` is the only financial writer and implements `BillingPort`;
 * `LegacyBillingRetirement` is the legacy side (refuses issuance, holds late money for review);
 * `BillingRouter` selects between them from data (`billing_obligations.purchased_weeks IS NOT NULL`).
 * Nothing here performs I/O.
 */
import type { DatabaseTransaction } from "@propfirm/database";
import type { PaymentInvoice, PaymentNetwork, PaymentProviderId } from "@propfirm/providers";
import type { PreparedChallengeCreationContext } from "../challenges/application/index.js";
import type { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import type { PaymentSettlementTransaction } from "../commerce/application/payment-settlement-transaction.js";

export interface ReservedBillingPayment {
  readonly id: string;
  readonly public_payment_id: string;
  readonly created: boolean;
  /** Set by the rolling service only; the legacy Monday payment window never applies to it. */
  readonly rolling?: boolean;
}

/**
 * `provider`/`network` come from the active payment port (never a literal). They are optional so a
 * caller that has no port (the isolated billing tests) gets the NOWPayments hosted default.
 */
export interface ReservePaymentInput {
  readonly userId: string;
  readonly obligationId: string;
  readonly idempotencyKey: string;
  readonly provider?: PaymentProviderId;
  readonly network?: PaymentNetwork;
}

export interface BillingPort {
  /** Locks the financial authority of a billing payment; a payment without a billing obligation is a no-op. */
  lockPaymentAuthority(tx: DatabaseTransaction, paymentId: string): Promise<void>;
  bindInvoice(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<void>;
  fulfillInTransaction(
    capability: PaymentSettlementTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
    fulfillment: FulfillPaidChallengeOrderUseCase,
    prepared: PreparedChallengeCreationContext,
    verifiedAt?: Date,
  ): Promise<boolean>;
  observeCorrection(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<boolean>;
  reservePayment(input: ReservePaymentInput): Promise<ReservedBillingPayment>;
  now(): Date;
  /**
   * The legacy Monday payment window. A rolling payment (`reserved.rolling`) has no window: its
   * invoice validity is the provider's, so the router skips the legacy gate for it.
   */
  assertInvoiceCreatable(reserved?: { readonly rolling?: boolean }): void;
  /**
   * Whether the payment belongs to a rolling obligation. Only the router answers (it reads the
   * obligation); a service that does not implement it is never rolling.
   */
  isRollingPayment?(tx: DatabaseTransaction, paymentId: string): Promise<boolean>;
}

/** `FUNDED_ACTIVATION` (Phase 6, T11) is the paid first activation of a Funded shell (D5). */
export type RollingObligationPurpose =
  "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL" | "FUNDED_ACTIVATION";

/** Phase 6 plugs the D17 KYC/capacity check here without editing the rolling service. */
export interface RollingEligibilityContext {
  readonly obligationId: string;
  readonly subscriptionId: string;
  readonly userId: string;
  readonly scope: "EVALUATION" | "FUNDED";
  readonly purpose: RollingObligationPurpose;
  readonly plan: string;
  readonly mode: "PAYMENT" | "GRANT" | "RELEASE";
  readonly nowText: string;
}
export type RollingEligibilityResult = { ok: true } | { ok: false; reason: string };
export interface RollingEligibilityPort {
  assertConfirmable(
    tx: DatabaseTransaction,
    context: RollingEligibilityContext,
  ): Promise<RollingEligibilityResult>;
}
/**
 * Phase 6 (design 7.3): activates the Funded shell of a paid FUNDED subscription inside the
 * settlement transaction (trading account, instance, STATIC drawdown, ACTIVE). Default: throws, so
 * a service built without the Funded module can never grant a Funded obligation.
 */
export interface FundedActivationPort {
  activate(
    tx: DatabaseTransaction,
    input: { fundedAccountId: string; subscriptionId: string; now: Date },
  ): Promise<{ tradingAccountId: string }>;
}
export const NO_FUNDED_ACTIVATION: FundedActivationPort = Object.freeze({
  activate: () => {
    throw new RollingBillingError("BILLING_PROVISIONING_INCOMPLETE", "no Funded activation port");
  },
});

/** The evaluation path has no extra gate (design 4.4). */
export const ALLOW_ALL_ELIGIBILITY: RollingEligibilityPort = Object.freeze({
  assertConfirmable: () => Promise.resolve({ ok: true as const }),
});

export type RollingBillingErrorCode =
  | "WEEKS_NOT_OFFERED"
  | "IDEMPOTENCY_CONFLICT"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "WEEKLY_PRODUCT_NOT_SALEABLE"
  | "SUBSCRIPTION_NOT_FOUND"
  | "SUBSCRIPTION_NOT_ROLLING"
  | "SUBSCRIPTION_NOT_ACTIVATED"
  | "BILLING_OBLIGATION_NOT_FOUND"
  | "BILLING_OBLIGATION_NOT_PAYABLE"
  | "BILLING_OBLIGATION_STATE_INVALID"
  | "COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE"
  | "COUPON_ZERO_CONSIDERATION_NOT_PAYABLE"
  | "COUPON_RESERVATION_RELEASED"
  | "FREE_FUNDED_FORBIDDEN"
  | "ACCOUNT_TERMINAL"
  | "ACCOUNT_COMPLETED"
  | "FUNDED_KYC_NOT_APPROVED"
  | "FUNDED_CAPACITY_EXCEEDED"
  | "FUNDED_ACTIVATION_NOT_PENDING"
  | "ROLLING_BILLING_NOT_ENABLED"
  | "BILLING_INVOICE_BINDING_PENDING"
  | "BILLING_INVOICE_VALIDITY_CONFLICT"
  | "BILLING_INVOICE_VALIDITY_UNAVAILABLE"
  | "BILLING_PROVISIONING_INCOMPLETE"
  | "BILLING_RELEASE_NOT_HELD"
  | "BILLING_RELEASE_PAYMENT_REFUNDED"
  | "BILLING_RELEASE_INPUT_INVALID"
  | "BILLING_OBLIGATION_SETTLEMENT_INVALID";

/** Stable `.code`; the message is the code so existing message-based HTTP mappers keep working. */
export class RollingBillingError extends Error {
  readonly code: RollingBillingErrorCode;
  constructor(code: RollingBillingErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "RollingBillingError";
    this.code = code;
  }
}

/** The immutable quote of an issued rolling invoice (money as 8 dp text). */
export interface RollingObligationView {
  /** Current policy gate; never rewrites the immutable issued invoice. */
  readonly policyBlockedReason?: string | null;
  readonly subscriptionId: string;
  readonly obligationId: string;
  readonly purpose: RollingObligationPurpose;
  readonly purchasedWeeks: number;
  readonly durationSeconds: string;
  readonly unitPrice: string;
  /** Gross invoice (unit price x weeks) before any bound discount. */
  readonly baseAmount: string;
  readonly discountAmount: string;
  /** Net payable and commission basis. */
  readonly amount: string;
  readonly currency: "USD";
  readonly discountSource: "NONE" | "COUPON" | "AFFILIATE_GLOBAL" | "AFFILIATE_CODE";
  readonly commissionCategory:
    "FIRST_PURCHASE" | "FIRST_PURCHASE_MULTIWEEK" | "ORDINARY_RENEWAL" | "REACTIVATION";
  readonly priceVersionId: string;
  readonly evaluationChallengeId: string | null;
  readonly state: string;
}

export type IssueRefusalReason = "ACCOUNT_TERMINAL" | "STALE_PREVIEW";

export type IssueResult =
  | { readonly outcome: "ISSUED"; readonly obligation: RollingObligationView }
  | {
      readonly outcome: "REFUSED";
      readonly reason: IssueRefusalReason;
      /** STALE_PREVIEW only: the server's net payable amount the client must reconfirm. */
      readonly net?: string;
    };

export type FulfillmentOutcome =
  | {
      readonly outcome: "GRANTED";
      readonly kind: "INITIAL" | "ADVANCE" | "LATE";
      readonly periodId: string;
      readonly startText: string;
      readonly endText: string;
    }
  | { readonly outcome: "HELD"; readonly reason: string }
  | { readonly outcome: "REPLAYED" };
