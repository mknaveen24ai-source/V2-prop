import { createHmac } from "node:crypto";
import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type InvoicePaymentMethod,
  type PaymentInvoice,
  type PaymentProvider,
  type PaymentWebhookEvent,
} from "../payment-provider.js";
import { verifyBtcPayWebhook } from "../btcpay/btcpay-webhook.js";

export interface MockPaymentProviderOptions {
  readonly storeId?: string;
  readonly webhookSecret?: string;
}

export class MockPaymentProvider implements PaymentProvider {
  readonly storeId: string;
  readonly webhookSecret: string;
  readonly createInputs: CreatePaymentInvoiceInput[] = [];
  private readonly invoices = new Map<string, PaymentInvoice>();
  private readonly methods = new Map<string, readonly InvoicePaymentMethod[]>();
  private nextCreateError: PaymentProviderError | null = null;
  private nextGetError: PaymentProviderError | null = null;

  constructor(options: MockPaymentProviderOptions = {}) {
    this.storeId = options.storeId ?? "mock-store";
    this.webhookSecret = options.webhookSecret ?? "mock-webhook-secret";
  }

  createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice> {
    const error = this.nextCreateError;
    this.nextCreateError = null;
    if (error !== null) return Promise.reject(error);
    this.createInputs.push(input);
    const value: PaymentInvoice = Object.freeze({
      id: `mock-${input.orderId}`,
      storeId: this.storeId,
      orderId: input.orderId,
      amount: input.amount,
      currency: input.currency,
      status: "New",
      additionalStatus: null,
      checkoutLink: `https://payments.example.test/i/mock-${input.orderId}`,
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      manuallyMarked: false,
    });
    this.invoices.set(value.id, value);
    this.methods.set(
      value.id,
      Object.freeze([
        Object.freeze({ paymentMethodId: input.providerPaymentMethodId, due: "1", paid: "0" }),
      ]),
    );
    return Promise.resolve(value);
  }

  getInvoice(invoiceId: string): Promise<PaymentInvoice> {
    const error = this.nextGetError;
    this.nextGetError = null;
    if (error !== null) return Promise.reject(error);
    const value = this.invoices.get(invoiceId);
    return value === undefined
      ? Promise.reject(
          new PaymentProviderError(
            "PAYMENT_PROVIDER_NOT_FOUND",
            "Mock invoice was not found",
            false,
          ),
        )
      : Promise.resolve(value);
  }

  getInvoicePaymentMethods(invoiceId: string): Promise<readonly InvoicePaymentMethod[]> {
    const value = this.methods.get(invoiceId);
    return value === undefined
      ? Promise.reject(
          new PaymentProviderError(
            "PAYMENT_PROVIDER_NOT_FOUND",
            "Mock invoice payment methods were not found",
            false,
          ),
        )
      : Promise.resolve(value);
  }

  findInvoicesByOrderId(orderId: string): Promise<readonly PaymentInvoice[]> {
    return Promise.resolve(
      Object.freeze([...this.invoices.values()].filter((value) => value.orderId === orderId)),
    );
  }

  verifyWebhook(rawBody: Buffer, signature: string | undefined): PaymentWebhookEvent {
    return verifyBtcPayWebhook(rawBody, signature, this.webhookSecret);
  }

  putInvoice(value: PaymentInvoice, methods: readonly InvoicePaymentMethod[] = []): void {
    this.invoices.set(value.id, Object.freeze({ ...value }));
    this.methods.set(
      value.id,
      Object.freeze(methods.map((method) => Object.freeze({ ...method }))),
    );
  }

  failNextCreate(error: PaymentProviderError): void {
    this.nextCreateError = error;
  }

  failNextGet(error: PaymentProviderError): void {
    this.nextGetError = error;
  }

  signature(rawBody: Buffer): string {
    return `sha256=${createHmac("sha256", this.webhookSecret).update(rawBody).digest("hex")}`;
  }
}
