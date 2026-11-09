import type { JsonObject } from "@propfirm/contracts/api";
import type {
  PaymentAsset,
  PaymentInvoice,
  PaymentNetwork,
  PaymentProviderId,
  ProviderPaymentEvidence,
} from "@propfirm/providers";
import type {
  InvoiceMembershipProof,
  NowPaymentsAllowedCoin,
  NowPaymentsDecisionKind,
  NowPaymentsSiblingEvidence,
} from "../domain/nowpayments-policy.js";
import type { PaymentSettlementTransaction } from "./payment-settlement-transaction.js";

export interface PaymentIdGenerator {
  generate(): string;
}

export interface PaymentIntentRecord {
  readonly purpose?: string;
  readonly billingObligationId?: string | null;
  readonly id: string;
  readonly publicPaymentId: string;
  readonly publicCheckoutId: string;
  readonly checkoutId: string;
  readonly userId: string;
  readonly expectedUsdAmount: string;
  readonly currency: string;
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork | null;
  readonly provider: string;
  readonly status: string;
  readonly providerReference: string | null;
  readonly providerStatus: string | null;
  readonly checkoutLink: string | null;
  readonly expiresAt: Date | null;
  /** Legacy cumulative counter (history only); the F3 counters below drive scheduling. */
  readonly reconciliationAttemptCount: number;
  /** Local checkout deadline written before the provider call (NOWPayments), else null. */
  readonly checkoutDeadlineAt: Date | null;
  /** Immutable intent fingerprint claimed before the provider call, else null. */
  readonly intentFingerprint: string | null;
  readonly reconciliationConsecutiveFailures: number;
  readonly manualReviewReason: string | null;
}

export interface ReservedPaymentIntent {
  readonly created: boolean;
  readonly payment: PaymentIntentRecord;
}

export interface ReservePaymentIntentInput {
  readonly id: string;
  readonly publicPaymentId: string;
  readonly publicCheckoutId: string;
  readonly userId: string;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  /** The active provider port id (never a hard-coded literal). */
  readonly provider: PaymentProviderId;
  readonly network: PaymentNetwork;
}

export interface BindPaymentInvoiceInput {
  readonly paymentId: string;
  readonly invoice: PaymentInvoice;
  readonly boundAt: Date;
  readonly claimId?: string;
  readonly nextReconciliationAt: Date;
}

export type PaymentReconciliationTrigger =
  "CREATE_RECOVERY" | "CALLBACK" | "SCHEDULED" | "ADMIN" | "INBOX";

export interface ClaimIntentCreationInput {
  readonly paymentId: string;
  /** sha256 hex over the obligation or checkout, exact USD total, sorted allowlist and deadline. */
  readonly fingerprintOf: (context: {
    readonly deadlineAt: Date;
    readonly expectedUsdAmount: string;
    readonly obligationOrCheckoutId: string;
  }) => string;
  readonly ttlMinutes: number;
  /**
   * Application clock instant the deadline is measured from. The binder compares this deadline with
   * the application-clock verification time, so both sides of that comparison use one clock.
   */
  readonly now: Date;
}

export interface ClaimedIntentCreation {
  /** True only for the one caller that may now contact the provider. */
  readonly claimed: boolean;
  readonly payment: PaymentIntentRecord;
}

export interface FulfillInTransaction {
  (
    transaction: PaymentSettlementTransaction,
    checkoutId: string,
    paymentId: string,
    verifiedAt: Date,
    invoice: PaymentInvoice,
  ): Promise<unknown>;
}

