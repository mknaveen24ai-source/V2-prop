export const PAYMENT_ASSETS = ["CRYPTO", "BTC", "USDT"] as const;
export const PAYMENT_NETWORKS = [
  "PLISIO_HOSTED",
  "NOWPAYMENTS_HOSTED",
  "BITCOIN_MAINNET",
  "TRON_TRC20",
  "POLYGON_POS",
  "BSC_BEP20",
] as const;

/** Stored provider identity. `PLISIO` is historical only; new rows are `NOWPAYMENTS` or `MOCK`. */
export const PAYMENT_PROVIDER_IDS = ["PLISIO", "NOWPAYMENTS", "MOCK"] as const;
export type PaymentProviderId = (typeof PAYMENT_PROVIDER_IDS)[number];

/** Optional operations. A `false` capability means the call fails with CAPABILITY_UNSUPPORTED. */
export interface PaymentProviderCapabilities {
  readonly getInvoice: boolean;
  readonly findInvoiceByOrderNumber: boolean;
  readonly listPaymentsByInvoice: boolean;
  readonly listMerchantCoins: boolean;
}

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
  /** Local, server-computed checkout deadline (the provider has no verified invoice expiry). */
  readonly checkoutDeadline: Date;
  /** Exact provider coin codes the hosted checkout may offer (lower-case, for example `btc`). */
  readonly payCurrencies: readonly string[];
  /** Immutable local intent fingerprint persisted before the provider call. Never sent to the provider. */
  readonly intentFingerprint: string;
}

export type PaymentValidUntilSource = "PROVIDER" | "LOCAL_CHECKOUT";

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
  /** Provider invoice identity as an exact string (equals `id` for invoices). */
  readonly providerInvoiceId: string;
  /** Provider-authoritative expiry when known, otherwise null. `expiresAt` stays the binder deadline. */
  readonly validUntil: Date | null;
  readonly validUntilSource: PaymentValidUntilSource;
}

export interface SupportedPaymentCurrency {
  readonly id: string;
  readonly name: string;
  readonly hidden: boolean;
  readonly maintenance: boolean;
  readonly minimum: string | null;
  readonly precision: number | null;
}

/**
 * Normalized authenticated callback. Money values are exact plain decimal strings (never JS numbers).
 * The callback is a trigger only: settlement re-proves everything through authenticated retrieval.
 */
export interface PaymentCallbackEvent {
  /** SHA-256 hex of the exact raw body (identical deliveries deduplicate on this). */
  readonly fingerprint: string;
  /** Provider payment identity (NOWPayments `payment_id`; Plisio `txn_id`). */
  readonly transactionId: string;
  readonly orderId: string | null;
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
  /** Provider invoice identity claimed by the callback, or null. */
  readonly providerInvoiceId: string | null;
  /** Canonicalization profile whose HMAC matched, or null for providers without profiles. */
  readonly signatureProfile: string | null;
  /** Exact claim tokens carried by the callback (null when the provider has none). */
  readonly claims: PaymentCallbackClaims | null;
  /** SHA-256 hex over the financial identity inputs, so reserialized duplicates collapse. */
  readonly financialIdentity: string | null;
  /** The ordered inputs that were hashed into `financialIdentity`. */
  readonly financialIdentityInputs: readonly (string | null)[];
}

export interface PaymentCallbackClaims {
  readonly providerPaymentId: string;
  readonly providerInvoiceId: string | null;
  readonly parentPaymentId: string | null;
  readonly orderId: string | null;
  readonly status: string;
  readonly priceAmount: string | null;
  readonly priceCurrency: string | null;
  readonly payCurrency: string | null;
  readonly payAmount: string | null;
  readonly actuallyPaid: string | null;
  readonly outcomeAmount: string | null;
  readonly outcomeCurrency: string | null;
  readonly network: string | null;
  readonly updatedAt: Date | null;
}

/** Authenticated provider payment retrieval, all money as exact plain decimal strings. */
export interface ProviderPaymentEvidence {
  readonly providerPaymentId: string;
  readonly providerInvoiceId: string | null;
  readonly parentPaymentId: string | null;
  readonly originType: string | null;
  readonly orderId: string;
  /** Raw provider status (not normalized). */
  readonly status: string;
  readonly priceAmount: string;
  readonly priceCurrency: string;
  readonly payCurrency: string;
  readonly network: string | null;
  readonly payAmount: string;
  readonly actuallyPaid: string;
  readonly outcomeAmount: string | null;
  readonly outcomeCurrency: string | null;
  readonly actuallyPaidAtFiat: string | null;
  readonly createdAt: Date | null;
  readonly updatedAt: Date | null;
  readonly expirationEstimateDate: Date | null;
  /** SHA-256 hex over a fixed-order projection of the fields above. */
  readonly evidenceHash: string;
}

/** Lenient row of the provider payment list; used to discover payment ids, never as settlement proof. */
export interface ProviderPaymentSummary {
  readonly providerPaymentId: string;
  readonly providerInvoiceId: string | null;
  readonly parentPaymentId: string | null;
  readonly originType: string | null;
  readonly status: string;
  readonly priceAmount: string | null;
  readonly payAmount: string | null;
  readonly actuallyPaid: string | null;
  readonly outcomeAmount: string | null;
}

export interface CryptoPaymentProvider {
  readonly id: PaymentProviderId;
  readonly capabilities: PaymentProviderCapabilities;
  createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice>;
  getInvoice(transactionId: string): Promise<PaymentInvoice>;
  findInvoiceByOrderNumber(orderId: string): Promise<PaymentInvoice | null>;
  listSupportedCurrencies(fiatCurrency?: string): Promise<readonly SupportedPaymentCurrency[]>;
  /** `signatureHeader` is the raw `x-nowpayments-sig` header (a repeated header arrives as an array). */
  verifyCallback(
    rawBody: Buffer,
    signatureHeader?: string | readonly string[],
  ): PaymentCallbackEvent;
  normalizeStatus(status: string): string;
  /** Authenticated retrieval by provider payment id. */
  getPaymentEvidence(providerPaymentId: string): Promise<ProviderPaymentEvidence>;
  /** Payments bound to one provider invoice (JWT backed; capability gated). */
  listPaymentsByInvoice(providerInvoiceId: string): Promise<readonly ProviderPaymentSummary[]>;
  /** Coin codes enabled on the merchant account (exact provider strings). */
  listMerchantCoins(): Promise<readonly string[]>;
}

export type PaymentProvider = CryptoPaymentProvider;

export type PaymentProviderErrorCode =
  | "PAYMENT_PROVIDER_AUTHENTICATION_FAILED"
  | "PAYMENT_PROVIDER_BAD_RESPONSE"
  | "PAYMENT_PROVIDER_NOT_FOUND"
  | "PAYMENT_PROVIDER_RETRYABLE"
  | "PAYMENT_PROVIDER_TIMEOUT"
  | "PAYMENT_CALLBACK_INVALID"
  | "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED"
  | "PAYMENT_PROVIDER_RESPONSE_TOO_LARGE"
  | "PAYMENT_PROVIDER_MERCHANT_COINS_MISMATCH"
  | "PAYMENT_CREATION_DISABLED"
  | "PAYMENT_PROVIDER_CAPABILITY_UNSUPPORTED";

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
