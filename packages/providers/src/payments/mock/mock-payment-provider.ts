import type { Clock } from "@propfirm/shared/time";
import { randomBytes } from "node:crypto";
import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type PaymentCallbackEvent,
  type PaymentInvoice,
  type PaymentProvider,
  type PaymentProviderCapabilities,
  type ProviderPaymentEvidence,
  type ProviderPaymentSummary,
  type SupportedPaymentCurrency,
} from "../payment-provider.js";
import { computeIpnSignature, verifyNowPaymentsIpn } from "../nowpayments/nowpayments-ipn.js";

/**
 * The pre-S-03 hard-coded secret. It is public, so the mock refuses to use it. Same value as
 * `@propfirm/config` (providers cannot depend on config); tests/boundaries pins the two.
 */
export const PUBLIC_MOCK_CALLBACK_SECRET = "mock-plisio-secret";

export interface MockPaymentProviderOptions {
  /** HMAC-SHA512 secret of the fake NOWPayments callbacks (`MOCK_PAYMENT_CALLBACK_SECRET`). */
  readonly apiKey?: string;
  readonly clock?: Clock;
  readonly merchantCoins?: readonly string[];
}

/**
 * Fake NOWPayments for local and test use. Payloads are NOWPayments-shaped, callbacks are signed
 * with HMAC-SHA512 over the recursively key-sorted body, and the stored provider id is `MOCK`.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly id = "MOCK" as const;
  readonly capabilities: PaymentProviderCapabilities = Object.freeze({
    getInvoice: true,
    findInvoiceByOrderNumber: true,
    listPaymentsByInvoice: true,
    listMerchantCoins: true,
  });
  readonly apiKey: string;
  readonly createInputs: CreatePaymentInvoiceInput[] = [];
  private readonly invoices = new Map<string, PaymentInvoice>();
  private readonly payments = new Map<string, ProviderPaymentEvidence>();
  private readonly merchantCoins: readonly string[];
  private readonly clock: Clock | undefined;
  private nextCreateError: PaymentProviderError | null = null;
  private nextGetError: PaymentProviderError | null = null;

  constructor(options: MockPaymentProviderOptions = {}) {
    this.clock = options.clock;
    this.merchantCoins = Object.freeze([...(options.merchantCoins ?? ["btc", "usdttrc20"])]);
    // S-03: a random secret per instance (one per API process) unless a harness supplies one.
    if (options.apiKey === PUBLIC_MOCK_CALLBACK_SECRET)
      throw new Error("MOCK_PAYMENT_CALLBACK_SECRET_PUBLIC");
    this.apiKey = options.apiKey ?? randomBytes(32).toString("base64url");
  }

  createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice> {
    const error = this.nextCreateError;
    this.nextCreateError = null;
    if (error !== null) return Promise.reject(error);
    this.createInputs.push(input);
    const value: PaymentInvoice = Object.freeze({
      id: `mock-${input.orderId}`,
      providerInvoiceId: `mock-${input.orderId}`,
      validUntil: null,
      validUntilSource: "LOCAL_CHECKOUT" as const,
      orderId: input.orderId,
      amount: input.amount,
      currency: input.currency,
      status: "new",
      checkoutLink: `https://payments.example.test/invoice/mock-${input.orderId}`,
      expiresAt: input.checkoutDeadline,
      createdAt: this.clock?.now() ?? new Date("2029-12-31T23:45:00.000Z"),
      cryptoAmount: "0.001",
      cryptoCurrency: "BTC",
      receivedAmount: "0",
      confirmations: 0,
      parentId: null,
      childIds: Object.freeze([]),
      switchId: null,
    });
    this.invoices.set(value.id, value);
    return Promise.resolve(value);
  }

  getInvoice(transactionId: string): Promise<PaymentInvoice> {
    const error = this.nextGetError;
    this.nextGetError = null;
    if (error !== null) return Promise.reject(error);
    const value = this.invoices.get(transactionId);
    return value === undefined
      ? Promise.reject(
          new PaymentProviderError(
            "PAYMENT_PROVIDER_NOT_FOUND",
            "Mock transaction was not found",
            false,
          ),
        )
      : Promise.resolve(value);
  }

  findInvoiceByOrderNumber(orderId: string): Promise<PaymentInvoice | null> {
    return Promise.resolve(
      [...this.invoices.values()].find((value) => value.orderId === orderId) ?? null,
    );
  }

  listSupportedCurrencies(): Promise<readonly SupportedPaymentCurrency[]> {
    return Promise.resolve(
      Object.freeze(
        this.merchantCoins.map((code) =>
          Object.freeze({
            id: code,
            name: code,
            hidden: false,
            maintenance: false,
            minimum: null,
            precision: null,
          }),
        ),
      ),
    );
  }

  verifyCallback(
    rawBody: Buffer,
    signatureHeader?: string | readonly string[],
  ): PaymentCallbackEvent {
    return verifyNowPaymentsIpn(rawBody, signatureHeader, { secret: this.apiKey });
  }

  normalizeStatus(status: string): string {
    return status.trim().toLowerCase().replaceAll("_", " ");
  }

  getPaymentEvidence(providerPaymentId: string): Promise<ProviderPaymentEvidence> {
    const value = this.payments.get(providerPaymentId);
    return value === undefined
      ? Promise.reject(
          new PaymentProviderError(
            "PAYMENT_PROVIDER_NOT_FOUND",
            "Mock payment was not found",
            false,
          ),
        )
      : Promise.resolve(value);
  }

  listPaymentsByInvoice(providerInvoiceId: string): Promise<readonly ProviderPaymentSummary[]> {
    return Promise.resolve(
      Object.freeze(
        [...this.payments.values()]
          .filter((value) => value.providerInvoiceId === providerInvoiceId)
          .map((value) =>
            Object.freeze({
              providerPaymentId: value.providerPaymentId,
              providerInvoiceId: value.providerInvoiceId,
              parentPaymentId: value.parentPaymentId,
              originType: value.originType,
              status: value.status,
              priceAmount: value.priceAmount,
              payAmount: value.payAmount,
              actuallyPaid: value.actuallyPaid,
              outcomeAmount: value.outcomeAmount,
            }),
          ),
      ),
    );
  }

  listMerchantCoins(): Promise<readonly string[]> {
    return Promise.resolve(this.merchantCoins);
  }

  putInvoice(value: PaymentInvoice): void {
    this.invoices.set(value.id, Object.freeze({ ...value }));
  }

  failNextCreate(error: PaymentProviderError): void {
    this.nextCreateError = error;
  }

  failNextGet(error: PaymentProviderError): void {
    this.nextGetError = error;
  }

  putPaymentEvidence(value: ProviderPaymentEvidence): void {
    this.payments.set(value.providerPaymentId, Object.freeze({ ...value }));
  }

  /** The exact raw body of a fake NOWPayments callback (compact JSON, no signature inside). */
  callbackBody(payload: Readonly<Record<string, unknown>>): Buffer {
    return Buffer.from(JSON.stringify(payload));
  }

  /** The `x-nowpayments-sig` value for a raw body (documented recursive-sort profile). */
  callbackSignature(body: Buffer): string {
    return computeIpnSignature(this.apiKey, "SORTED_RECURSIVE_JS_NUMBERS", body.toString("utf8"));
  }

  callbackRequest(payload: Readonly<Record<string, unknown>>): {
    readonly body: Buffer;
    readonly signature: string;
  } {
    const body = this.callbackBody(payload);
    return { body, signature: this.callbackSignature(body) };
  }
}
