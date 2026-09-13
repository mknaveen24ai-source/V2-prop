import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { PaymentProviderError } from "../payment-provider.js";
import { BtcPayClient } from "./btcpay-client.js";
import { verifyBtcPayWebhook } from "./btcpay-webhook.js";

const SECRET = "webhook-secret";
const invoice = {
  id: "invoice-1",
  storeId: "store-1",
  amount: "16.00000000",
  currency: "USD",
  status: "New",
  checkoutLink: "https://pay.example.test/i/invoice-1",
  expirationTime: 1_900_000_000,
  metadata: { orderId: "payment-public-1" },
};

function client(fetchImplementation: typeof fetch, timeoutMilliseconds = 10_000) {
  return new BtcPayClient({
    baseUrl: "https://pay.example.test/",
    storeId: "store-1",
    apiKey: "api-key-secret",
    timeoutMilliseconds,
    fetchImplementation,
  });
}

function creationInput() {
  return {
    amount: "16.00000000",
    currency: "USD" as const,
    orderId: "payment-public-1",
    publicCheckoutId: "checkout-public-1",
    publicPaymentId: "payment-public-1",
    asset: "BTC" as const,
    network: "BITCOIN_MAINNET" as const,
    providerPaymentMethodId: "BTC-CHAIN",
  };
}

function webhookBody(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      deliveryId: "delivery-1",
      originalDeliveryId: null,
      isRedelivery: false,
      type: "InvoiceSettled",
      storeId: "store-1",
      invoiceId: "invoice-1",
      manuallyMarked: false,
      overPaid: false,
      ...overrides,
    }),
  );
}

function signature(rawBody: Buffer): string {
  return `sha256=${createHmac("sha256", SECRET).update(rawBody).digest("hex")}`;
}

describe("BTCPay Greenfield client", () => {
  it("creates a USD invoice with a decimal string, stable metadata and one exact payment method", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(invoice), { status: 200 }));
    await expect(client(fetchImplementation).createInvoice(creationInput())).resolves.toMatchObject(
      {
        id: "invoice-1",
        amount: "16.00000000",
        orderId: "payment-public-1",
      },
    );

    const [url, init] = fetchImplementation.mock.calls[0] ?? [];
    expect(url).toBe("https://pay.example.test/api/v1/stores/store-1/invoices");
    expect(init?.headers).toMatchObject({
      Authorization: "token api-key-secret",
      "Content-Type": "application/json",
    });
    if (typeof init?.body !== "string") throw new Error("Expected a JSON string request body");
    expect(JSON.parse(init.body)).toEqual({
      amount: "16.00000000",
      currency: "USD",
      metadata: {
        orderId: "payment-public-1",
        checkoutId: "checkout-public-1",
        paymentId: "payment-public-1",
      },
      checkout: { paymentMethods: ["BTC-CHAIN"], defaultPaymentMethod: "BTC-CHAIN" },
    });
  });

  it("queries the indexed orderId correlation without exposing credentials in the URL", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify([invoice]), { status: 200 }));
    await expect(
      client(fetchImplementation).findInvoicesByOrderId("payment public/1"),
    ).resolves.toHaveLength(1);
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe(
      "https://pay.example.test/api/v1/stores/store-1/invoices?orderId=payment+public%2F1",
    );
    const calledUrl = fetchImplementation.mock.calls[0]?.[0];
    if (typeof calledUrl !== "string") throw new Error("Expected a string request URL");
    expect(calledUrl).not.toContain("api-key-secret");
  });

  it("loads exact case-sensitive payment-method identities", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify([
          { paymentMethod: "BTC-CHAIN", due: "0", paymentMethodPaid: "0.0002" },
          { paymentMethodId: "USDT-TRON", due: "1", paymentMethodPaid: "2" },
          { paymentMethod: "USDT-Polygon", due: "0", paymentMethodPaid: "3" },
        ]),
        { status: 200 },
      ),
    );
    await expect(
      client(fetchImplementation).getInvoicePaymentMethods("invoice-1"),
    ).resolves.toEqual([
      { paymentMethodId: "BTC-CHAIN", due: "0", paid: "0.0002" },
      { paymentMethodId: "USDT-TRON", due: "1", paid: "2" },
      { paymentMethodId: "USDT-Polygon", due: "0", paid: "3" },
    ]);
  });

  it("preserves supported high-precision money strings without JavaScript Number conversion", async () => {
    const precise = "0.123456789012345678901234567890123456789";
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            paymentMethod: "BTC-CHAIN",
            rate: precise,
            paymentMethodPaid: precise,
            totalPaid: precise,
            due: "0.00123456",
            amount: "100.00000000",
            paymentMethodFee: precise,
          },
        ]),
        { status: 200 },
      ),
    );
    await expect(
      client(fetchImplementation).getInvoicePaymentMethods("invoice-1"),
    ).resolves.toEqual([{ paymentMethodId: "BTC-CHAIN", due: "0.00123456", paid: precise }]);
  });

  it.each(["rate", "paymentMethodPaid", "totalPaid", "due", "amount", "paymentMethodFee"])(
    "rejects a JSON numeric token for payment-method money field %s",
    async (field) => {
      const fetchImplementation = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response(
            JSON.stringify([{ paymentMethod: "BTC-CHAIN", due: "0", [field]: 0.00123456 }]),
            { status: 200 },
          ),
        );
      await expect(
        client(fetchImplementation).getInvoicePaymentMethods("invoice-1"),
      ).rejects.toMatchObject({ code: "PAYMENT_PROVIDER_BAD_RESPONSE" });
    },
  );

  it("accepts invoice money strings and rejects equivalent numeric and malformed tokens", async () => {
    const accepted = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ ...invoice, amount: "100.00000000", paidAmount: "0.00123456" }),
        {
          status: 200,
        },
      ),
    );
    await expect(client(accepted).getInvoice("invoice-1")).resolves.toMatchObject({
      amount: "100.00000000",
    });

    for (const invalid of [
      { ...invoice, amount: 100.0 },
      { ...invoice, paidAmount: 0.00123456 },
      { ...invoice, amount: "not-money" },
    ]) {
      const rejected = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify(invalid), { status: 200 }));
      await expect(client(rejected).getInvoice("invoice-1")).rejects.toMatchObject({
        code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      });
    }
  });

  it("aborts a bounded request and classifies create outcome as ambiguous", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockImplementation(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    await expect(
      client(fetchImplementation, 5).createInvoice(creationInput()),
    ).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_TIMEOUT",
      retryable: true,
      ambiguousCreate: true,
    });
  });

  it.each([401, 403])("normalizes HTTP %i without returning secret material", async (status) => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("denied", { status }));
    const error = await client(fetchImplementation)
      .getInvoice("invoice-1")
      .catch((value: unknown) => value);
    expect(error).toMatchObject({ code: "PAYMENT_PROVIDER_AUTHENTICATION_FAILED" });
    expect(String(error)).not.toContain("api-key-secret");
  });

  it("fails closed on malformed JSON and malformed invoice structure", async () => {
    const malformedJson = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("{", { status: 200 }));
    await expect(client(malformedJson).getInvoice("invoice-1")).rejects.toBeInstanceOf(
      PaymentProviderError,
    );

    const malformedInvoice = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ ...invoice, amount: 16 }), { status: 200 }));
    await expect(client(malformedInvoice).getInvoice("invoice-1")).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
    });
  });

  it("normalizes retryable server failure on invoice creation as ambiguous", async () => {
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("failed", { status: 503 }));
    await expect(client(fetchImplementation).createInvoice(creationInput())).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_RETRYABLE",
      retryable: true,
      ambiguousCreate: true,
    });
  });
});

