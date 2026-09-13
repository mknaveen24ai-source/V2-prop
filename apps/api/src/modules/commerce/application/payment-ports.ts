import type { PaymentAsset, PaymentInvoice, PaymentNetwork } from "@propfirm/providers";
import type { PaymentTargetStatus } from "../domain/payment-policy.js";

export interface PaymentIdGenerator {
  generate(): string;
}

export interface PaymentIntentRecord {
  readonly id: string;
  readonly publicPaymentId: string;
  readonly publicCheckoutId: string;
  readonly checkoutId: string;
  readonly userId: string;
  readonly expectedUsdAmount: string;
  readonly currency: string;
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork;
  readonly status: string;
  readonly providerReference: string | null;
  readonly providerStatus: string | null;
  readonly providerPaymentMethodId: string;
  readonly checkoutLink: string | null;
  readonly expiresAt: Date | null;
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
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork;
  readonly providerPaymentMethodId: string;
  readonly createdAt: Date;
}

export interface BindPaymentInvoiceInput {
  readonly paymentId: string;
  readonly invoice: PaymentInvoice;
  readonly providerPaymentMethodId: string;
  readonly boundAt: Date;
}

export interface PaymentDeliveryInput {
  readonly deliveryId: string;
  readonly payloadHash: string;
  readonly normalizedStatus: PaymentTargetStatus;
  readonly eventType: string;
  readonly originalDeliveryId: string | null;
  readonly isRedelivery: boolean;
  readonly invoiceId: string;
  readonly manuallyMarked: boolean | null;
  readonly overPaid: boolean | null;
  readonly receivedAt: Date;
}

export interface PaymentDeliveryRecord {
  readonly id: string;
  readonly processed: boolean;
}

export interface ApplyPaymentEventInput {
  readonly eventId: string;
  readonly paymentId: string;
  readonly invoice: PaymentInvoice;
  readonly targetStatus: PaymentTargetStatus;
  readonly providerPaymentMethodId: string | null;
  readonly expectedAssetQuantity: string | null;
  readonly receivedAssetQuantity: string | null;
  readonly mismatchReason: string | null;
  readonly manuallyMarked: boolean | undefined;
  readonly overPaid: boolean | undefined;
  readonly authoritativeLateSettlement?: boolean;
  readonly appliedAt: Date;
}

export interface AppliedPaymentEvent {
  readonly paymentId: string;
  readonly checkoutId: string;
  readonly status: string;
  readonly shouldFulfill: boolean;
  readonly alreadyProcessed: boolean;
}

export interface PaymentPersistencePort {
  reservePaymentIntent(input: ReservePaymentIntentInput): Promise<ReservedPaymentIntent>;
  bindPaymentInvoice(input: BindPaymentInvoiceInput): Promise<PaymentIntentRecord>;
  getOwnPayment(userId: string, publicCheckoutId: string): Promise<PaymentIntentRecord>;
  findPaymentForInvoice(
    providerReference: string,
    orderId: string,
  ): Promise<PaymentIntentRecord | null>;
  recordDelivery(input: PaymentDeliveryInput): Promise<PaymentDeliveryRecord>;
  applyPaymentEvent(input: ApplyPaymentEventInput): Promise<AppliedPaymentEvent>;
  markDeliveryProcessed(eventId: string, processedAt: Date): Promise<void>;
  markUnknownDeliveryProcessed(eventId: string, processedAt: Date): Promise<void>;
}
