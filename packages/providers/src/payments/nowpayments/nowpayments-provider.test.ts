import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { PaymentProviderError, type CreatePaymentInvoiceInput } from "../payment-provider.js";
import { NowPaymentsPaymentProvider } from "./nowpayments-provider.js";

const SECRET = "synthetic-ipn-secret-0000000000000000";

const urlOf = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
const pathOf = (input: Parameters<typeof fetch>[0]): string => new URL(urlOf(input)).pathname;

function build(
  responses: Record<string, () => Response>,
  overrides: { createEnabled?: boolean; email?: string; clock?: { value: number } } = {},
) {
  const clock = overrides.clock ?? { value: 0 };
  const fetchImplementation = vi.fn<typeof fetch>((input) => {
    const path = pathOf(input);
    const respond = responses[path];
    if (respond === undefined) return Promise.reject(new Error(`unexpected ${path}`));
    return Promise.resolve(respond());
  });
  const provider = new NowPaymentsPaymentProvider({
    baseUrl: "https://api.nowpayments.test",
    apiKey: "synthetic-api-key",
    ipnSecret: SECRET,
    ipnCallbackUrl: "https://api.example.test/api/v1/webhooks/payments/nowpayments",
    successUrl: "https://app.example.test/ok",
    cancelUrl: "https://app.example.test/cancel",
    isFixedRate: true,
    isFeePaidByUser: false,
    timeoutMilliseconds: 1_000,
    createEnabled: overrides.createEnabled ?? true,
    authEmail: overrides.email,
    authPassword: overrides.email === undefined ? undefined : "p",
    fetchImplementation,
    now: () => clock.value,
  });
  return { provider, fetchImplementation, clock };
}

const coins = (list: string[]) => () => new Response(JSON.stringify({ currencies: list }));
const created = () =>
  new Response(
    JSON.stringify({
      id: "11",
      order_id: "pay_1",
      price_amount: "9",
      price_currency: "usd",
      invoice_url: "https://nowpayments.io/payment/?iid=11",
    }),
    { status: 201 },
  );
const input: CreatePaymentInvoiceInput = {
  amount: "9.00",
  currency: "USD",
  orderId: "pay_1",
  publicCheckoutId: "chk_1",
  publicPaymentId: "pay_1",
  orderName: "Prop Venturas challenge",
  checkoutDeadline: new Date("2030-01-01T00:00:00.000Z"),
  payCurrencies: ["btc", "usdttrc20"],
  intentFingerprint: "fp",
};

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    if (error instanceof PaymentProviderError) return error.code;
    throw error;
  }
  return "NO_ERROR";
}

describe("NowPaymentsPaymentProvider", () => {
  it("identifies itself and reports honest capabilities", () => {
    const without = build({}).provider;
    expect(without.id).toBe("NOWPAYMENTS");
    expect(without.capabilities).toEqual({
      getInvoice: false,
      findInvoiceByOrderNumber: false,
      listPaymentsByInvoice: false,
      listMerchantCoins: true,
    });
    expect(build({}, { email: "m@example.test" }).provider.capabilities.listPaymentsByInvoice).toBe(
      true,
    );
  });

  it("never looks an invoice up by order number and has no invoice retrieval", async () => {
    const { provider, fetchImplementation } = build({});
    await expect(provider.findInvoiceByOrderNumber()).resolves.toBeNull();
    expect(await code(provider.getInvoice())).toBe("PAYMENT_PROVIDER_CAPABILITY_UNSUPPORTED");
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("refuses creation when disabled or when the allowlist is empty, without any request", async () => {
    const disabled = build({}, { createEnabled: false });
    expect(await code(disabled.provider.createInvoice(input))).toBe("PAYMENT_CREATION_DISABLED");
    const empty = build({});
    expect(await code(empty.provider.createInvoice({ ...input, payCurrencies: [] }))).toBe(
      "PAYMENT_CREATION_DISABLED",
    );
    expect(disabled.fetchImplementation).not.toHaveBeenCalled();
    expect(empty.fetchImplementation).not.toHaveBeenCalled();
  });

  it("fails closed when merchant coins are empty or outside the allowlist", async () => {
    const superset = build({ "/v1/merchant/coins": coins(["btc", "eth"]), "/v1/invoice": created });
    expect(await code(superset.provider.createInvoice(input))).toBe(
      "PAYMENT_PROVIDER_MERCHANT_COINS_MISMATCH",
    );
    const empty = build({ "/v1/merchant/coins": coins([]), "/v1/invoice": created });
    expect(await code(empty.provider.createInvoice(input))).toBe(
      "PAYMENT_PROVIDER_MERCHANT_COINS_MISMATCH",
    );
    for (const { fetchImplementation } of [superset, empty]) {
      expect(fetchImplementation.mock.calls.map(([url]) => pathOf(url))).toEqual([
        "/v1/merchant/coins",
      ]);
    }
  });

  it("creates when merchant coins are a subset of the allowlist and caches the preflight for five minutes", async () => {
    const clock = { value: 0 };
    const { provider, fetchImplementation } = build(
      { "/v1/merchant/coins": coins(["btc"]), "/v1/invoice": created },
      { clock },
    );
    const invoice = await provider.createInvoice(input);
    expect(invoice.providerInvoiceId).toBe("11");
    await provider.createInvoice(input);
    const paths = () => fetchImplementation.mock.calls.map(([url]) => pathOf(url));
    expect(paths().filter((path) => path === "/v1/merchant/coins")).toHaveLength(1);
    clock.value = 300_001;
    await provider.createInvoice(input);
    expect(paths().filter((path) => path === "/v1/merchant/coins")).toHaveLength(2);
  });

  it("shares one in-flight preflight between concurrent creations", async () => {
    const { provider, fetchImplementation } = build({
      "/v1/merchant/coins": coins(["btc"]),
      "/v1/invoice": created,
    });
    await Promise.all([provider.createInvoice(input), provider.createInvoice(input)]);
    const coinCalls = fetchImplementation.mock.calls.filter(
      ([url]) => pathOf(url) === "/v1/merchant/coins",
    );
    expect(coinCalls).toHaveLength(1);
  });

  it("maps merchant coins to supported currencies and verifies callbacks with its secret", async () => {
    const { provider } = build({ "/v1/merchant/coins": coins(["btc", "usdttrc20"]) });
    const currencies = await provider.listSupportedCurrencies();
    expect(currencies.map((item) => item.id)).toEqual(["btc", "usdttrc20"]);
    const text = '{"payment_id":1,"payment_status":"waiting"}';
    const signature = createHmac("sha512", SECRET).update(text).digest("hex");
    expect(provider.verifyCallback(Buffer.from(text), signature).transactionId).toBe("1");
    expect(() => provider.verifyCallback(Buffer.from(text), "0".repeat(128))).toThrow(
      PaymentProviderError,
    );
    expect(provider.normalizeStatus(" Partially_Paid ")).toBe("partially paid");
  });
});
