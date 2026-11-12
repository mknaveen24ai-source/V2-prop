import { describe, expect, it } from "vitest";
import { firstProduct, idem } from "../lib/fixtures.mjs";
import {
  PUBLIC_MOCK_SECRET,
  fakeScenarios,
  ipnPayload,
  mockSecret,
  nowpaymentsClient,
  nowpaymentsIpnSecret,
  postIpn,
  putFakePayment,
  reconcileNow,
  settleViaFake,
  signIpn,
  signedIpn,
} from "../lib/payments.mjs";
import { loginTrader, sql, state } from "../lib/stack.mjs";

/** Creates a subscription and an awaiting payment on the mock (`api`) or NOWPayments API instance. */
async function awaitingPayment(base = "api") {
  const trader = await loginTrader();
  // The mock API is reached through Caddy; the NOWPayments instance directly with the same cookies.
  const client = base === "apiNowpayments" ? nowpaymentsClient(trader) : trader.client;
  const product = await firstProduct(client);
  const subscription = (
    await client.post(
      "/api/v1/billing/subscriptions",
      { productId: product.id, weeks: 1, acceptCheckoutPolicies: true },
      idem(),
    )
  ).json.data;
  const response = await client.post(
    `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
    {},
    idem(),
  );
  if (response.status !== 201) throw new Error(`payment ${response.status} ${response.text}`);
  // An unbound intent can never fulfil, so a negative test on it would pass for the wrong reason.
  if (response.json.data.status !== "AWAITING_PAYMENT")
    throw new Error(`payment not bound to a provider invoice: status=${response.json.data.status}`);
  return { trader, client, payment: response.json.data };
}

const refused = (response) => {
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
};
const challengesOf = async (userId) =>
  (await sql("SELECT count(*)::int AS n FROM challenges WHERE user_id=$1", [userId]))[0].n;
const paymentStatus = (client, id) =>
  client.get(`/api/v1/billing/payments/${id}`).then((r) => r.json?.data?.status);
const mockIpn = (payment, secret = mockSecret(), extra = {}) =>
  signedIpn(
    {
      ...ipnPayload({
        paymentId: `mock-${payment.paymentId}`,
        orderId: payment.paymentId,
        priceAmount: payment.amount,
      }),
      ...extra,
    },
    secret,
  );

describe("[Webhooks] mock provider path (HMAC-SHA512 IPN, no settlement evidence)", () => {
  it("rejects an IPN signed with a wrong secret and grants nothing", async () => {
    const { trader, payment } = await awaitingPayment();
    const { body, signature } = mockIpn(payment, "attacker-guess");
    const response = await postIpn(state.urls.api, body, signature);
    expect(response.status).toBe(401);
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("rejects a missing, malformed or tampered signature", async () => {
    const { trader, payment } = await awaitingPayment();
    const { body, signature } = mockIpn(payment);
    refused(await postIpn(state.urls.api, body, undefined));
    refused(await postIpn(state.urls.api, body, "not-a-signature"));
    refused(await postIpn(state.urls.api, body, signature.slice(0, 127)));
    const tampered = JSON.stringify({ ...JSON.parse(body), price_amount: "0.01" });
    const response = await postIpn(state.urls.api, tampered, signature);
    expect(response.status).toBe(401);
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  // Phase 02 recorded this as an expected failure; S-03 (Phase 03) makes it pass.
  it("[S-03] an IPN signed with the repository's public mock secret does not settle a payment", async () => {
    const { trader, payment } = await awaitingPayment();
    const { body, signature } = mockIpn(payment, PUBLIC_MOCK_SECRET);
    await postIpn(state.urls.api, body, signature);
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("a validly signed IPN is only a trigger: without provider evidence nothing is granted", async () => {
    const { trader, payment } = await awaitingPayment();
    const { body, signature } = mockIpn(payment);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => postIpn(state.urls.api, body, signature)),
    );
    expect(responses.every((r) => r.status < 500)).toBe(true);
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("a signed IPN whose order id belongs to another payment grants nothing to either user", async () => {
    const a = await awaitingPayment();
    const b = await awaitingPayment();
    const { body, signature } = signedIpn(
      ipnPayload({
        paymentId: `mock-${a.payment.paymentId}`,
        orderId: b.payment.paymentId,
        priceAmount: a.payment.amount,
      }),
      mockSecret(),
    );
    await postIpn(state.urls.api, body, signature);
    expect(await challengesOf(a.trader.userId)).toBe(0);
    expect(await challengesOf(b.trader.userId)).toBe(0);
  });

  it("an oversized IPN body is refused without a 5xx", async () => {
    const body = JSON.stringify({ padding: "x".repeat(2_000_000) });
    const response = await postIpn(state.urls.api, body, signIpn(body, mockSecret()));
    refused(response);
  });
});

describe("[Webhooks] NOWPayments provider path (fake NOWPayments API, real verification and retrieval)", () => {
  const settle = async (scenario = "finished", extra = {}) => {
    const context = await awaitingPayment("apiNowpayments");
    const result = await settleViaFake(context.payment, scenario, extra);
    return { ...context, ...result };
  };

  it("the public mock secret and an unrelated secret are rejected", async () => {
    const { trader, payment } = await awaitingPayment("apiNowpayments");
    await fakeScenarios.finished(payment.paymentId);
    const payload = ipnPayload({
      paymentId: "5999999999",
      orderId: payment.paymentId,
      priceAmount: payment.amount,
    });
    for (const secret of [PUBLIC_MOCK_SECRET, mockSecret(), "attacker-guess"]) {
      const { body, signature } = signedIpn(payload, secret);
      expect((await postIpn(state.urls.apiNowpayments, body, signature)).status).toBe(401);
    }
    await reconcileNow();
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it.each([
    "SORTED_RECURSIVE_JS_NUMBERS",
    "SORTED_RECURSIVE_RAW_TOKENS",
    "SORTED_TOP_LEVEL_JS_NUMBERS",
  ])("a tampered body is rejected under the %s profile", async (profile) => {
    const { payment } = await awaitingPayment("apiNowpayments");
    const { body, signature } = signedIpn(
      ipnPayload({
        paymentId: "5999999998",
        orderId: payment.paymentId,
        priceAmount: payment.amount,
      }),
      nowpaymentsIpnSecret(),
      profile,
    );
    const tampered = JSON.stringify({ ...JSON.parse(body), actually_paid: "9.99999999" });
    expect((await postIpn(state.urls.apiNowpayments, tampered, signature)).status).toBe(401);
  });

  it("a correctly signed finished payment fulfils once; replays do not double-grant", async () => {
    const { trader, payment, body, signature } = await settle();
    const replays = await Promise.all(
      Array.from({ length: 5 }, () => postIpn(state.urls.apiNowpayments, body, signature)),
    );
    expect(replays.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    await reconcileNow();
    await reconcileNow();
    expect(await challengesOf(trader.userId)).toBe(1);
    expect(await paymentStatus(trader.client, payment.paymentId)).not.toBe("AWAITING_PAYMENT");
  });

  it("a signed IPN claiming finished does not settle while the provider still says waiting", async () => {
    const { trader, payment } = await awaitingPayment("apiNowpayments");
    const record = await putFakePayment({
      order_id: payment.paymentId,
      payment_status: "waiting",
      actually_paid: "0",
    });
    const { body, signature } = signedIpn(
      ipnPayload({
        paymentId: record.payment_id,
        orderId: payment.paymentId,
        invoiceId: record.invoice_id,
        status: "finished",
        priceAmount: record.price_amount,
      }),
    );
    expect((await postIpn(state.urls.apiNowpayments, body, signature)).status).toBe(200);
    await reconcileNow();
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("a provider record with a different USD price grants nothing", async () => {
    const context = await awaitingPayment("apiNowpayments");
    const { response } = await settleViaFake(context.payment, "finished", {
      price_amount: "1.00000000",
    });
    expect(response.status).toBeLessThan(500);
    await reconcileNow();
    expect(await challengesOf(context.trader.userId)).toBe(0);
  });

  it.each([
    ["underpaid-finished", "underpaidFinished"],
    ["partially_paid", "partiallyPaid"],
  ])("a %s provider payment goes to review and grants nothing", async (_label, scenario) => {
    const { trader } = await settle(scenario);
    await reconcileNow();
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("two provider payments under one invoice (duplicate) are held for review, never summed", async () => {
    const { trader, payment, record } = await settle("finished");
    const second = await fakeScenarios.finished(payment.paymentId, {
      invoice_id: record.invoice_id,
    });
    const { body, signature } = signedIpn(
      ipnPayload({
        paymentId: second.payment_id,
        orderId: payment.paymentId,
        invoiceId: second.invoice_id,
        priceAmount: second.price_amount,
      }),
    );
    await postIpn(state.urls.apiNowpayments, body, signature);
    await reconcileNow();
    expect(await challengesOf(trader.userId)).toBeLessThanOrEqual(1);
  });

  it("a repeated-deposit child payment never completes a purchase on its own", async () => {
    const context = await awaitingPayment("apiNowpayments");
    const parent = await fakeScenarios.partiallyPaid(context.payment.paymentId);
    const child = await fakeScenarios.child(context.payment.paymentId, parent.payment_id, {
      invoice_id: parent.invoice_id,
    });
    for (const record of [parent, child]) {
      const { body, signature } = signedIpn(
        ipnPayload({
          paymentId: record.payment_id,
          orderId: context.payment.paymentId,
          invoiceId: record.invoice_id,
          status: record.payment_status,
          priceAmount: record.price_amount,
          actuallyPaid: record.actually_paid,
          parentPaymentId: record.parent_payment_id,
        }),
      );
      await postIpn(state.urls.apiNowpayments, body, signature);
    }
    await reconcileNow();
    expect(await challengesOf(context.trader.userId)).toBe(0);
  });

  it("an oversized IPN body is refused without a 5xx", async () => {
    const body = JSON.stringify({ padding: "x".repeat(2_000_000) });
    refused(await postIpn(state.urls.apiNowpayments, body, signIpn(body, nowpaymentsIpnSecret())));
  });
});
