import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ProviderPaymentEvidence } from "../payment-provider.js";
import { MockPaymentProvider, PUBLIC_MOCK_CALLBACK_SECRET } from "./mock-payment-provider.js";

const payload = {
  payment_id: 5077125051,
  payment_status: "finished",
  order_id: "order-1",
  invoice_id: "mock-order-1",
  price_amount: 9,
  price_currency: "usd",
  pay_amount: 0.001,
  actually_paid: 0.001,
  pay_currency: "btc",
};
const signedWith = (secret: string): { body: Buffer; signature: string } => {
  const body = Buffer.from(JSON.stringify(payload));
  return {
    body,
    // Keys are already sorted, so the compact body is its own recursive-sort canonical form.
    signature: createHmac("sha512", secret)
      .update(
        JSON.stringify(
          Object.fromEntries(Object.entries(payload).sort(([a], [b]) => (a < b ? -1 : 1))),
        ),
      )
      .digest("hex"),
  };
};

describe("S-03 mock payment provider callback secret (fake NOWPayments)", () => {
  it("rejects a callback signed with the public mock-plisio-secret", () => {
    const provider = new MockPaymentProvider();
    const publicSigned = signedWith(PUBLIC_MOCK_CALLBACK_SECRET);
    expect(() => provider.verifyCallback(publicSigned.body, publicSigned.signature)).toThrow();
    const request = provider.callbackRequest(payload);
    expect(provider.verifyCallback(request.body, request.signature)).toMatchObject({
      orderId: "order-1",
      transactionId: "5077125051",
      signatureProfile: "SORTED_RECURSIVE_JS_NUMBERS",
    });
  });

  it("draws a different random secret per instance and refuses the public constant", () => {
    const first = new MockPaymentProvider();
    const second = new MockPaymentProvider();
    expect(first.apiKey).not.toBe(second.apiKey);
    expect(Buffer.from(first.apiKey, "base64url")).toHaveLength(32);
    const foreign = first.callbackRequest(payload);
    expect(() => second.verifyCallback(foreign.body, foreign.signature)).toThrow();
    expect(() => new MockPaymentProvider({ apiKey: PUBLIC_MOCK_CALLBACK_SECRET })).toThrow(
      "MOCK_PAYMENT_CALLBACK_SECRET_PUBLIC",
    );
  });

  it("accepts an independently HMAC-SHA512-signed callback for a supplied secret", () => {
    const secret = "synthetic-mock-secret-000000000000000";
    const provider = new MockPaymentProvider({ apiKey: secret });
    const { body, signature } = signedWith(secret);
    expect(provider.verifyCallback(body, signature).orderId).toBe("order-1");
  });

  it("is a fake NOWPayments with the MOCK identity, evidence store and merchant coins", async () => {
    const provider = new MockPaymentProvider();
    expect(provider.id).toBe("MOCK");
    await expect(provider.listMerchantCoins()).resolves.toEqual(["btc", "usdttrc20"]);
    const invoice = await provider.createInvoice({
      amount: "9.00",
      currency: "USD",
      orderId: "order-1",
      publicCheckoutId: "chk",
      publicPaymentId: "order-1",
      orderName: "x",
      checkoutDeadline: new Date("2030-01-01T00:00:00.000Z"),
      payCurrencies: ["btc"],
      intentFingerprint: "fp",
    });
    expect(invoice).toMatchObject({
      id: "mock-order-1",
      providerInvoiceId: "mock-order-1",
      validUntilSource: "LOCAL_CHECKOUT",
    });
    expect(invoice.expiresAt?.toISOString()).toBe("2030-01-01T00:00:00.000Z");
    await expect(provider.findInvoiceByOrderNumber("order-1")).resolves.toMatchObject({
      id: "mock-order-1",
    });
    await expect(provider.getPaymentEvidence("5077125051")).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_NOT_FOUND",
    });
    const evidence: ProviderPaymentEvidence = {
      providerPaymentId: "5077125051",
      providerInvoiceId: "mock-order-1",
      parentPaymentId: null,
      originType: null,
      orderId: "order-1",
      status: "finished",
      priceAmount: "9",
      priceCurrency: "usd",
      payCurrency: "btc",
      network: "btc",
      payAmount: "0.001",
      actuallyPaid: "0.001",
      outcomeAmount: null,
      outcomeCurrency: null,
      actuallyPaidAtFiat: null,
      createdAt: null,
      updatedAt: null,
      expirationEstimateDate: null,
      evidenceHash: "0".repeat(64),
    };
    provider.putPaymentEvidence(evidence);
    await expect(provider.getPaymentEvidence("5077125051")).resolves.toMatchObject({
      status: "finished",
    });
    await expect(provider.listPaymentsByInvoice("mock-order-1")).resolves.toMatchObject([
      { providerPaymentId: "5077125051", priceAmount: "9" },
    ]);
  });
});
