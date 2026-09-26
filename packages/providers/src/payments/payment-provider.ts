export const PAYMENT_ASSETS = ["CRYPTO", "BTC", "USDT"] as const;
export const PAYMENT_NETWORKS = [
  "PLISIO_HOSTED",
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

export interface CreatePaymentInvoiceInput {
  readonly amount: string;
  readonly currency: "USD";
  readonly orderId: string;
  readonly publicCheckoutId: string;
  readonly publicPaymentId: string;
  readonly orderName: string;
  readonly description?: string;
  readonly email?: string;
}

export interface PaymentInvoice {
  readonly id: string;
  readonly orderId: string | null;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly status: string;
  readonly checkoutLink: string | null;
  readonly expiresAt: Date | null;
  readonly createdAt: Date | null;
  readonly cryptoAmount: string | null;
  readonly cryptoCurrency: string | null;
  readonly receivedAmount: string | null;
  readonly confirmations: number | null;
  readonly parentId: string | null;
  readonly childIds: readonly string[];
  readonly switchId: string | null;
}

export interface SupportedPaymentCurrency {
  readonly id: string;
  readonly name: string;
  readonly hidden: boolean;
  readonly maintenance: boolean;
  readonly minimum: string | null;
  readonly precision: number | null;
}

export interface PaymentCallbackEvent {
  readonly fingerprint: string;
  readonly transactionId: string;
  readonly orderId: string;
  readonly status: string;
  readonly amount: string | null;
  readonly currency: string | null;
  readonly cryptoAmount: string | null;
  readonly cryptoCurrency: string | null;
  readonly receivedAmount: string | null;
  readonly confirmations: number | null;
  readonly parentId: string | null;
  readonly childIds: readonly string[];
  readonly switchId: string | null;
}

export interface CryptoPaymentProvider {
  createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice>;
  getInvoice(transactionId: string): Promise<PaymentInvoice>;
  findInvoiceByOrderNumber(orderId: string): Promise<PaymentInvoice | null>;
  listSupportedCurrencies(fiatCurrency?: string): Promise<readonly SupportedPaymentCurrency[]>;
  verifyCallback(rawBody: Buffer): PaymentCallbackEvent;
  normalizeStatus(status: string): string;
}

export type PaymentProvider = CryptoPaymentProvider;

export type PaymentProviderErrorCode =
  | "PAYMENT_PROVIDER_AUTHENTICATION_FAILED"
  | "PAYMENT_PROVIDER_BAD_RESPONSE"
  | "PAYMENT_PROVIDER_NOT_FOUND"
  | "PAYMENT_PROVIDER_RETRYABLE"
  | "PAYMENT_PROVIDER_TIMEOUT"
  | "PAYMENT_CALLBACK_INVALID";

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
