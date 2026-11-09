import type { PaymentProvider } from "@propfirm/providers";
import { describe, expect, it } from "vitest";
import type { PaymentPersistencePort } from "../commerce/application/payment-ports.js";
import type { PaymentPolicy } from "../commerce/domain/payment-policy.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";
import type { BillingPort } from "./billing-port.js";

function statusFor(provider: string, checkoutLink: string | null) {
  const payments = {
    getPaymentByPublicId: () =>
      Promise.resolve({
        userId: "user-1",
        billingObligationId: "obligation-1",
        publicPaymentId: "payment-1",
        status: "AWAITING_PAYMENT",
        expectedUsdAmount: "9.00000000",
        expiresAt: null,
        provider,
        checkoutLink,
      }),
  } as unknown as PaymentPersistencePort;
  const use = new InitiateBillingPayment(
    { now: () => new Date() } as unknown as BillingPort,
    payments,
    {} as unknown as PaymentProvider,
    {} as unknown as PaymentPolicy,
  );
  return use.status("user-1", "payment-1");
}

describe("InitiateBillingPayment checkout link (NP-FIX M2)", () => {
  it("returns only an https link on the provider host", async () => {
    const good = "https://nowpayments.io/payment/?iid=1";
    expect((await statusFor("NOWPAYMENTS", good)).checkoutLink).toBe(good);
    for (const bad of [
      "https://evil.example/pay",
      "http://nowpayments.io/pay",
      "https://nowpayments.io.evil.example/pay",
    ]) {
      expect((await statusFor("NOWPAYMENTS", bad)).checkoutLink).toBeNull();
    }
    expect((await statusFor("NOWPAYMENTS", null)).checkoutLink).toBeNull();
  });
});
