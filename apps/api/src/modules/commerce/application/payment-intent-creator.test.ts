import { PaymentProviderError, type PaymentProvider } from "@propfirm/providers";
import { MockPaymentProvider } from "@propfirm/providers";
import { describe, expect, it, vi } from "vitest";
import { testPaymentPolicy } from "../testing/nowpayments-test-rig.js";
import type {
  BindPaymentInvoiceInput,
  ClaimIntentCreationInput,
  PaymentIntentRecord,
  PaymentPersistencePort,
} from "./payment-ports.js";
import { PaymentIntentCreator } from "./payment-intent-creator.js";

const NOW = new Date("2026-11-09T10:00:00.000Z");
const DEADLINE = new Date("2026-11-09T11:00:00.000Z");
const clock = { now: () => NOW };

function intent(overrides: Partial<PaymentIntentRecord> = {}): PaymentIntentRecord {
  return Object.freeze({
    purpose: "SUBSCRIPTION_PURCHASE",
    billingObligationId: "obligation-1",
    id: "payment-1",
    publicPaymentId: "0a4f2c1e-8d54-4f35-9a53-0c1d6a7a3b11",
    publicCheckoutId: "checkout-1",
    checkoutId: "checkout-uuid-1",
    userId: "user-1",
    expectedUsdAmount: "9.00000000",
    currency: "USD",
    asset: "CRYPTO",
    network: "NOWPAYMENTS_HOSTED",
    provider: "MOCK",
    status: "CREATED",
    providerReference: null,
    providerStatus: null,
    checkoutLink: null,
    expiresAt: null,
    reconciliationAttemptCount: 0,
    checkoutDeadlineAt: null,
    intentFingerprint: null,
    reconciliationConsecutiveFailures: 0,
    manualReviewReason: null,
    ...overrides,
  });
}

/** In-memory persistence with the claim semantics of the real one (one winner, DB-clock deadline). */
class FakePersistence {
  payment: PaymentIntentRecord;
  readonly calls: string[] = [];
  bound: BindPaymentInvoiceInput | null = null;
  fingerprints: string[] = [];

  constructor(payment = intent()) {
    this.payment = payment;
  }

  claimIntentCreation(input: ClaimIntentCreationInput) {
    this.calls.push("claim");
    if (this.payment.status !== "CREATED" || this.payment.intentFingerprint !== null) {
      return Promise.resolve({ claimed: false, payment: this.payment });
    }
    const fingerprint = input.fingerprintOf({
      deadlineAt: DEADLINE,
      expectedUsdAmount: this.payment.expectedUsdAmount,
      obligationOrCheckoutId: this.payment.billingObligationId ?? this.payment.checkoutId,
    });
    this.fingerprints.push(fingerprint);
    this.payment = intent({
      ...this.payment,
      intentFingerprint: fingerprint,
      checkoutDeadlineAt: DEADLINE,
    });
    return Promise.resolve({ claimed: true, payment: this.payment });
  }

  markCreateUnknown(_id: string, code: string) {
    this.calls.push(`unknown:${code}`);
    this.payment = intent({ ...this.payment, status: "CREATE_UNKNOWN", manualReviewReason: code });
    return Promise.resolve();
  }

  markCreateFailed(_id: string, code: string) {
    this.calls.push(`failed:${code}`);
    this.payment = intent({ ...this.payment, status: "FAILED", manualReviewReason: code });
    return Promise.resolve();
  }

  getPaymentByPublicId() {
    return Promise.resolve(this.payment);
  }

  bindPaymentInvoice(input: BindPaymentInvoiceInput) {
    this.calls.push("bind");
    this.bound = input;
    this.payment = intent({
      ...this.payment,
      status: "AWAITING_PAYMENT",
      providerReference: input.invoice.id,
      checkoutLink: input.invoice.checkoutLink,
    });
    return Promise.resolve(this.payment);
  }
}

function build(
  options: { policy?: Parameters<typeof testPaymentPolicy>[0]; provider?: PaymentProvider } = {},
) {
  const persistence = new FakePersistence();
  const provider = options.provider ?? new MockPaymentProvider({ clock });
  const creator = new PaymentIntentCreator(
    persistence as unknown as PaymentPersistencePort,
    provider,
    testPaymentPolicy(options.policy),
    clock,
  );
  return { persistence, provider, creator };
}

const request = { orderName: "Prop Venturas weekly billing" };

