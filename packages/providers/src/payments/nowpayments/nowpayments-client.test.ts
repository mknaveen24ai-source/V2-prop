import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { PaymentProviderError, type CreatePaymentInvoiceInput } from "../payment-provider.js";
import { NowPaymentsClient, type NowPaymentsClientOptions } from "./nowpayments-client.js";

const API_KEY = "synthetic-api-key-do-not-leak-0000";

interface Recorded {
  readonly method: string;
  readonly url: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

type Handler = (request: Recorded, response: ServerResponse) => void;

const servers: Server[] = [];

async function start(handler: Handler): Promise<{ baseUrl: string; requests: Recorded[] }> {
  const requests: Recorded[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const recorded: Recorded = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(recorded);
      handler(recorded, response);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

const json = (response: ServerResponse, status: number, body: string): void => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(body);
};

function client(
  baseUrl: string,
  overrides: Partial<NowPaymentsClientOptions> = {},
): NowPaymentsClient {
  return new NowPaymentsClient({
    baseUrl,
    apiKey: API_KEY,
    ipnCallbackUrl: "https://api.example.test/api/v1/webhooks/payments/nowpayments",
    successUrl: "https://app.example.test/checkout/success",
    cancelUrl: "https://app.example.test/checkout/cancel",
    isFixedRate: true,
    isFeePaidByUser: false,
    timeoutMilliseconds: 2_000,
    ...overrides,
  });
}

const deadline = new Date("2030-01-01T00:00:00.000Z");
const input = (overrides: Partial<CreatePaymentInvoiceInput> = {}): CreatePaymentInvoiceInput => ({
  amount: "9.00",
  currency: "USD",
  orderId: "pay_0123456789abcdef",
  publicCheckoutId: "chk_1",
  publicPaymentId: "pay_0123456789abcdef",
  orderName: "Prop Venturas challenge",
  email: "trader@example.test",
  checkoutDeadline: deadline,
  payCurrencies: ["btc", "usdttrc20"],
  intentFingerprint: "fp-1",
  ...overrides,
});

const invoiceBody = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    id: "4522625843",
    order_id: "pay_0123456789abcdef",
    price_amount: "9",
    price_currency: "usd",
    pay_currency: null,
    invoice_url: "https://nowpayments.io/payment/?iid=4522625843",
    created_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });

const errorShape = (statusCode: number, code = "BAD_REQUEST"): string =>
  JSON.stringify({ status: false, statusCode, code, message: "synthetic" });

async function failure(promise: Promise<unknown>): Promise<PaymentProviderError> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof PaymentProviderError) return error;
    throw error;
  }
  throw new Error("expected PaymentProviderError");
}

describe("NP-A1 createInvoice request and mapping", () => {
  it("sends a header-only API key, a verbatim price token, ASCII text and no pay_currency or PII", async () => {
    const { baseUrl, requests } = await start((_request, response) =>
      json(response, 201, invoiceBody()),
    );
    const invoice = await client(baseUrl).createInvoice(input());
    const [request] = requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe("/v1/invoice");
    expect(request?.headers["x-api-key"]).toBe(API_KEY);
    expect(request?.url).not.toContain(API_KEY);
    const body = request?.body ?? "";
    expect(body.startsWith('{"price_amount":9.00,"price_currency":"usd",')).toBe(true);
    expect(body).not.toContain("pay_currency");
    expect(body).not.toContain("trader@example.test");
    expect(body).not.toContain("fp-1");
    expect(/^[\x20-\x7e]*$/.test(body)).toBe(true);
    const parsed = JSON.parse(body) as Record<string, unknown>;
    expect(parsed["order_id"]).toBe("pay_0123456789abcdef");
    expect(parsed["order_description"]).toBe("Prop Venturas order pay_01234567");
    expect(parsed["is_fixed_rate"]).toBe(true);
    expect(parsed["is_fee_paid_by_user"]).toBe(false);
    expect(parsed["ipn_callback_url"]).toBe(
      "https://api.example.test/api/v1/webhooks/payments/nowpayments",
    );
    expect(parsed["partially_paid_url"]).toBe("https://app.example.test/checkout/success");
    expect(invoice).toMatchObject({
      id: "4522625843",
      providerInvoiceId: "4522625843",
      orderId: "pay_0123456789abcdef",
      amount: "9",
      currency: "USD",
      checkoutLink: "https://nowpayments.io/payment/?iid=4522625843",
      validUntil: null,
      validUntilSource: "LOCAL_CHECKOUT",
    });
    expect(invoice.expiresAt).toBe(deadline);
  });

  it("writes eight-digit prices verbatim and accepts numeric-token price responses", async () => {
    const { baseUrl, requests } = await start((_request, response) =>
      json(response, 201, invoiceBody({ price_amount: 25.12345678 })),
    );
    const invoice = await client(baseUrl).createInvoice(input({ amount: "25.12345678" }));
    expect(requests[0]?.body.startsWith('{"price_amount":25.12345678,')).toBe(true);
    expect(invoice.amount).toBe("25.12345678");
  });

  it.each(["", "0", "0.00", "-1", "1e3", "1.123456789", "01", "9.", "12345678901234567", "abc"])(
    "refuses to send invalid amount %j",
    async (amount) => {
      const { baseUrl, requests } = await start((_request, response) =>
        json(response, 201, invoiceBody()),
      );
      const error = await failure(client(baseUrl).createInvoice(input({ amount })));
      expect(error.ambiguousCreate).toBe(false);
      expect(requests).toHaveLength(0);
    },
  );
});