export interface ApplyProviderEvidenceInput {
  readonly provider: PaymentProviderId;
  readonly paymentId: string;
  /** Authenticated `GET /v1/payment/{id}` evidence. Exact strings, never JS numbers. */
  readonly evidence: ProviderPaymentEvidence;
  readonly trigger: PaymentReconciliationTrigger;
  readonly acceptedCoins: readonly NowPaymentsAllowedCoin[];
  /** Other payments listed under the bound invoice (JWT listing), when the listing was available. */
  readonly listedSiblings: readonly NowPaymentsSiblingEvidence[];
  readonly invoiceMembership: InvoiceMembershipProof;
  /**
   * When the authenticated evidence was retrieved. The binder's `verifiedAt` is the earlier of this
   * and the first authenticated funds observation stored as `payments.detected_at` (NP-FIX H1).
   */
  readonly retrievedAt: Date;
  readonly appliedAt: Date;
  readonly pendingPollSeconds: number;
  /** Polling claim fence (payments.reconciliation_claim_id). */
  readonly claimId?: string;
  /** Inbox claim fence; completed in the same transaction as the settlement. */
  readonly inbox?: {
    readonly id: string;
    readonly claimId: string;
    readonly claimGeneration: number;
  };
  readonly fulfill?: FulfillInTransaction;
}

export interface AppliedProviderEvidence {
  readonly paymentId: string;
  readonly checkoutId: string;
  readonly status: string;
  readonly decision: NowPaymentsDecisionKind;
  readonly reason: string | null;
  readonly shouldFulfill: boolean;
}

export interface InsertInboxInput {
  readonly provider: Extract<PaymentProviderId, "NOWPAYMENTS" | "MOCK">;
  readonly rawBodySha256: string;
  readonly financialIdentity: string;
  readonly signatureProfile: string | null;
  readonly providerPaymentId: string;
  readonly providerOrderId: string | null;
  /** Null for an authentic callback whose claims were unusable (M1): only a trigger is stored. */
  readonly providerStatus: string | null;
  /** Normalized claims with exact string tokens; never the raw body or a signature. */
  readonly evidence: JsonObject;
  readonly bodyBytes: number;
  /** Application clock instant of receipt (also the first due time of the row). */
  readonly receivedAt: Date;
}

export interface InsertedInboxRow {
  readonly id: string;
  /** False when either unique key recognised a replay (still a normal 200). */
  readonly inserted: boolean;
}

export interface InboxClaimInput {
  readonly provider: PaymentProviderId;
  readonly claimId: string;
  readonly now: Date;
  readonly claimExpiredBefore: Date;
  readonly batchSize: number;
}

export interface ClaimedInboxEntry {
  readonly id: string;
  readonly provider: PaymentProviderId;
  readonly providerPaymentId: string;
  readonly providerOrderId: string | null;
  readonly providerStatus: string | null;
  readonly state: string;
  readonly consecutiveFailures: number;
  readonly claimId: string;
  readonly claimGeneration: number;
  readonly receivedAt: Date;
}

export type InboxDisposition =
  | {
      readonly kind: "UNBOUND";
      readonly dueAt: Date;
      readonly reason: string;
      readonly give: boolean;
    }
  | {
      readonly kind: "FAILED";
      readonly errorCode: string;
      readonly retryAt: Date;
      readonly escalate: boolean;
    }
  | { readonly kind: "COMPLETED"; readonly completion: string };

export interface ReconciliationClaimInput {
  readonly provider: PaymentProviderId;
  readonly claimId: string;
  readonly now: Date;
  readonly claimExpiredBefore: Date;
  readonly batchSize: number;
}

export interface ReconciliationFailureInput {
  readonly paymentId: string;
  readonly provider: PaymentProviderId;
  readonly claimId: string;
  readonly trigger: "SCHEDULED" | "ADMIN" | "CREATE_RECOVERY";
  readonly errorCode: string;
  readonly attemptedAt: Date;
  readonly retryAt: Date;
  /** F3: reaching this many consecutive failures escalates the payment to MANUAL_REVIEW. */
  readonly maximumConsecutiveFailures: number;
}