describe("BTCPay raw-body webhook authentication", () => {
  it("accepts a valid raw-byte HMAC and returns only normalized envelope fields", () => {
    const rawBody = webhookBody();
    expect(verifyBtcPayWebhook(rawBody, signature(rawBody), SECRET)).toEqual({
      deliveryId: "delivery-1",
      originalDeliveryId: null,
      isRedelivery: false,
      type: "InvoiceSettled",
      storeId: "store-1",
      invoiceId: "invoice-1",
      manuallyMarked: false,
      overPaid: false,
    });
  });

  it("preserves signed manual and overpayment evidence and does not default missing evidence", () => {
    const flagged = webhookBody({ manuallyMarked: true, overPaid: true });
    expect(verifyBtcPayWebhook(flagged, signature(flagged), SECRET)).toMatchObject({
      manuallyMarked: true,
      overPaid: true,
    });

    const missing = webhookBody({ manuallyMarked: undefined, overPaid: undefined });
    expect(verifyBtcPayWebhook(missing, signature(missing), SECRET)).toMatchObject({
      manuallyMarked: undefined,
      overPaid: undefined,
    });
  });

  it("rejects invalid, malformed and wrong-length signatures", () => {
    const rawBody = webhookBody();
    for (const candidate of [
      undefined,
      "bad",
      "sha256=aa",
      `sha256=${"z".repeat(64)}`,
      `sha256=${"0".repeat(64)}`,
    ]) {
      expect(() => verifyBtcPayWebhook(rawBody, candidate, SECRET)).toThrow(
        "BTCPay webhook signature is invalid",
      );
    }
  });

  it("is sensitive to semantically equivalent whitespace changes", () => {
    const compact = webhookBody();
    const spaced = Buffer.from(JSON.stringify(JSON.parse(compact.toString()), null, 2));
    expect(() => verifyBtcPayWebhook(spaced, signature(compact), SECRET)).toThrow();
    expect(verifyBtcPayWebhook(spaced, signature(spaced), SECRET).deliveryId).toBe("delivery-1");
  });

  it("rejects authenticated malformed JSON and malformed envelopes", () => {
    const malformed = Buffer.from("{");
    expect(() => verifyBtcPayWebhook(malformed, signature(malformed), SECRET)).toThrow(
      "BTCPay webhook body is invalid",
    );
    const missing = webhookBody({ deliveryId: "" });
    expect(() => verifyBtcPayWebhook(missing, signature(missing), SECRET)).toThrow(
      "BTCPay webhook body is invalid",
    );
  });
});
