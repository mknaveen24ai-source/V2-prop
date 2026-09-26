/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unused-vars, @typescript-eslint/require-await, @typescript-eslint/unbound-method */
import type {
  PaymentCallbackEvent,
  PaymentInvoice,
  PaymentProvider,
  SupportedPaymentCurrency,
} from "@propfirm/providers";
import { PaymentProviderError } from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it, vi } from "vitest";
import type { FulfillPaidChallengeOrderUseCase } from "./fulfill-paid-challenge-order.js";
import { InitiateChallengePaymentUseCase } from "./initiate-challenge-payment.js";
import type {
  AppliedPaymentEvent,
  ApplyProviderObservationInput,
  PaymentIntentRecord,
  PaymentPersistencePort,
} from "./payment-ports.js";
import { PaymentSettlementService } from "./payment-settlement.js";
import { ProcessPlisioCallbackUseCase } from "./process-plisio-callback.js";
import { ReconcilePaymentsUseCase } from "./reconcile-payments.js";

const NOW = new Date("2026-09-26T10:00:00.000Z");

class FixedClock implements Clock {
  now(): Date {
    return new Date(NOW);
  }
}

function payment(overrides: Partial<PaymentIntentRecord> = {}): PaymentIntentRecord {
  return Object.freeze({
    id: "10000000-0000-4000-8000-000000000001",
    publicPaymentId: "20000000-0000-4000-8000-000000000001",
    publicCheckoutId: "30000000-0000-4000-8000-000000000001",
    checkoutId: "40000000-0000-4000-8000-000000000001",
    userId: "50000000-0000-4000-8000-000000000001",
    expectedUsdAmount: "25.00000000",
    currency: "USD",
    asset: "CRYPTO",
    network: "PLISIO_HOSTED",
    provider: "PLISIO",
    status: "AWAITING_PAYMENT",
    providerReference: "txn-root",
    providerStatus: "new",
    checkoutLink: "https://plisio.net/invoice/txn-root",
    expiresAt: new Date("2026-09-26T11:00:00.000Z"),
    reconciliationAttemptCount: 0,
    ...overrides,
  });
}

function invoice(overrides: Partial<PaymentInvoice> = {}): PaymentInvoice {
  return Object.freeze({
    id: "txn-root",
    orderId: payment().publicPaymentId,
    amount: "25.00000000",
    currency: "USD",
    status: "new",
    checkoutLink: "https://plisio.net/invoice/txn-root",
    expiresAt: new Date("2026-09-26T11:00:00.000Z"),
    createdAt: NOW,
    cryptoAmount: "0.000250000000000000",
    cryptoCurrency: "BTC",
    receivedAmount: "0",
    confirmations: 0,
    parentId: null,
    childIds: Object.freeze([]),
    switchId: null,
    ...overrides,
  });
}

function callbackEvent(overrides: Partial<PaymentCallbackEvent> = {}): PaymentCallbackEvent {
  return Object.freeze({
    fingerprint: "a".repeat(64),
    transactionId: "txn-root",
    orderId: payment().publicPaymentId,
    status: "completed",
    amount: "25.00000000",
    currency: "USD",
    cryptoAmount: "0.000250000000000000",
    cryptoCurrency: "BTC",
    receivedAmount: "0.000250000000000000",
    confirmations: 2,
    parentId: null,
    childIds: Object.freeze([]),
    switchId: null,
    ...overrides,
  });
}

function provider(overrides: Partial<PaymentProvider> = {}): PaymentProvider {
  return {
    createInvoice: vi.fn(async () => invoice()),
    getInvoice: vi.fn(async () => invoice()),
    findInvoiceByOrderNumber: vi.fn(async () => null),
    listSupportedCurrencies: vi.fn(async (): Promise<readonly SupportedPaymentCurrency[]> =>
      Object.freeze([]),
    ),
    verifyCallback: vi.fn(() => callbackEvent()),
    normalizeStatus: vi.fn((status: string) => status.trim().toLowerCase().replaceAll("_", " ")),
    ...overrides,
  };
}

