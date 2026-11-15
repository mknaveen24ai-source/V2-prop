import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../lib/api-client";
import {
  getChallengePaymentStatus,
  initiateChallengePayment,
  validateCoupon,
} from "../lib/commerce-api";
import { CHECKOUT_ID } from "./commerce-test-fixtures";

function clientReturning(data: unknown): ApiClient {
  return { request: vi.fn().mockResolvedValue({ data }) };
}

function paymentPayload(overrides: Readonly<Record<string, unknown>> = {}) {
  return {
    paymentId: "payment-public-1042",
    checkoutId: CHECKOUT_ID,
    status: "AWAITING_PAYMENT",
    provider: "NOWPAYMENTS",
    asset: "CRYPTO",
    network: "NOWPAYMENTS_HOSTED",
    providerStatus: "new",
    checkoutLink: "https://nowpayments.io/payment/?iid=4000000001",
    expiresAt: "2026-09-15T13:00:00.000Z",
    ...overrides,
  };
}

describe("challenge commerce response boundaries", () => {
  it.each([
    "javascript:alert(1)",
    "http://payments.example.test/invoice",
    "https://user:secret@payments.example.test/invoice",
  ])("rejects an unsafe provider checkout link: %s", async (checkoutLink) => {
    const client = clientReturning(paymentPayload({ checkoutLink }));

    await expect(
      initiateChallengePayment(CHECKOUT_ID, "payment-idempotency-key", client),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("permits loopback HTTP only for local provider development", async () => {
    const checkoutLink = "http://127.0.0.1:23001/i/local-invoice";
    const client = clientReturning(paymentPayload({ checkoutLink }));

    await expect(
      initiateChallengePayment(CHECKOUT_ID, "payment-idempotency-key", client),
    ).resolves.toMatchObject({ checkoutLink });
  });

  it("sends an empty body by default and acceptCheckoutPolicies true only when asked", async () => {
    const client = clientReturning(paymentPayload());
    await initiateChallengePayment(CHECKOUT_ID, "payment-idempotency-key", client);
    await initiateChallengePayment(CHECKOUT_ID, "payment-idempotency-key", client, true);
    const calls = vi.mocked(client.request).mock.calls;
    expect(calls[0]?.[1]).toMatchObject({ json: {} });
    expect(calls[1]?.[1]).toMatchObject({ json: { acceptCheckoutPolicies: true } });
  });

  it.each(["NOWPAYMENTS", "MOCK", "PLISIO"])("reads the %s provider id", async (provider) => {
    const client = clientReturning(paymentPayload({ provider }));

    await expect(getChallengePaymentStatus(CHECKOUT_ID, {}, client)).resolves.toMatchObject({
      provider,
    });
  });

  it("fails closed on an unknown provider id", async () => {
    const client = clientReturning(paymentPayload({ provider: "OTHER_PROVIDER" }));

    await expect(getChallengePaymentStatus(CHECKOUT_ID, {}, client)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("fails closed when payment status returns an unsupported network", async () => {
    const client = clientReturning(paymentPayload({ network: "DOGE_NET" }));

    await expect(getChallengePaymentStatus(CHECKOUT_ID, {}, client)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("accepts the authoritative REFUNDED payment status", async () => {
    const client = clientReturning(paymentPayload({ status: "REFUNDED" }));

    await expect(getChallengePaymentStatus(CHECKOUT_ID, {}, client)).resolves.toMatchObject({
      status: "REFUNDED",
    });
  });

  it("rejects numeric money instead of coercing it into a financial string", async () => {
    const client = clientReturning({
      valid: true,
      code: "SAVE25",
      baseAmount: 16,
      discountAmount: "4.00000000",
      finalAmount: "12.00000000",
    });

    await expect(validateCoupon("product-id", "SAVE25", client)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});
