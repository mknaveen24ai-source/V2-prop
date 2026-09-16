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
    asset: "BTC",
    network: "BITCOIN_MAINNET",
    providerStatus: "New",
    checkoutLink: "https://payments.example.test/i/secure-payment",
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
      initiateChallengePayment(
        CHECKOUT_ID,
        { asset: "BTC", network: "BITCOIN_MAINNET" },
        "payment-idempotency-key",
        client,
      ),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("permits loopback HTTP only for local provider development", async () => {
    const checkoutLink = "http://127.0.0.1:23001/i/local-invoice";
    const client = clientReturning(paymentPayload({ checkoutLink }));

    await expect(
      initiateChallengePayment(
        CHECKOUT_ID,
        { asset: "BTC", network: "BITCOIN_MAINNET" },
        "payment-idempotency-key",
        client,
      ),
    ).resolves.toMatchObject({ checkoutLink });
  });

  it("fails closed when payment status returns an unsupported network", async () => {
    const client = clientReturning(paymentPayload({ network: "BSC_BEP20" }));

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