describe("PaymentIntentCreator (NP-A1 durable intent, NP-B3 disabled, NP-B4 ambiguity)", () => {
  it("NP-A1 commits the intent before the provider call, creates once and binds validity to the local deadline", async () => {
    const { persistence, provider, creator } = build();
    const created = vi.spyOn(provider, "createInvoice");
    created.mockImplementation(function (this: unknown, ...args) {
      // The intent (fingerprint and deadline) is durable before the provider is contacted.
      expect(persistence.calls).toEqual(["claim"]);
      return MockPaymentProvider.prototype.createInvoice.apply(provider, args);
    });
    const result = await creator.create(persistence.payment, request);
    expect(created).toHaveBeenCalledOnce();
    const input = (provider as MockPaymentProvider).createInputs[0]!;
    expect(input).toMatchObject({
      orderId: persistence.payment.publicPaymentId,
      amount: "9.00000000",
      currency: "USD",
      payCurrencies: ["btc", "usdttrc20"],
      checkoutDeadline: DEADLINE,
      intentFingerprint: persistence.fingerprints[0],
    });
    expect(input.intentFingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(persistence.calls).toEqual(["claim", "bind"]);
    expect(persistence.bound?.invoice.expiresAt).toEqual(DEADLINE);
    expect(persistence.bound?.nextReconciliationAt).toEqual(new Date(NOW.getTime() + 60_000));
    expect(result.status).toBe("AWAITING_PAYMENT");
  });

  it("NP-A1 lets exactly one of several concurrent creators contact the provider", async () => {
    const { persistence, provider, creator } = build();
    const results = await Promise.all(
      [0, 1, 2].map(() => creator.create(persistence.payment, request)),
    );
    expect((provider as MockPaymentProvider).createInputs).toHaveLength(1);
    expect(persistence.calls.filter((call) => call === "bind")).toHaveLength(1);
    expect(results).toHaveLength(3);
  });

  it("returns a bound, historical or already-advanced payment without any call", async () => {
    for (const payment of [
      intent({ providerReference: "inv-1", status: "AWAITING_PAYMENT" }),
      intent({ provider: "PLISIO" }),
    ]) {
      const { persistence, provider, creator } = build();
      persistence.payment = payment;
      await expect(creator.create(payment, request)).resolves.toBe(payment);
      expect(persistence.calls).toEqual([]);
      expect((provider as MockPaymentProvider).createInputs).toHaveLength(0);
    }
  });

  it("NP-B3 refuses before any row or provider call when creation is disabled or the allowlist is empty [P-05]", async () => {
    for (const policy of [{ createEnabled: false }, { acceptedCoins: [] }]) {
      const { persistence, provider, creator } = build({ policy });
      await expect(creator.assertCreationAllowed()).rejects.toMatchObject({
        code: "PAYMENT_CREATION_DISABLED",
      });
      expect(persistence.calls).toEqual([]);
      expect((provider as MockPaymentProvider).createInputs).toHaveLength(0);
    }
  });

  it("NP-B3 refuses when merchant coins are not a non-empty subset of the allowlist", async () => {
    for (const merchantCoins of [[], ["btc", "eth"], ["doge"]]) {
      const provider = new MockPaymentProvider({ clock, merchantCoins });
      const { persistence, creator } = build({ provider });
      await expect(creator.assertCreationAllowed()).rejects.toMatchObject({
        code: "PAYMENT_PROVIDER_MERCHANT_COINS_MISMATCH",
      });
      expect(persistence.calls).toEqual([]);
    }
    const subset = build({ provider: new MockPaymentProvider({ clock, merchantCoins: ["btc"] }) });
    await expect(subset.creator.assertCreationAllowed()).resolves.toBeUndefined();
  });

  it("NP-B4 records CREATE_UNKNOWN for every ambiguous failure and never recreates", async () => {
    const ambiguous: Error[] = [
      new PaymentProviderError("PAYMENT_PROVIDER_TIMEOUT", "timeout", true, true),
      new PaymentProviderError("PAYMENT_PROVIDER_RETRYABLE", "5xx", true, true),
      new PaymentProviderError("PAYMENT_PROVIDER_BAD_RESPONSE", "schema miss on 2xx", false, true),
      new Error("socket hang up"),
    ];
    for (const failure of ambiguous) {
      const { persistence, provider, creator } = build();
      (provider as MockPaymentProvider).failNextCreate(failure as PaymentProviderError);
      const result = await creator.create(persistence.payment, request);
      expect(result.status).toBe("CREATE_UNKNOWN");
      expect(persistence.calls.filter((call) => call.startsWith("unknown:"))).toHaveLength(1);
      // A later attempt (retry, double click, worker) finds the claimed row and never recreates.
      const again = await creator.create(persistence.payment, request);
      expect(again.status).toBe("CREATE_UNKNOWN");
      expect((provider as MockPaymentProvider).createInputs).toHaveLength(0);
      expect(persistence.calls).not.toContain("bind");
    }
  });

  it("NP-B4 records a definite refusal as FAILED and rethrows it", async () => {
    const { persistence, provider, creator } = build();
    const refusal = new PaymentProviderError(
      "PAYMENT_PROVIDER_AUTHENTICATION_FAILED",
      "rejected",
      false,
      false,
    );
    (provider as MockPaymentProvider).failNextCreate(refusal);
    await expect(creator.create(persistence.payment, request)).rejects.toBe(refusal);
    expect(persistence.calls).toEqual(["claim", "failed:PAYMENT_PROVIDER_AUTHENTICATION_FAILED"]);
  });

  it("NP-B4 holds an invoice that does not bind to the intent as CREATE_UNKNOWN for an operator", async () => {
    const { persistence, provider, creator } = build();
    vi.spyOn(provider, "createInvoice").mockImplementation((input) =>
      new MockPaymentProvider({ clock })
        .createInvoice(input)
        .then((invoice) => Object.freeze({ ...invoice, amount: "10.00000000" })),
    );
    const result = await creator.create(persistence.payment, request);
    expect(result.status).toBe("CREATE_UNKNOWN");
    expect(persistence.calls).toEqual(["claim", "unknown:PAYMENT_PROVIDER_BINDING_MISMATCH"]);
    expect(persistence.bound).toBeNull();
  });
});