export interface ReconciliationSuccessInput {
  readonly paymentId: string;
  readonly provider: PaymentProviderId;
  readonly claimId: string;
  readonly at: Date;
  readonly pendingPollSeconds: number;
  readonly providerStatus: string | null;
}

export interface LifecycleSweepInput {
  readonly provider: PaymentProviderId;
  readonly now: Date;
  /** A CREATED row with a claimed fingerprint older than this is an unknown creation outcome. */
  readonly staleCreatedBefore: Date;
  readonly lateWatchSeconds: number;
}

export interface AdminPaymentFilters {
  readonly provider: "PLISIO" | "BTCPAY_SERVER" | "NOWPAYMENTS" | "MOCK" | null;
  readonly status: string | null;
  readonly search: string | null;
  readonly createdFrom: Date | null;
  readonly createdTo: Date | null;
  readonly limit: number;
  readonly offset: number;
}

export interface PaymentPersistencePort {
  reservePaymentIntent(input: ReservePaymentIntentInput): Promise<ReservedPaymentIntent>;
  /**
   * Durable intent before any provider call: exactly one caller wins the right to create the
   * invoice (the row's fingerprint is claimed with a conditional UPDATE). The checkout deadline
   * is `now + ttl` on the application clock, committed in the same statement.
   */
  claimIntentCreation(input: ClaimIntentCreationInput): Promise<ClaimedIntentCreation>;
  bindPaymentInvoice(input: BindPaymentInvoiceInput): Promise<PaymentIntentRecord>;
  markCreateUnknown(paymentId: string, errorCode: string, at: Date): Promise<void>;
  markCreateFailed(paymentId: string, errorCode: string, at: Date): Promise<void>;
  getOwnPayment(userId: string, publicCheckoutId: string): Promise<PaymentIntentRecord>;
  getPaymentByPublicId(publicPaymentId: string): Promise<PaymentIntentRecord>;
  /** Provider payment binding by the UUID `order_id` only; null when no local intent matches. */
  findPaymentForOrder(orderId: string): Promise<PaymentIntentRecord | null>;
  /** Provider payment ids already stored as evidence for one local payment. */
  listKnownProviderPaymentIds(paymentId: string): Promise<readonly string[]>;
  insertInboxRow(input: InsertInboxInput): Promise<InsertedInboxRow>;
  recordInvalidSignature(input: {
    readonly fingerprint: string;
    readonly bodyBytes: number;
    readonly receivedAt: Date;
  }): Promise<void>;
  /** Security event for an authentically signed callback whose claims were unusable (payment id only). */
  recordUnparseableIpn(input: {
    readonly providerPaymentId: string | null;
    readonly reason: string;
    readonly bodyBytes: number;
    readonly receivedAt: Date;
  }): Promise<void>;
  claimInboxBatch(input: InboxClaimInput): Promise<readonly ClaimedInboxEntry[]>;
  settleInboxEntry(
    entry: ClaimedInboxEntry,
    disposition: InboxDisposition,
    at: Date,
  ): Promise<boolean>;
  applyProviderEvidence(input: ApplyProviderEvidenceInput): Promise<AppliedProviderEvidence>;
  sweepPaymentLifecycle(
    input: LifecycleSweepInput,
  ): Promise<Readonly<{ createUnknown: number; expired: number }>>;
  claimReconciliationBatch(
    input: ReconciliationClaimInput,
  ): Promise<readonly PaymentIntentRecord[]>;
  recordReconciliationFailure(input: ReconciliationFailureInput): Promise<void>;
  recordReconciliationSuccess(input: ReconciliationSuccessInput): Promise<void>;
  listAdminPayments(filters: AdminPaymentFilters): Promise<unknown>;
  getAdminPaymentDetail(publicPaymentId: string): Promise<unknown>;
  keepInManualReview(input: {
    readonly publicPaymentId: string;
    readonly adminId: string;
    readonly adminSessionId: string;
    readonly reason: string;
    readonly at: Date;
  }): Promise<void>;
}
