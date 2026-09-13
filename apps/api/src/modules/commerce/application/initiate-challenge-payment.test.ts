import {
  PaymentProviderError,
  type CreatePaymentInvoiceInput,
  type InvoicePaymentMethod,
  type PaymentInvoice,
  type PaymentProvider,
  type PaymentWebhookEvent,
} from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it } from "vitest";
import type { PaymentNetworkPolicy } from "../domain/index.js";
import { commerceError } from "../domain/index.js";
import { InitiateChallengePaymentUseCase } from "./initiate-challenge-payment.js";
import type {
  BindPaymentInvoiceInput,
  PaymentIntentRecord,
  PaymentPersistencePort,
  ReservePaymentIntentInput,
} from "./payment-ports.js";

class FixedClock implements Clock {
  now(): Date {
    return new Date("2026-09-12T12:00:00.000Z");
  }
}

const policy: PaymentNetworkPolicy = {
  expectedStoreId: "store-1",
  enabledNetworks: ["BTC:BITCOIN_MAINNET"],
  paymentMethodIds: {
    "BTC:BITCOIN_MAINNET": "BTC-CHAIN",
    "USDT:TRON_TRC20": "USDT-TRON",
    "USDT:POLYGON_POS": "USDT-Polygon",
    "USDT:BSC_BEP20": null,
  },
};

class MemoryPaymentPersistence implements PaymentPersistencePort {
  payment: PaymentIntentRecord | null = null;
  reserveCalls = 0;
  bindFailures = 0;

  reservePaymentIntent(input: ReservePaymentIntentInput) {
    this.reserveCalls += 1;
    if (input.publicCheckoutId === "zero") {
      return Promise.reject(
        commerceError("CHALLENGE_CHECKOUT_NOT_PAYABLE", "Zero-dollar checkout is not payable"),
      );
    }
    if (this.payment !== null) {
      if (
        this.payment.asset !== input.asset ||
        this.payment.network !== input.network ||
        this.payment.providerPaymentMethodId !== input.providerPaymentMethodId
      ) {
        return Promise.reject(
          commerceError("PAYMENT_SELECTION_CONFLICT", "Payment selection differs"),
        );
      }
      return Promise.resolve({ created: false, payment: this.payment });
    }
    this.payment = Object.freeze({
      id: input.id,
      publicPaymentId: input.publicPaymentId,
      publicCheckoutId: input.publicCheckoutId,
      checkoutId: "checkout-internal",
      userId: input.userId,
      expectedUsdAmount: "16.00000000",
      currency: "USD",
      asset: input.asset,
      network: input.network,
      status: "CREATED",
      providerReference: null,
      providerStatus: null,
      providerPaymentMethodId: input.providerPaymentMethodId,
      checkoutLink: null,
      expiresAt: null,
    });
    return Promise.resolve({ created: true, payment: this.payment });
  }

  bindPaymentInvoice(input: BindPaymentInvoiceInput): Promise<PaymentIntentRecord> {
    if (this.bindFailures > 0) {
      this.bindFailures -= 1;
      return Promise.reject(new Error("persistence unavailable"));
    }
    if (this.payment === null) return Promise.reject(new Error("payment missing"));
    this.payment = Object.freeze({
      ...this.payment,
      status: "AWAITING_PAYMENT",
      providerReference: input.invoice.id,
      providerStatus: input.invoice.status,
      checkoutLink: input.invoice.checkoutLink,
      expiresAt: input.invoice.expiresAt,
    });
    return Promise.resolve(this.payment);
  }

  getOwnPayment(): Promise<PaymentIntentRecord> {
    return this.payment === null
      ? Promise.reject(new Error("payment missing"))
      : Promise.resolve(this.payment);
  }

  findPaymentForInvoice(): Promise<PaymentIntentRecord | null> {
    return Promise.resolve(this.payment);
  }

  recordDelivery() {
    return Promise.reject(new Error("unused"));
  }

  applyPaymentEvent() {
    return Promise.reject(new Error("unused"));
  }

  markDeliveryProcessed(): Promise<void> {
    return Promise.reject(new Error("unused"));
  }

  markUnknownDeliveryProcessed(): Promise<void> {
    return Promise.reject(new Error("unused"));
  }
}

class MemoryProvider implements PaymentProvider {
  readonly invoices: PaymentInvoice[] = [];
  readonly createInputs: CreatePaymentInvoiceInput[] = [];
  behavior: "success" | "ambiguous-created" | "ambiguous-none" = "success";
  createGate: Promise<void> | null = null;
  createStarted: (() => void) | null = null;

  async createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice> {
    this.createInputs.push(input);
    this.createStarted?.();
    if (this.createGate !== null) await this.createGate;
    const invoice = this.value(input, `invoice-${this.createInputs.length}`);
    if (this.behavior === "success") {
      this.invoices.push(invoice);
      return invoice;
    }
    if (this.behavior === "ambiguous-created") this.invoices.push(invoice);
    throw new PaymentProviderError(
      "PAYMENT_PROVIDER_TIMEOUT",
      "BTCPay create timed out",
      true,
      true,
    );
  }

  getInvoice(): Promise<PaymentInvoice> {
    return Promise.reject(new Error("unused"));
  }

  getInvoicePaymentMethods(): Promise<readonly InvoicePaymentMethod[]> {
    return Promise.reject(new Error("unused"));
  }

  findInvoicesByOrderId(orderId: string): Promise<readonly PaymentInvoice[]> {
    return Promise.resolve(this.invoices.filter((value) => value.orderId === orderId));
  }

