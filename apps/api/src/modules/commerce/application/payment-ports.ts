import type { PaymentAsset, PaymentInvoice, PaymentNetwork } from "@propfirm/providers";
import type { PaymentTargetStatus } from "../domain/payment-policy.js";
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
  readonly reconciliationAttemptCount: number;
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
}

export interface BindPaymentInvoiceInput {
  readonly paymentId: string;
  readonly invoice: PaymentInvoice;
  readonly boundAt: Date;
  readonly claimId?: string;
  readonly nextReconciliationAt: Date;
}

export interface PaymentCallbackInput {
  readonly fingerprint: string;
  readonly transactionId: string;
  readonly orderId: string;
  readonly providerStatus: string;
  readonly parentId: string | null;
  readonly switchId: string | null;
  readonly receivedAt: Date;
}

export interface PaymentDeliveryRecord {
  readonly id: string;
  readonly processed: boolean;
}

export type PaymentReconciliationTrigger = "CREATE_RECOVERY" | "CALLBACK" | "SCHEDULED" | "ADMIN";

export interface ApplyProviderObservationInput {
  readonly eventId: string | null;
  readonly paymentId: string;
  readonly invoice: PaymentInvoice;
  readonly targetStatus: PaymentTargetStatus;
  readonly mismatchReason: string | null;
  readonly authoritativeLateSettlement: boolean;
  readonly trigger: PaymentReconciliationTrigger;
  readonly claimId?: string;
  readonly appliedAt: Date;
  readonly nextReconciliationAt: Date | null;
  readonly fulfill?: (
    transaction: PaymentSettlementTransaction,
    checkoutId: string,
    paymentId: string,
    verifiedAt?: Date,
  ) => Promise<unknown>;
}

export interface AppliedPaymentEvent {
  readonly paymentId: string;
  readonly checkoutId: string;
  readonly status: string;
  readonly shouldFulfill: boolean;
  readonly alreadyProcessed: boolean;
}

export interface ReconciliationClaimInput {
  readonly claimId: string;
  readonly now: Date;
  readonly claimExpiredBefore: Date;
  readonly batchSize: number;
  readonly maximumAttempts: number;
}

export interface ReconciliationFailureInput {
  readonly paymentId: string;
  readonly claimId: string;
  readonly trigger: "SCHEDULED" | "ADMIN" | "CREATE_RECOVERY";
  readonly errorCode: string;
  readonly attemptedAt: Date;
  readonly retryAt: Date;
}

export interface AdminPaymentFilters {
  readonly provider: "PLISIO" | "BTCPAY_SERVER" | null;
  readonly status: string | null;
  readonly search: string | null;
  readonly createdFrom: Date | null;
  readonly createdTo: Date | null;
  readonly limit: number;
  readonly offset: number;
}

export interface PaymentPersistencePort {
  reservePaymentIntent(input: ReservePaymentIntentInput): Promise<ReservedPaymentIntent>;
  bindPaymentInvoice(input: BindPaymentInvoiceInput): Promise<PaymentIntentRecord>;
  markCreateUnknown(paymentId: string, errorCode: string, at: Date): Promise<void>;
  markCreateFailed(paymentId: string, errorCode: string, at: Date): Promise<void>;
  getOwnPayment(userId: string, publicCheckoutId: string): Promise<PaymentIntentRecord>;
  getPaymentByPublicId(publicPaymentId: string): Promise<PaymentIntentRecord>;
  findPaymentForInvoice(
    providerReference: string,
    orderId: string,
  ): Promise<PaymentIntentRecord | null>;
  recordCallback(input: PaymentCallbackInput): Promise<PaymentDeliveryRecord>;
  applyProviderObservation(input: ApplyProviderObservationInput): Promise<AppliedPaymentEvent>;
  markDeliveryProcessed(eventId: string, processedAt: Date): Promise<void>;
  markUnknownDeliveryProcessed(eventId: string, processedAt: Date): Promise<void>;
  recordInvalidCallback(fingerprint: string, receivedAt: Date): Promise<void>;
  claimReconciliationBatch(
    input: ReconciliationClaimInput,
  ): Promise<readonly PaymentIntentRecord[]>;
  recordReconciliationFailure(input: ReconciliationFailureInput): Promise<void>;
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
