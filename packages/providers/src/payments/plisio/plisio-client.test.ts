import { describe, expect, it, vi } from "vitest";
import { PaymentProviderError } from "../payment-provider.js";
import { PlisioClient } from "./plisio-client.js";

function client(fetchImplementation: typeof fetch) {
  return new PlisioClient({
    baseUrl: "https://api.plisio.net/api/v1/",
    apiKey: "secret-key",
    callbackUrl: "https://api.example.test/api/v1/webhooks/payments/plisio",
    successUrl: "https://trader.example.test/checkout/success",
    failureUrl: "https://trader.example.test/checkout/failure",
    expireMinutes: 60,
    allowedPsysCids: ["BTC", "USDT_TRX"],
    timeoutMilliseconds: 1_000,
    fetchImplementation,
  });
}

const invoiceInput = {
  amount: "25.00000000",
  currency: "USD" as const,
  orderId: "payment-1",
  publicCheckoutId: "checkout-1",
  publicPaymentId: "payment-1",
  orderName: "Prop Venturas challenge",
};

describe("PlisioClient", () => {
  it("creates an idempotently correlated hosted invoice with JSON callbacks", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: { txn_id: "txn-1", invoice_url: "https://plisio.net/invoice/txn-1" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const invoice = await client(fetchImplementation).createInvoice(invoiceInput);

    expect(invoice).toMatchObject({ id: "txn-1", orderId: "payment-1", status: "new" });
    const request = fetchImplementation.mock.calls[0]?.[0];
    if (request === undefined) throw new Error("Expected Plisio request");
    const url = request instanceof Request ? new URL(request.url) : new URL(request);
    expect(url.pathname).toBe("/api/v1/invoices/new");
    expect(url.searchParams.get("order_number")).toBe("payment-1");
    expect(url.searchParams.get("return_existing")).toBe("true");
    expect(url.searchParams.get("callback_url")).toContain("json=true");
    expect(url.searchParams.get("allowed_psys_cids")).toBe("BTC,USDT_TRX");
  });

  it("rejects a malformed success response without accepting a partial invoice", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ status: "success", data: { txn_id: "txn-1" } }), {
        status: 200,
      }),
    );

    await expect(client(fetchImplementation).createInvoice(invoiceInput)).rejects.toMatchObject({
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      retryable: false,
      ambiguousCreate: false,
    });
  });

  it.each([
    [400, "PAYMENT_PROVIDER_BAD_RESPONSE", false, false],
    [401, "PAYMENT_PROVIDER_AUTHENTICATION_FAILED", false, false],
    [422, "PAYMENT_PROVIDER_BAD_RESPONSE", false, false],
    [500, "PAYMENT_PROVIDER_RETRYABLE", true, true],
  ] as const)(
    "classifies create HTTP %s without exposing provider response internals",
    async (status, code, retryable, ambiguousCreate) => {
      const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: "error",
            data: { message: "api_key=secret-key internal provider detail" },
          }),
          { status },
        ),
      );
      const error: unknown = await client(fetchImplementation)
        .createInvoice(invoiceInput)
        .catch((value: unknown) => value);

      expect(error).toMatchObject({ code, retryable, ambiguousCreate });
      expect(String(error)).not.toContain("secret-key");
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    },
  );

  it("classifies an ambiguous create timeout without retaining a credential-bearing cause", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockRejectedValue(
      Object.assign(new Error("request https://api.plisio.net?api_key=secret-key"), {
        name: "AbortError",
      }),
    );
    const error = await client(fetchImplementation)
      .createInvoice(invoiceInput)
      .catch((value: unknown) => value);

    expect(error).toBeInstanceOf(PaymentProviderError);
    expect(error).toMatchObject({ code: "PAYMENT_PROVIDER_TIMEOUT", ambiguousCreate: true });
    expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    expect(String(error)).not.toContain("secret-key");
  });

  it("finds an ambiguous create by immutable order number and maps invoice-family evidence", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: {
            operations: [
              {
                id: "txn-child",
                status: "completed",
                amount: "0.00042",
                actual_sum: "0.00042",
                psys_cid: "BTC",
                source_amount: "25.00000000",
                source_currency: "USD",
                parent_id: "txn-root",
                child_ids: [],
                expire_at_utc: 1_800_000_000,
                created_at_utc: 1_700_000_000,
                params: {
                  order_number: "payment-1",
                  source_amount: "25.00000000",
                  source_currency: "USD",
                  amount: "0.00040",
                  currency: "BTC",
                },
              },
            ],
          },
        }),
        { status: 200 },
      ),
    );

    await expect(
      client(fetchImplementation).findInvoiceByOrderNumber("payment-1"),
    ).resolves.toMatchObject({
      id: "txn-child",
      orderId: "payment-1",
      parentId: "txn-root",
      amount: "25.00000000",
      cryptoAmount: "0.00040",
      receivedAmount: "0.00042",
      cryptoCurrency: "BTC",
      status: "completed",
    });
    const request = fetchImplementation.mock.calls[0]?.[0];
    if (request === undefined) throw new Error("Expected Plisio request");
    const url = request instanceof Request ? new URL(request.url) : new URL(request);
    expect(url.pathname).toBe("/api/v1/operations");
    expect(url.searchParams.get("search")).toBe("payment-1");
  });

  it("maps provider currency visibility and maintenance facts without hardcoding coins", async () => {
    const fetchImplementation = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: "success",
          data: [
            {
              cid: "BTC",
              name: "Bitcoin",
              hidden: 0,
              maintenance: false,
              min_sum_in: "0.0001",
              precision: "8",
            },
            {
              cid: "USDT_TRX",
              name: "Tether TRC-20",
              hidden: "1",
              maintenance: "true",
              min_sum_in: "1",
              precision: 6,
            },
          ],
        }),
        { status: 200 },
      ),
    );

    await expect(client(fetchImplementation).listSupportedCurrencies()).resolves.toEqual([
      {
        id: "BTC",
        name: "Bitcoin",
        hidden: false,
        maintenance: false,
        minimum: "0.0001",
        precision: 8,
      },
      {
        id: "USDT_TRX",
        name: "Tether TRC-20",
        hidden: true,
        maintenance: true,
        minimum: "1",
        precision: 6,
      },
    ]);
  });
});
