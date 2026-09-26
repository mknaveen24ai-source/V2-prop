import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PaymentProviderError } from "../payment-provider.js";
import { verifyPlisioCallback } from "./plisio-callback.js";

const secret = "test-secret";

function signed(payload: Readonly<Record<string, unknown>>): Buffer {
  const verifyHash = createHmac("sha1", secret).update(JSON.stringify(payload)).digest("hex");
  return Buffer.from(JSON.stringify({ ...payload, verify_hash: verifyHash }));
}

describe("Plisio callback verification", () => {
  it("implements the provider JSON/HMAC-SHA1 contract without sorting keys", () => {
    const event = verifyPlisioCallback(
      signed({
        ipn_type: "invoice",
        txn_id: "txn-1",
        order_number: "payment-1",
        status: "pending_internal",
        source_amount: "25.00000000",
        source_currency: "USD",
        amount: "0.00042",
        currency: "BTC",
        invoice_total_sum: "0.00040",
        confirmations: 1,
        child_ids: ["txn-child"],
      }),
      secret,
    );

    expect(event).toMatchObject({
      transactionId: "txn-1",
      orderId: "payment-1",
      status: "pending internal",
      amount: "25.00000000",
      currency: "USD",
      cryptoCurrency: "BTC",
      cryptoAmount: "0.00040",
      receivedAmount: "0.00042",
    });
    expect(event.fingerprint).toMatch(/^[a-f\d]{64}$/);
  });

  it("rejects tampering before returning any event", () => {
    const body = signed({
      ipn_type: "invoice",
      txn_id: "txn-1",
      order_number: "payment-1",
      status: "completed",
      source_amount: "25.00000000",
      source_currency: "USD",
    });
    const tampered = Buffer.from(body.toString("utf8").replace("25.00000000", "250.00000000"));

    expect(() => verifyPlisioCallback(tampered, secret)).toThrowError(
      expect.objectContaining<Partial<PaymentProviderError>>({ code: "PAYMENT_CALLBACK_INVALID" }),
    );
  });

  it.each([
    ["amount", "0.00042", "0.0042"],
    ["status", "pending", "completed"],
    ["order_number", "payment-1", "payment-2"],
  ] as const)("rejects signed-body %s tampering", (field, original, replacement) => {
    const body = signed({
      ipn_type: "invoice",
      txn_id: "txn-1",
      order_number: "payment-1",
      status: "pending",
      source_amount: "25.00000000",
      source_currency: "USD",
      amount: "0.00042",
      currency: "BTC",
    });
    const parsed = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    expect(parsed[field]).toBe(original);
    parsed[field] = replacement;
    expect(() => verifyPlisioCallback(Buffer.from(JSON.stringify(parsed)), secret)).toThrowError(
      expect.objectContaining<Partial<PaymentProviderError>>({ code: "PAYMENT_CALLBACK_INVALID" }),
    );
  });

  it("rejects a missing signature and a non-invoice notification", () => {
    const unsigned = {
      ipn_type: "invoice",
      txn_id: "txn-1",
      order_number: "payment-1",
      status: "new",
    };
    expect(() => verifyPlisioCallback(Buffer.from(JSON.stringify(unsigned)), secret)).toThrowError(
      expect.objectContaining<Partial<PaymentProviderError>>({ code: "PAYMENT_CALLBACK_INVALID" }),
    );
    expect(() =>
      verifyPlisioCallback(signed({ ...unsigned, ipn_type: "cash_in" }), secret),
    ).toThrowError(
      expect.objectContaining<Partial<PaymentProviderError>>({ code: "PAYMENT_CALLBACK_INVALID" }),
    );
  });

  it("rejects malformed JSON and malformed hashes", () => {
    expect(() => verifyPlisioCallback(Buffer.from("{"), secret)).toThrow(PaymentProviderError);
    expect(() =>
      verifyPlisioCallback(
        Buffer.from(
          JSON.stringify({
            ipn_type: "invoice",
            txn_id: "txn-1",
            order_number: "payment-1",
            status: "new",
            verify_hash: "not-a-hash",
          }),
        ),
        secret,
      ),
    ).toThrow(PaymentProviderError);
  });
});
