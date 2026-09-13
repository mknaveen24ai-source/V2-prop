export const PAYMENT_ASSETS = ["BTC", "USDT"] as const;
export const PAYMENT_NETWORKS = [
  "BITCOIN_MAINNET",
  "TRON_TRC20",
  "POLYGON_POS",
  "BSC_BEP20",
] as const;

export type PaymentAsset = (typeof PAYMENT_ASSETS)[number];
export type PaymentNetwork = (typeof PAYMENT_NETWORKS)[number];

export interface PaymentSelection {
  readonly asset: PaymentAsset;
  readonly network: PaymentNetwork;
  readonly providerPaymentMethodId: string;
}

export interface CreatePaymentInvoiceInput extends PaymentSelection {
  readonly amount: string;
  readonly currency: "USD";
  readonly orderId: string;
  readonly publicCheckoutId: string;
  readonly publicPaymentId: string;
}

export interface PaymentInvoice {
  readonly id: string;
  readonly storeId: string;
  readonly orderId: string;
  readonly amount: string;
  readonly currency: string;
  readonly status: string;
  readonly additionalStatus: string | null;
  readonly checkoutLink: string | null;
  readonly expiresAt: Date | null;
  readonly manuallyMarked: boolean;
}

export interface InvoicePaymentMethod {
  readonly paymentMethodId: string;
  readonly due: string | null;
  readonly paid: string | null;
}

export interface PaymentWebhookEvent {
  readonly deliveryId: string;
  readonly originalDeliveryId: string | null;
  readonly isRedelivery: boolean;
  readonly type: string;
  readonly storeId: string;
  readonly invoiceId: string;
  readonly manuallyMarked: boolean | undefined;
  readonly overPaid: boolean | undefined;
}

export interface PaymentProvider {
  createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice>;
  getInvoice(invoiceId: string): Promise<PaymentInvoice>;
  getInvoicePaymentMethods(invoiceId: string): Promise<readonly InvoicePaymentMethod[]>;
  findInvoicesByOrderId(orderId: string): Promise<readonly PaymentInvoice[]>;
  verifyWebhook(rawBody: Buffer, signature: string | undefined): PaymentWebhookEvent;
}

export type PaymentProviderErrorCode =
  | "PAYMENT_PROVIDER_AUTHENTICATION_FAILED"
  | "PAYMENT_PROVIDER_BAD_RESPONSE"
  | "PAYMENT_PROVIDER_NOT_FOUND"
  | "PAYMENT_PROVIDER_RETRYABLE"
  | "PAYMENT_PROVIDER_TIMEOUT"
  | "PAYMENT_WEBHOOK_INVALID";

export class PaymentProviderError extends Error {
  override readonly name = "PaymentProviderError";

  constructor(
    readonly code: PaymentProviderErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly ambiguousCreate: boolean = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
