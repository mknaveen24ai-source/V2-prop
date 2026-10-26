import { describe, expect, it } from "vitest";
import { firstProduct, idem } from "../lib/fixtures.mjs";
import {
  completedPayload,
  postCallback,
  mockSecret,
  PUBLIC_MOCK_SECRET,
  signedCallback,
} from "../lib/payments.mjs";
import { loginTrader, sql, state } from "../lib/stack.mjs";

async function awaitingPayment(base = "api") {
  const trader = await loginTrader();
  // Plisio-path instance is not behind Caddy; talk to it directly with the same cookies.
  if (base === "apiPlisio")
    ((trader.client.base = state.urls.apiPlisio), (trader.client.host = undefined));
  const product = await firstProduct(trader.client);
  const subscription = (
    await trader.client.post(
      "/api/v1/billing/subscriptions",
      { productId: product.id, acceptCheckoutPolicies: true },
      idem(),
    )
  ).json.data;
  const response = await trader.client.post(
    `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
    {},
    idem(),
  );
  if (response.status !== 201) throw new Error(`payment ${response.status} ${response.text}`);
  return { trader, payment: response.json.data };
}

const rejected = (response) => {
  expect(response.status).toBe(409);
  expect(response.json?.error?.code).toBe("PAYMENT_CALLBACK_INVALID");
};
const challengesOf = async (userId) =>
  (await sql("SELECT count(*)::int AS n FROM challenges WHERE user_id=$1", [userId]))[0].n;
const paymentStatus = (client, id) =>
  client.get(`/api/v1/billing/payments/${id}`).then((r) => r.json?.data?.status);

describe("[Webhooks] mock provider path", () => {
  it("rejects a callback signed with a wrong secret and grants nothing", async () => {
    const { trader, payment } = await awaitingPayment();
    const body = signedCallback(
      completedPayload({
        txnId: `mock-${payment.paymentId}`,
        orderNumber: payment.paymentId,
        amount: payment.amount,
      }),
      "attacker-guess",
    );
    rejected(await postCallback(state.urls.api, body));
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("rejects an unsigned / tampered body", async () => {
    const { payment } = await awaitingPayment();
    const signed = JSON.parse(
      signedCallback(
        completedPayload({
          txnId: `mock-${payment.paymentId}`,
          orderNumber: payment.paymentId,
          amount: payment.amount,
        }),
        mockSecret(),
      ),
    );
    rejected(
      await postCallback(state.urls.api, JSON.stringify({ ...signed, source_amount: "0.01" })),
    );
    const { verify_hash: _drop, ...unsigned } = signed;
    expect((await postCallback(state.urls.api, JSON.stringify(unsigned))).json?.error?.code).toBe(
      "PAYMENT_CALLBACK_INVALID",
    );
  });

  // Phase 02 recorded this as an expected failure; S-03 (Phase 03) makes it pass.
  it("[S-03] a callback signed with the repository's public mock secret does not settle a payment", async () => {
    const { trader, payment } = await awaitingPayment();
    const body = signedCallback(
      completedPayload({
        txnId: `mock-${payment.paymentId}`,
        orderNumber: payment.paymentId,
        amount: payment.amount,
      }),
      PUBLIC_MOCK_SECRET,
    );
    await postCallback(state.urls.caddyTrader, body, {
      host: new URL(state.origins.trader).host,
    });
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("a replayed valid callback fulfils exactly once", async () => {
    const { trader, payment } = await awaitingPayment();
    const body = signedCallback(
      completedPayload({
        txnId: `mock-${payment.paymentId}`,
        orderNumber: payment.paymentId,
        amount: payment.amount,
      }),
      mockSecret(),
    );
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => postCallback(state.urls.api, body)),
    );
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(await postCallback(state.urls.api, body)).toMatchObject({ status: 200 });
    expect(await challengesOf(trader.userId)).toBe(1);
  });

  it("duplicate completed events with different fingerprints still fulfil once", async () => {
    const { trader, payment } = await awaitingPayment();
    const base = completedPayload({
      txnId: `mock-${payment.paymentId}`,
      orderNumber: payment.paymentId,
      amount: payment.amount,
    });
    const bodies = [6, 7, 8, 9, 10].map((confirmations) =>
      signedCallback({ ...base, confirmations }, mockSecret()),
    );
    await Promise.all(bodies.map((body) => postCallback(state.urls.api, body)));
    expect(await challengesOf(trader.userId)).toBe(1);
  });

  it("out-of-order: a late 'new'/'expired' after 'completed' does not revert or double-grant", async () => {
    const { trader, payment } = await awaitingPayment();
    const base = completedPayload({
      txnId: `mock-${payment.paymentId}`,
      orderNumber: payment.paymentId,
      amount: payment.amount,
    });
    await postCallback(state.urls.api, signedCallback(base, mockSecret()));
    const before = await paymentStatus(trader.client, payment.paymentId);
    for (const status of ["new", "pending", "expired", "cancelled"])
      await postCallback(state.urls.api, signedCallback({ ...base, status }, mockSecret()));
    expect(await paymentStatus(trader.client, payment.paymentId)).toBe(before);
    expect(await challengesOf(trader.userId)).toBe(1);
  });

  it.each([
    ["under-paid amount", { amount: "8.99999999" }],
    ["over-paid amount", { amount: "9.00000001" }],
    ["currency swap", { currency: "EUR" }],
  ])("%s goes to review and grants nothing", async (_label, change) => {
    const { trader, payment } = await awaitingPayment();
    const body = signedCallback(
      completedPayload({
        txnId: `mock-${payment.paymentId}`,
        orderNumber: payment.paymentId,
        amount: change.amount ?? payment.amount,
        currency: change.currency ?? "USD",
      }),
      mockSecret(),
    );
    const response = await postCallback(state.urls.api, body);
    expect(response.status).toBeLessThan(500);
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("an order number that belongs to a different payment grants nothing to either user", async () => {
    const a = await awaitingPayment();
    const b = await awaitingPayment();
    const body = signedCallback(
      completedPayload({
        txnId: `mock-${a.payment.paymentId}`,
        orderNumber: b.payment.paymentId,
        amount: a.payment.amount,
      }),
      mockSecret(),
    );
    await postCallback(state.urls.api, body);
    expect(await challengesOf(a.trader.userId)).toBe(0);
    expect(await challengesOf(b.trader.userId)).toBe(0);
  });

  it("an oversized callback body is refused without a 5xx", async () => {
    const response = await postCallback(
      state.urls.api,
      JSON.stringify({ padding: "x".repeat(2_000_000) }),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});

describe("[Webhooks] Plisio provider path (fake Plisio API, real verification)", () => {
  const key = "fake-plisio-key-for-local-security-tests";
  const plisioPayload = async () => {
    const { trader, payment } = await awaitingPayment("apiPlisio");
    const invoices = await (await fetch(`${state.urls.fakePlisio}/__invoices`)).json();
    const invoice = invoices.find((i) => i.params.order_number === payment.paymentId);
    return {
      trader,
      payment,
      base: completedPayload({
        txnId: invoice.txn_id,
        orderNumber: payment.paymentId,
        amount: payment.amount,
      }),
    };
  };

  it("the public mock secret is rejected on the Plisio path", async () => {
    const { trader, base } = await plisioPayload();
    rejected(await postCallback(state.urls.apiPlisio, signedCallback(base, PUBLIC_MOCK_SECRET)));
    expect(await challengesOf(trader.userId)).toBe(0);
  });

  it("a correctly signed callback fulfils once; replays do not double-grant", async () => {
    const { trader, base } = await plisioPayload();
    const body = signedCallback(base, key);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => postCallback(state.urls.apiPlisio, body)),
    );
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await challengesOf(trader.userId)).toBe(1);
  });

  it.each([
    ["amount", { source_amount: "1.00000000" }],
    ["currency", { source_currency: "EUR" }],
  ])("a correctly signed %s mismatch grants nothing", async (_label, change) => {
    const { trader, base } = await plisioPayload();
    const response = await postCallback(
      state.urls.apiPlisio,
      signedCallback({ ...base, ...change }, key),
    );
    expect(response.status).toBeLessThan(500);
    expect(await challengesOf(trader.userId)).toBe(0);
  });
});