function persistence(overrides: Partial<PaymentPersistencePort> = {}): PaymentPersistencePort {
  const current = payment();
  return {
    reservePaymentIntent: vi.fn(async () => ({ created: true, payment: current })),
    bindPaymentInvoice: vi.fn(async () => current),
    markCreateUnknown: vi.fn(async () => undefined),
    markCreateFailed: vi.fn(async () => undefined),
    getOwnPayment: vi.fn(async () => current),
    getPaymentByPublicId: vi.fn(async () => current),
    findPaymentForInvoice: vi.fn(async () => current),
    recordCallback: vi.fn(async () => ({ id: "event-1", processed: false })),
    applyProviderObservation: vi.fn(
      async (input: ApplyProviderObservationInput): Promise<AppliedPaymentEvent> => {
        if (input.fulfill !== undefined) {
          await input.fulfill(
            { kind: "PAYMENT_SETTLEMENT_TRANSACTION" },
            current.checkoutId,
            current.id,
          );
        }
        return {
          paymentId: current.id,
          checkoutId: current.checkoutId,
          status: "CONFIRMED",
          shouldFulfill: true,
          alreadyProcessed: false,
        };
      },
    ),
    markDeliveryProcessed: vi.fn(async () => undefined),
    markUnknownDeliveryProcessed: vi.fn(async () => undefined),
    recordInvalidCallback: vi.fn(async () => undefined),
    claimReconciliationBatch: vi.fn(async () => []),
    recordReconciliationFailure: vi.fn(async () => undefined),
    listAdminPayments: vi.fn(async () => []),
    getAdminPaymentDetail: vi.fn(async () => ({})),
    keepInManualReview: vi.fn(async () => undefined),
    ...overrides,
  };
}

function fulfillment(
  execute = vi.fn(async (_checkoutId: string, _paymentId: string) => ({ status: "COMPLETED" })),
) {
  const prepareTransactionBoundExecution = vi.fn(async () => ({
    startedAt: NOW,
    brokerTradingDay: "2026-09-26",
  }));
  const executeInTransaction = vi.fn(
    async (
      _transaction: { readonly kind: "PAYMENT_SETTLEMENT_TRANSACTION" },
      checkoutId: string,
      paymentId: string,
    ) => execute(checkoutId, paymentId),
  );
  return {
    value: {
      execute,
      prepareTransactionBoundExecution,
      executeInTransaction,
    } as unknown as FulfillPaidChallengeOrderUseCase,
    execute,
    executeInTransaction,
  };
}

