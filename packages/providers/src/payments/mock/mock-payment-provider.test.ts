import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MockPaymentProvider, PUBLIC_MOCK_CALLBACK_SECRET } from "./mock-payment-provider.js";

const payload = {
  ipn_type: "invoice",
  txn_id: "mock-order-1",
  order_number: "order-1",
  status: "completed",
  source_amount: "9.00",
  source_currency: "USD",
  amount: "0.00100000",
  invoice_total_sum: "0.00100000",
  psys_cid: "BTC",
  currency: "BTC",
  received_amount: "0.00100000",
  confirmations: 6,
};
const signedWith = (secret: string): Buffer =>
  Buffer.from(
    JSON.stringify({
      ...payload,
      verify_hash: createHmac("sha1", secret).update(JSON.stringify(payload)).digest("hex"),
    }),
  );

describe("S-03 mock payment provider callback secret", () => {
  it("rejects a callback signed with the public mock-plisio-secret", () => {
    const provider = new MockPaymentProvider();
    expect(() => provider.verifyCallback(signedWith(PUBLIC_MOCK_CALLBACK_SECRET))).toThrow();
    expect(provider.verifyCallback(provider.callbackBody(payload))).toMatchObject({
      orderId: "order-1",
    });
  });

  it("draws a different random secret per instance and refuses the public constant", () => {
    const first = new MockPaymentProvider();
    const second = new MockPaymentProvider();
    expect(first.apiKey).not.toBe(second.apiKey);
    expect(Buffer.from(first.apiKey, "base64url")).toHaveLength(32);
    expect(() => second.verifyCallback(first.callbackBody(payload))).toThrow();
    expect(() => new MockPaymentProvider({ apiKey: PUBLIC_MOCK_CALLBACK_SECRET })).toThrow(
      "MOCK_PAYMENT_CALLBACK_SECRET_PUBLIC",
    );
  });
});