  verifyWebhook(): PaymentWebhookEvent {
    throw new Error("unused");
  }

  value(input: CreatePaymentInvoiceInput, id: string): PaymentInvoice {
    return Object.freeze({
      id,
      storeId: "store-1",
      orderId: input.orderId,
      amount: input.amount,
      currency: input.currency,
      status: "New",
      additionalStatus: null,
      checkoutLink: `https://pay.example.test/i/${id}`,
      expiresAt: null,
      manuallyMarked: false,
    });
  }
}

function harness() {
  const persistence = new MemoryPaymentPersistence();
  const provider = new MemoryProvider();
  let id = 0;
  const useCase = new InitiateChallengePaymentUseCase(
    persistence,
    provider,
    policy,
    new FixedClock(),
    { generate: () => `id-${++id}` },
  );
  const input = {
    userId: "user-1",
    publicCheckoutId: "checkout-public-1",
    idempotencyKey: "request-1",
    asset: "BTC" as const,
    network: "BITCOIN_MAINNET" as const,
  };
  return { persistence, provider, useCase, input };
}

describe("challenge payment initiation", () => {
  it("reserves locally first and creates one constrained invoice using decimal-string USD", async () => {
    const test = harness();
    await expect(test.useCase.execute(test.input)).resolves.toMatchObject({
      status: "AWAITING_PAYMENT",
      asset: "BTC",
      network: "BITCOIN_MAINNET",
    });
    expect(test.provider.createInputs).toEqual([
      expect.objectContaining({
        amount: "16.00000000",
        currency: "USD",
        providerPaymentMethodId: "BTC-CHAIN",
      }),
    ]);
    expect(test.persistence.reserveCalls).toBe(1);
  });

  it("returns an existing active invoice without provider polling or duplicate creation", async () => {
    const test = harness();
    const first = await test.useCase.execute(test.input);
    const replay = await test.useCase.execute(test.input);
    expect(replay).toEqual(first);
    expect(test.provider.createInputs).toHaveLength(1);
  });

  it("recovers an invoice created before an ambiguous timeout", async () => {
    const test = harness();
    test.provider.behavior = "ambiguous-created";
    await expect(test.useCase.execute(test.input)).resolves.toMatchObject({
      status: "AWAITING_PAYMENT",
    });
    expect(test.provider.createInputs).toHaveLength(1);
  });

  it("retains recoverable local state when an ambiguous timeout has no authoritative match", async () => {
    const test = harness();
    test.provider.behavior = "ambiguous-none";
    await expect(test.useCase.execute(test.input)).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_RETRYABLE",
      retryable: true,
    });
    await expect(test.useCase.execute(test.input)).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_RETRYABLE",
    });
    expect(test.provider.createInputs).toHaveLength(1);
    expect(test.persistence.payment).toMatchObject({ status: "CREATED", providerReference: null });
  });

  it("fails closed when orderId recovery returns multiple invoices", async () => {
    const test = harness();
    test.provider.behavior = "ambiguous-created";
    const first = test.provider.value(
      {
        amount: "16.00000000",
        currency: "USD",
        orderId: "id-2",
        publicCheckoutId: test.input.publicCheckoutId,
        publicPaymentId: "id-2",
        asset: "BTC",
        network: "BITCOIN_MAINNET",
        providerPaymentMethodId: "BTC-CHAIN",
      },
      "preexisting",
    );
    test.provider.invoices.push(first);
    await expect(test.useCase.execute(test.input)).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_BINDING_MISMATCH",
    });
    expect(test.provider.createInputs).toHaveLength(1);
  });

  it("adopts the unique provider invoice after local bind persistence failed", async () => {
    const test = harness();
    test.persistence.bindFailures = 1;
    await expect(test.useCase.execute(test.input)).rejects.toThrow("persistence unavailable");
    await expect(test.useCase.execute(test.input)).resolves.toMatchObject({
      status: "AWAITING_PAYMENT",
    });
    expect(test.provider.createInputs).toHaveLength(1);
  });

  it("never creates twice while another owner is still creating the provider invoice", async () => {
    const test = harness();
    let releaseCreate: (() => void) | undefined;
    test.provider.createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let announceCreate: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      announceCreate = resolve;
    });
    test.provider.createStarted = () => announceCreate?.();
    const owner = test.useCase.execute(test.input);
    await started;
    const concurrent = test.useCase.execute(test.input);
    await expect(concurrent).rejects.toMatchObject({ code: "PAYMENT_PROVIDER_RETRYABLE" });
    releaseCreate?.();
    await expect(owner).resolves.toMatchObject({ status: "AWAITING_PAYMENT" });
    expect(test.provider.createInputs).toHaveLength(1);
  });

  it("rejects BSC before persistence when no verified provider ID is configured", async () => {
    const test = harness();
    await expect(
      test.useCase.execute({ ...test.input, asset: "USDT", network: "BSC_BEP20" }),
    ).rejects.toMatchObject({ code: "PAYMENT_METHOD_UNAVAILABLE" });
    expect(test.persistence.reserveCalls).toBe(0);
    expect(test.provider.createInputs).toHaveLength(0);
  });

  it("does not create a provider invoice for a zero-dollar checkout", async () => {
    const test = harness();
    await expect(
      test.useCase.execute({ ...test.input, publicCheckoutId: "zero" }),
    ).rejects.toMatchObject({ code: "CHALLENGE_CHECKOUT_NOT_PAYABLE" });
    expect(test.provider.createInputs).toHaveLength(0);
  });
});