describe("Plisio payment application", () => {
  it("recovers an ambiguous create by order number and never submits a second invoice", async () => {
    const current = payment({ providerReference: null, status: "CREATED" });
    const recovered = invoice();
    const gateway = provider({
      createInvoice: vi.fn(async () => {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_TIMEOUT",
          "Plisio create timed out",
          true,
          true,
        );
      }),
      findInvoiceByOrderNumber: vi.fn(async () => recovered),
    });
    const storage = persistence({
      reservePaymentIntent: vi.fn(async () => ({ created: true, payment: current })),
      bindPaymentInvoice: vi.fn(async () => payment({ providerReference: recovered.id })),
    });
    const useCase = new InitiateChallengePaymentUseCase(
      storage,
      gateway,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
      { generate: vi.fn(() => "60000000-0000-4000-8000-000000000001") },
    );

    await expect(
      useCase.execute({
        userId: current.userId,
        publicCheckoutId: current.publicCheckoutId,
        idempotencyKey: "checkout-attempt-1",
      }),
    ).resolves.toMatchObject({ provider: "PLISIO", checkoutLink: current.checkoutLink });
    expect(gateway.createInvoice).toHaveBeenCalledOnce();
    expect(gateway.findInvoiceByOrderNumber).toHaveBeenCalledExactlyOnceWith(
      current.publicPaymentId,
    );
    expect(storage.markCreateUnknown).toHaveBeenCalledOnce();
    expect(storage.markCreateFailed).not.toHaveBeenCalled();
    expect(storage.bindPaymentInvoice).toHaveBeenCalledOnce();
  });

  it("leaves an unresolved ambiguous create recoverable and marks definitive failures terminal", async () => {
    const current = payment({ providerReference: null, status: "CREATED" });
    const ambiguousGateway = provider({
      createInvoice: vi.fn(async () => {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_TIMEOUT",
          "Plisio create timed out",
          true,
          true,
        );
      }),
      findInvoiceByOrderNumber: vi.fn(async () => null),
    });
    const ambiguousStorage = persistence({
      reservePaymentIntent: vi.fn(async () => ({ created: true, payment: current })),
    });
    const ambiguous = new InitiateChallengePaymentUseCase(
      ambiguousStorage,
      ambiguousGateway,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
      { generate: () => "60000000-0000-4000-8000-000000000001" },
    );
    await expect(
      ambiguous.execute({
        userId: current.userId,
        publicCheckoutId: current.publicCheckoutId,
        idempotencyKey: "ambiguous",
      }),
    ).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_RETRYABLE",
      ambiguousCreate: true,
    });
    expect(ambiguousStorage.markCreateUnknown).toHaveBeenCalledOnce();
    expect(ambiguousStorage.bindPaymentInvoice).not.toHaveBeenCalled();

    const definitiveError = new PaymentProviderError(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
      "Plisio rejected the invoice",
      false,
    );
    const definitiveGateway = provider({
      createInvoice: vi.fn(async () => {
        throw definitiveError;
      }),
    });
    const definitiveStorage = persistence({
      reservePaymentIntent: vi.fn(async () => ({ created: true, payment: current })),
    });
    const definitive = new InitiateChallengePaymentUseCase(
      definitiveStorage,
      definitiveGateway,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
      { generate: () => "60000000-0000-4000-8000-000000000001" },
    );
    await expect(
      definitive.execute({
        userId: current.userId,
        publicCheckoutId: current.publicCheckoutId,
        idempotencyKey: "definitive",
      }),
    ).rejects.toBe(definitiveError);
    expect(definitiveStorage.markCreateFailed).toHaveBeenCalledOnce();
    expect(definitiveStorage.markCreateUnknown).not.toHaveBeenCalled();
  });

  it("records invalid callback telemetry without touching payment settlement", async () => {
    const invalid = new PaymentProviderError(
      "PAYMENT_CALLBACK_INVALID",
      "Plisio callback signature is invalid",
      false,
    );
    const gateway = provider({
      verifyCallback: vi.fn(() => {
        throw invalid;
      }),
    });
    const storage = persistence();
    const apply = vi.fn(async (_input: Parameters<PaymentSettlementService["apply"]>[0]) => true);
    const callback = new ProcessPlisioCallbackUseCase(
      storage,
      gateway,
      { apply } as unknown as PaymentSettlementService,
      new FixedClock(),
      16_384,
    );
    const body = Buffer.from('{"tampered":true}');

    await expect(callback.execute(body)).rejects.toBe(invalid);
    expect(storage.recordInvalidCallback).toHaveBeenCalledOnce();
    expect(storage.recordCallback).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it("settles an exact callback replay once and accepts a later signed status observation", async () => {
    const events = [
      callbackEvent({ fingerprint: "a".repeat(64), status: "pending" }),
      callbackEvent({ fingerprint: "a".repeat(64), status: "pending" }),
      callbackEvent({ fingerprint: "b".repeat(64), status: "completed" }),
    ];
    const gateway = provider({ verifyCallback: vi.fn(() => events.shift() ?? callbackEvent()) });
    const storage = persistence({
      recordCallback: vi
        .fn()
        .mockResolvedValueOnce({ id: "event-pending", processed: false })
        .mockResolvedValueOnce({ id: "event-pending", processed: true })
        .mockResolvedValueOnce({ id: "event-completed", processed: false }),
    });
    const apply = vi.fn(async (_input: Parameters<PaymentSettlementService["apply"]>[0]) => true);
    const callback = new ProcessPlisioCallbackUseCase(
      storage,
      gateway,
      { apply } as unknown as PaymentSettlementService,
      new FixedClock(),
      16_384,
    );

    await callback.execute(Buffer.from("first"));
    await callback.execute(Buffer.from("replay"));
    await callback.execute(Buffer.from("progressed"));

    expect(storage.recordCallback).toHaveBeenCalledTimes(3);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[0]?.[0]).toMatchObject({
      eventId: "event-pending",
      invoice: { status: "pending" },
    });
    expect(apply.mock.calls[1]?.[0]).toMatchObject({
      eventId: "event-completed",
      invoice: { status: "completed" },
    });
  });

  it("runs confirmation and fulfillment through the same settlement transaction", async () => {
    const storage = persistence();
    const firstFulfillment = fulfillment(
      vi.fn(async () => {
        throw new Error("forced fulfillment interruption");
      }),
    );
    const service = new PaymentSettlementService(
      storage,
      firstFulfillment.value,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
    );
    await expect(
      service.apply({
        invoice: invoice({ status: "completed" }),
        trigger: "SCHEDULED",
        claimId: "claim-1",
      }),
    ).rejects.toThrow("forced fulfillment interruption");
    expect(firstFulfillment.executeInTransaction).toHaveBeenCalledOnce();

    const retryFulfillment = fulfillment();
    const retry = new PaymentSettlementService(
      storage,
      retryFulfillment.value,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      new FixedClock(),
    );
    await expect(
      retry.apply({
        invoice: invoice({ status: "completed" }),
        trigger: "SCHEDULED",
        claimId: "claim-1",
      }),
    ).resolves.toBe(true);
    expect(retryFulfillment.execute).toHaveBeenCalledOnce();
    expect(storage.applyProviderObservation).toHaveBeenLastCalledWith(
      expect.objectContaining({ claimId: "claim-1", fulfill: expect.any(Function) }),
    );
  });

  it("follows a switched invoice family and settles the completed child", async () => {
    const root = invoice({ status: "cancelled duplicate", childIds: ["txn-child"] });
    const child = invoice({
      id: "txn-child",
      status: "completed",
      parentId: "txn-root",
      switchId: "txn-root",
      childIds: [],
    });
    const gateway = provider({
      getInvoice: vi.fn(async (transactionId: string) =>
        transactionId === "txn-root" ? root : child,
      ),
    });
    const storage = persistence({
      claimReconciliationBatch: vi.fn(async () => [payment()]),
    });
    const apply = vi.fn(async (_input: Parameters<PaymentSettlementService["apply"]>[0]) => true);
    const reconciliation = new ReconcilePaymentsUseCase(
      storage,
      gateway,
      { apply } as unknown as PaymentSettlementService,
      new FixedClock(),
      { batchSize: 10, claimTtlSeconds: 60, maximumAttempts: 10, baseBackoffSeconds: 15 },
    );

    await expect(reconciliation.executeBatch()).resolves.toEqual({
      claimed: 1,
      succeeded: 1,
      failed: 0,
    });
    expect(gateway.getInvoice).toHaveBeenNthCalledWith(1, "txn-root");
    expect(gateway.getInvoice).toHaveBeenNthCalledWith(2, "txn-child");
    expect(apply).toHaveBeenCalledOnce();
    expect(apply.mock.calls[0]?.[0]).toMatchObject({
      invoice: { id: "txn-child", status: "completed" },
      trigger: "SCHEDULED",
    });
    expect(storage.recordReconciliationFailure).not.toHaveBeenCalled();
  });

  it("releases a failed worker claim through durable retry bookkeeping", async () => {
    const current = payment({ reconciliationAttemptCount: 2 });
    const gateway = provider({
      getInvoice: vi.fn(async () => {
        throw new PaymentProviderError(
          "PAYMENT_PROVIDER_RETRYABLE",
          "Plisio transaction lookup failed",
          true,
        );
      }),
    });
    const storage = persistence({
      claimReconciliationBatch: vi.fn(async () => [current]),
    });
    const reconciliation = new ReconcilePaymentsUseCase(
      storage,
      gateway,
      { apply: vi.fn(async () => true) } as unknown as PaymentSettlementService,
      new FixedClock(),
      { batchSize: 10, claimTtlSeconds: 60, maximumAttempts: 10, baseBackoffSeconds: 15 },
    );

    await expect(reconciliation.executeBatch()).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      failed: 1,
    });
    expect(storage.recordReconciliationFailure).toHaveBeenCalledOnce();
    expect(storage.recordReconciliationFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentId: current.id,
        errorCode: "PAYMENT_PROVIDER_RETRYABLE",
        attemptedAt: NOW,
        retryAt: new Date("2026-09-26T10:02:00.000Z"),
      }),
    );
  });
});
