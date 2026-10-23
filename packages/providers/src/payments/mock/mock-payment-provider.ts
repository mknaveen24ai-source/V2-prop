import type { Clock } from "@propfirm/shared/time";
import { createHmac, randomBytes } from "node:crypto";
import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type PaymentCallbackEvent,
  type PaymentInvoice,
  type PaymentProvider,
  type SupportedPaymentCurrency,
} from "../payment-provider.js";
import { verifyPlisioCallback } from "../plisio/plisio-callback.js";

/**
 * The pre-S-03 hard-coded secret. It is public, so the mock refuses to use it. Same value as
 * `@propfirm/config` (providers cannot depend on config); tests/boundaries pins the two.
 */
export const PUBLIC_MOCK_CALLBACK_SECRET = "mock-plisio-secret";

export interface MockPaymentProviderOptions {
  readonly apiKey?: string;
  readonly clock?: Clock;
}

export class MockPaymentProvider implements PaymentProvider {
  readonly apiKey: string;
  readonly createInputs: CreatePaymentInvoiceInput[] = [];
  private readonly invoices = new Map<string, PaymentInvoice>();
  private readonly clock: Clock | undefined;
  private nextCreateError: PaymentProviderError | null = null;
  private nextGetError: PaymentProviderError | null = null;

  constructor(options: MockPaymentProviderOptions = {}) {
    this.clock = options.clock;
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
      orderId: input.orderId,
      amount: input.amount,
      currency: input.currency,
      status: "new",
      checkoutLink: `https://payments.example.test/invoice/mock-${input.orderId}`,
      expiresAt: this.clock
        ? new Date(this.clock.now().getTime() + 15 * 60_000)
        : new Date("2030-01-01T00:00:00.000Z"),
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
      Object.freeze([
        Object.freeze({
          id: "BTC",
          name: "Bitcoin",
          hidden: false,
          maintenance: false,
          minimum: "0.0001",
          precision: 8,
        }),
      ]),
    );
  }

  verifyCallback(rawBody: Buffer): PaymentCallbackEvent {
    return verifyPlisioCallback(rawBody, this.apiKey);
  }

  normalizeStatus(status: string): string {
    return status.trim().toLowerCase().replaceAll("_", " ");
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

  callbackBody(payload: Readonly<Record<string, unknown>>): Buffer {
    const verifyHash = createHmac("sha1", this.apiKey)
      .update(JSON.stringify(payload))
      .digest("hex");
    return Buffer.from(JSON.stringify({ ...payload, verify_hash: verifyHash }));
  }
}