describe("NP-A1 create classification table", () => {
  interface Row {
    readonly name: string;
    readonly status: number;
    readonly body: string;
    readonly code: string;
    readonly ambiguous: boolean;
  }
  const rows: readonly Row[] = [
    {
      name: "2xx invalid JSON",
      status: 201,
      body: "<html>",
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "2xx schema miss",
      status: 201,
      body: JSON.stringify({ id: "1" }),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "2xx order_id mismatch",
      status: 201,
      body: invoiceBody({ order_id: "other" }),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "2xx price mismatch",
      status: 201,
      body: invoiceBody({ price_amount: "10" }),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "2xx currency mismatch",
      status: 201,
      body: invoiceBody({ price_currency: "eur" }),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "2xx duplicate keys",
      status: 201,
      body: invoiceBody().replace('"id":"4522625843"', '"id":"1","id":"2"'),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "2xx precision beyond USD scale",
      status: 201,
      body: invoiceBody({ price_amount: "9.000000001" }),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    { name: "408", status: 408, body: "", code: "PAYMENT_PROVIDER_RETRYABLE", ambiguous: true },
    {
      name: "429",
      status: 429,
      body: errorShape(429),
      code: "PAYMENT_PROVIDER_RETRYABLE",
      ambiguous: true,
    },
    {
      name: "500",
      status: 500,
      body: errorShape(500),
      code: "PAYMENT_PROVIDER_RETRYABLE",
      ambiguous: true,
    },
    { name: "503", status: 503, body: "", code: "PAYMENT_PROVIDER_RETRYABLE", ambiguous: true },
    {
      name: "400 with error shape",
      status: 400,
      body: errorShape(400),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: false,
    },
    {
      name: "401 with error shape",
      status: 401,
      body: errorShape(401, "INVALID_API_KEY"),
      code: "PAYMENT_PROVIDER_AUTHENTICATION_FAILED",
      ambiguous: false,
    },
    {
      name: "403 with error shape",
      status: 403,
      body: errorShape(403),
      code: "PAYMENT_PROVIDER_AUTHENTICATION_FAILED",
      ambiguous: false,
    },
    {
      name: "404 with error shape",
      status: 404,
      body: errorShape(404, "NOT_FOUND"),
      code: "PAYMENT_PROVIDER_NOT_FOUND",
      ambiguous: false,
    },
    {
      name: "422 with error shape",
      status: 422,
      body: errorShape(422),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: false,
    },
    {
      name: "400 without error shape",
      status: 400,
      body: "<html>bad gateway</html>",
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "400 with a wrong shape",
      status: 400,
      body: JSON.stringify({ message: "x" }),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "unknown 4xx with error shape",
      status: 418,
      body: errorShape(418),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
    {
      name: "2xx other than 200/201",
      status: 202,
      body: invoiceBody(),
      code: "PAYMENT_PROVIDER_BAD_RESPONSE",
      ambiguous: true,
    },
  ];

  it.each(rows)("$name", async (row) => {
    const { baseUrl } = await start((_request, response) => json(response, row.status, row.body));
    const error = await failure(client(baseUrl).createInvoice(input()));
    expect(error.code).toBe(row.code);
    expect(error.ambiguousCreate).toBe(row.ambiguous);
    expect(error.message).not.toContain(API_KEY);
    expect(error.message).not.toContain("synthetic");
  });

  it.each([
    "http://nowpayments.io/payment/?iid=1",
    "https://evil.example/payment/?iid=1",
    "https://nowpayments.io.evil.example/payment/?iid=1",
    "https://user:pass@nowpayments.io/payment/?iid=1",
    "ftp://nowpayments.io/payment/?iid=1",
  ])("NP-FIX M2: refuses invoice_url %s as an ambiguous bad response", async (invoiceUrl) => {
    const { baseUrl } = await start((_request, response) =>
      json(response, 201, invoiceBody({ invoice_url: invoiceUrl })),
    );
    const error = await failure(client(baseUrl).createInvoice(input()));
    expect(error.code).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
    expect(error.ambiguousCreate).toBe(true);
  });

  it("NP-FIX M2: accepts an https subdomain of the provider host", async () => {
    const { baseUrl } = await start((_request, response) =>
      json(
        response,
        201,
        invoiceBody({ invoice_url: "https://sandbox.nowpayments.io/payment/?iid=1" }),
      ),
    );
    const invoice = await client(baseUrl).createInvoice(input());
    expect(invoice.checkoutLink).toBe("https://sandbox.nowpayments.io/payment/?iid=1");
  });

  it("classifies a connection failure as ambiguous and retryable without retaining the cause", async () => {
    const { baseUrl } = await start((_request, response) => response.destroy());
    const error = await failure(client(baseUrl).createInvoice(input()));
    expect(error.code).toBe("PAYMENT_PROVIDER_RETRYABLE");
    expect(error.ambiguousCreate).toBe(true);
    expect(error.retryable).toBe(true);
    expect(error.cause).toBeUndefined();
  });
});

describe("NP-B2 transport", () => {
  it("times out when the server never answers", async () => {
    const { baseUrl } = await start(() => undefined);
    const error = await failure(
      client(baseUrl, { timeoutMilliseconds: 80 }).createInvoice(input()),
    );
    expect(error.code).toBe("PAYMENT_PROVIDER_TIMEOUT");
    expect(error.ambiguousCreate).toBe(true);
    expect(error.retryable).toBe(true);
  });

  it("keeps the timeout armed while the body is read (slow body)", async () => {
    const { baseUrl } = await start((_request, response) => {
      response.writeHead(201, { "content-type": "application/json" });
      response.write('{"id":"1",');
      // The rest of the body never arrives.
    });
    const started = Date.now();
    const error = await failure(
      client(baseUrl, { timeoutMilliseconds: 150 }).createInvoice(input()),
    );
    expect(error.code).toBe("PAYMENT_PROVIDER_TIMEOUT");
    expect(error.ambiguousCreate).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("times out a slow body on a read call without the ambiguous-create flag", async () => {
    const { baseUrl } = await start((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write('{"currencies":[');
    });
    const error = await failure(client(baseUrl, { timeoutMilliseconds: 100 }).listMerchantCoins());
    expect(error.code).toBe("PAYMENT_PROVIDER_TIMEOUT");
    expect(error.ambiguousCreate).toBe(false);
  });

  it("caps the body by streamed size even without a content-length", async () => {
    const { baseUrl } = await start((_request, response) => {
      response.writeHead(201, { "content-type": "application/json" });
      response.write("x".repeat(600));
      response.end("x".repeat(600));
    });
    const error = await failure(
      client(baseUrl, { maxResponseBytes: 1_000 }).createInvoice(input()),
    );
    expect(error.code).toBe("PAYMENT_PROVIDER_RESPONSE_TOO_LARGE");
    expect(error.ambiguousCreate).toBe(true);
    expect(error.retryable).toBe(false);
  });

  it("rejects an oversize content-length up front on read calls", async () => {
    const { baseUrl } = await start((_request, response) =>
      json(response, 200, JSON.stringify({ currencies: ["btc"], pad: "y".repeat(2_000) })),
    );
    const error = await failure(client(baseUrl, { maxResponseBytes: 500 }).listMerchantCoins());
    expect(error.code).toBe("PAYMENT_PROVIDER_RESPONSE_TOO_LARGE");
    expect(error.ambiguousCreate).toBe(false);
  });

  it("refuses redirects and never follows them to another host", async () => {
    const target = await start((_request, response) => json(response, 201, invoiceBody()));
    const { baseUrl } = await start((_request, response) => {
      response.writeHead(307, { location: `${target.baseUrl}/v1/invoice` });
      response.end();
    });
    const error = await failure(client(baseUrl).createInvoice(input()));
    expect(error.code).toBe("PAYMENT_PROVIDER_RETRYABLE");
    expect(error.ambiguousCreate).toBe(true);
    expect(target.requests).toHaveLength(0);
  });

  it("rejects invalid UTF-8 bodies", async () => {
    const { baseUrl } = await start((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(Buffer.from([0x7b, 0xff, 0x7d]));
    });
    const error = await failure(client(baseUrl).listMerchantCoins());
    expect(error.code).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
  });

  it("rejects duplicate keys and too-deep documents in read responses", async () => {
    const duplicate = await start((_request, response) =>
      json(response, 200, '{"currencies":["btc"],"currencies":["eth"]}'),
    );
    expect((await failure(client(duplicate.baseUrl).listMerchantCoins())).code).toBe(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
    );
    const deep = await start((_request, response) =>
      json(response, 200, `{"currencies":[],"x":${"[".repeat(20)}${"]".repeat(20)}}`),
    );
    expect((await failure(client(deep.baseUrl).listMerchantCoins())).code).toBe(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
    );
  });
});

describe("NP-B1 payment evidence", () => {
  const paymentBody = (overrides: string[] = []): string => {
    const fields: Record<string, string> = {
      payment_id: "6249365965",
      payment_status: '"finished"',
      order_id: '"pay_0123456789abcdef"',
      price_amount: "9.00",
      price_currency: '"usd"',
      pay_currency: '"btc"',
      pay_amount: "0.17070286",
      actually_paid: "1.2e-7",
      invoice_id: "4522625843",
      parent_payment_id: "null",
      network: '"btc"',
      outcome_amount: "0.00000012",
      outcome_currency: '"btc"',
      updated_at: '"2026-01-01T00:05:00.000Z"',
    };
    for (const override of overrides) {
      const [key, ...value] = override.split("=");
      if (key !== undefined) fields[key] = value.join("=");
    }
    return `{${Object.entries(fields)
      .filter(([, value]) => value !== "DELETE")
      .map(([key, value]) => `"${key}":${value}`)
      .join(",")}}`;
  };

  it("maps authenticated evidence with exact tokens, expanded exponents and string ids", async () => {
    const { baseUrl, requests } = await start((_request, response) =>
      json(response, 200, paymentBody()),
    );
    const evidence = await client(baseUrl).getPaymentEvidence("6249365965");
    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe("/v1/payment/6249365965");
    expect(requests[0]?.headers["x-api-key"]).toBe(API_KEY);
    expect(requests[0]?.headers["authorization"]).toBeUndefined();
    expect(evidence).toMatchObject({
      providerPaymentId: "6249365965",
      providerInvoiceId: "4522625843",
      parentPaymentId: null,
      orderId: "pay_0123456789abcdef",
      status: "finished",
      priceAmount: "9",
      priceCurrency: "usd",
      payCurrency: "btc",
      network: "btc",
      payAmount: "0.17070286",
      actuallyPaid: "0.00000012",
      outcomeAmount: "0.00000012",
      actuallyPaidAtFiat: null,
    });
    expect(evidence.updatedAt?.toISOString()).toBe("2026-01-01T00:05:00.000Z");
    expect(evidence.evidenceHash).toMatch(/^[0-9a-f]{64}$/);
    const again = await client(baseUrl).getPaymentEvidence("6249365965");
    expect(again.evidenceHash).toBe(evidence.evidenceHash);
  });

  it("keeps ids above the safe-integer range exact and tolerates missing optional fields", async () => {
    const { baseUrl } = await start((_request, response) =>
      json(
        response,
        200,
        paymentBody([
          "payment_id=9007199254740993",
          "invoice_id=DELETE",
          "network=DELETE",
          "updated_at=DELETE",
        ]),
      ),
    );
    const evidence = await client(baseUrl).getPaymentEvidence("9007199254740993");
    expect(evidence.providerPaymentId).toBe("9007199254740993");
    expect(evidence.providerInvoiceId).toBeNull();
    expect(evidence.network).toBeNull();
    expect(evidence.updatedAt).toBeNull();
  });

  it("refuses unsupported precision, missing required fields and a mismatched identity", async () => {
    const precision = await start((_request, response) =>
      json(response, 200, paymentBody(["pay_amount=0.0000000000000000001"])),
    );
    expect((await failure(client(precision.baseUrl).getPaymentEvidence("6249365965"))).code).toBe(
      "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
    );
    const usdScale = await start((_request, response) =>
      json(response, 200, paymentBody(["price_amount=9.000000001"])),
    );
    expect((await failure(client(usdScale.baseUrl).getPaymentEvidence("6249365965"))).code).toBe(
      "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
    );
    const missing = await start((_request, response) =>
      json(response, 200, paymentBody(["actually_paid=DELETE"])),
    );
    expect((await failure(client(missing.baseUrl).getPaymentEvidence("6249365965"))).code).toBe(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
    );
    const other = await start((_request, response) =>
      json(response, 200, paymentBody(["payment_id=777"])),
    );
    expect((await failure(client(other.baseUrl).getPaymentEvidence("6249365965"))).code).toBe(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
    );
  });

  it("does not send a request for an unsafe payment id", async () => {
    const { baseUrl, requests } = await start((_request, response) =>
      json(response, 200, paymentBody()),
    );
    await failure(client(baseUrl).getPaymentEvidence("../v1/auth"));
    await failure(client(baseUrl).getPaymentEvidence(""));
    expect(requests).toHaveLength(0);
  });

  it.each([
    [401, "PAYMENT_PROVIDER_AUTHENTICATION_FAILED", false],
    [403, "PAYMENT_PROVIDER_AUTHENTICATION_FAILED", false],
    [404, "PAYMENT_PROVIDER_NOT_FOUND", false],
    [400, "PAYMENT_PROVIDER_BAD_RESPONSE", false],
    [408, "PAYMENT_PROVIDER_RETRYABLE", true],
    [429, "PAYMENT_PROVIDER_RETRYABLE", true],
    [500, "PAYMENT_PROVIDER_RETRYABLE", true],
  ] as const)("read call HTTP %i is never an ambiguous create", async (status, code, retryable) => {
    const { baseUrl } = await start((_request, response) =>
      json(response, status, errorShape(status)),
    );
    const error = await failure(client(baseUrl).getPaymentEvidence("6249365965"));
    expect(error.code).toBe(code);
    expect(error.retryable).toBe(retryable);
    expect(error.ambiguousCreate).toBe(false);
  });
});

describe("NP-A1 merchant coins and payment listing", () => {
  it("lists merchant coins", async () => {
    const { baseUrl, requests } = await start((_request, response) =>
      json(response, 200, '{"currencies":["btc","usdttrc20"]}'),
    );
    await expect(client(baseUrl).listMerchantCoins()).resolves.toEqual(["btc", "usdttrc20"]);
    expect(requests[0]?.url).toBe("/v1/merchant/coins");
  });

  it("reports the capability as unsupported without credentials and sends nothing", async () => {
    const { baseUrl, requests } = await start((_request, response) => json(response, 200, "{}"));
    const unauthenticated = client(baseUrl);
    expect(unauthenticated.hasListingCredentials).toBe(false);
    const error = await failure(unauthenticated.listPaymentsByInvoice("4522625843"));
    expect(error.code).toBe("PAYMENT_PROVIDER_CAPABILITY_UNSUPPORTED");
    expect(requests).toHaveLength(0);
  });

  const listing = (rows: unknown[], extra: Record<string, unknown> = {}): string =>
    JSON.stringify({
      data: rows,
      limit: 500,
      page: 0,
      pagesCount: 1,
      total: rows.length,
      ...extra,
    });

  it("uses a cached single-flight JWT, a bearer plus API key, and re-applies the invoice filter", async () => {
    let clock = 1_000_000;
    const { baseUrl, requests } = await start((request, response) => {
      if (request.url === "/v1/auth") return json(response, 200, '{"token":"jwt-synthetic-1"}');
      return json(
        response,
        200,
        listing([
          {
            payment_id: 11,
            invoice_id: 4522625843,
            payment_status: "finished",
            price_amount: 9.0,
            pay_amount: 0.001,
            actually_paid: 0.001,
            outcome_amount: 0.001,
          },
          { payment_id: 12, invoice_id: 999, payment_status: "finished" },
          {
            payment_id: 13,
            invoice_id: null,
            parent_payment_id: 11,
            origin_type: "REPEATED",
            payment_status: "partially_paid",
          },
          { payment_id: 14, invoice_id: null, payment_status: "waiting" },
        ]),
      );
    });
    const instance = client(baseUrl, {
      authEmail: "merchant@example.test",
      authPassword: "synthetic-password",
      now: () => clock,
    });
    expect(instance.hasListingCredentials).toBe(true);
    const [first] = await Promise.all([
      instance.listPaymentsByInvoice("4522625843"),
      instance.listPaymentsByInvoice("4522625843"),
    ]);
    expect(first.map((row) => row.providerPaymentId)).toEqual(["11", "13"]);
    expect(first[0]).toMatchObject({
      priceAmount: "9",
      payAmount: "0.001",
      providerInvoiceId: "4522625843",
    });
    expect(first[1]).toMatchObject({ parentPaymentId: "11", originType: "REPEATED" });
    expect(requests.filter((request) => request.url === "/v1/auth")).toHaveLength(1);
    const authRequest = requests.find((request) => request.url === "/v1/auth");
    expect(JSON.parse(authRequest?.body ?? "{}")).toEqual({
      email: "merchant@example.test",
      password: "synthetic-password",
    });
    const listRequest = requests.find((request) => request.url.startsWith("/v1/payment/"));
    expect(listRequest?.headers["authorization"]).toBe("Bearer jwt-synthetic-1");
    expect(listRequest?.headers["x-api-key"]).toBe(API_KEY);
    expect(listRequest?.url).toContain("invoiceId=4522625843");
    expect(listRequest?.url).toContain("invoiceid=4522625843");
    expect(listRequest?.url).toContain("limit=500");

    await instance.listPaymentsByInvoice("4522625843");
    expect(requests.filter((request) => request.url === "/v1/auth")).toHaveLength(1);
    clock += 240_001;
    await instance.listPaymentsByInvoice("4522625843");
    expect(requests.filter((request) => request.url === "/v1/auth")).toHaveLength(2);
  });

  it("follows pagination and refuses an incomplete listing", async () => {
    const pages = await start((request, response) => {
      if (request.url === "/v1/auth") return json(response, 200, '{"token":"t"}');
      const page = Number(new URL(request.url, "http://x").searchParams.get("page"));
      return json(
        response,
        200,
        listing([{ payment_id: 100 + page, invoice_id: "4522625843", payment_status: "waiting" }], {
          page,
          pagesCount: 2,
        }),
      );
    });
    const credentials = { authEmail: "e@example.test", authPassword: "p" };
    const result = await client(pages.baseUrl, credentials).listPaymentsByInvoice("4522625843");
    expect(result.map((row) => row.providerPaymentId)).toEqual(["100", "101"]);

    const endless = await start((request, response) => {
      if (request.url === "/v1/auth") return json(response, 200, '{"token":"t"}');
      return json(response, 200, listing([], { pagesCount: 1000 }));
    });
    const error = await failure(
      client(endless.baseUrl, credentials).listPaymentsByInvoice("4522625843"),
    );
    expect(error.code).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
  });

  it("maps a rejected authentication to an authentication failure", async () => {
    const { baseUrl } = await start((_request, response) => json(response, 401, errorShape(401)));
    const error = await failure(
      client(baseUrl, { authEmail: "e@example.test", authPassword: "p" }).listPaymentsByInvoice(
        "1",
      ),
    );
    expect(error.code).toBe("PAYMENT_PROVIDER_AUTHENTICATION_FAILED");
    expect(error.message).not.toContain("p");
  });
});
