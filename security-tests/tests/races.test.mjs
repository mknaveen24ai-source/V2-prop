import { describe, expect, it } from "vitest";
import { firstProduct, idem } from "../lib/fixtures.mjs";
import {
  fakeScenarios,
  ipnPayload,
  nowpaymentsClient,
  postIpn,
  reconcileNow,
  signedIpn,
} from "../lib/payments.mjs";
import { loginTrader, sql, state } from "../lib/stack.mjs";

const PARALLEL = 20;

describe("[Races] concurrent money-path requests", () => {
  it("20 parallel payment creations on one obligation produce at most one live payment", async () => {
    const trader = await loginTrader();
    const product = await firstProduct(trader.client);
    const subscription = (
      await trader.client.post(
        "/api/v1/billing/subscriptions",
        { productId: product.id, weeks: 1, acceptCheckoutPolicies: true },
        idem(),
      )
    ).json.data;
    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        trader.client.post(
          `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
          {},
          idem(),
        ),
      ),
    );
    expect(responses.every((r) => r.status < 500)).toBe(true);
    const paymentIds = new Set(
      responses.filter((r) => r.status < 300).map((r) => r.json.data.paymentId),
    );
    expect(paymentIds.size).toBe(1);
  });

  it("20 parallel purchases never exceed the per-trader account capacity", async () => {
    const trader = await loginTrader();
    const product = await firstProduct(trader.client);
    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        trader.client.post(
          "/api/v1/billing/subscriptions",
          { productId: product.id, weeks: 1, acceptCheckoutPolicies: true },
          idem(),
        ),
      ),
    );
    expect(responses.every((r) => r.status < 500)).toBe(true);
    const accepted = responses.filter((r) => r.status === 201);
    const refused = responses.filter((r) => r.status !== 201);
    expect(accepted.length).toBeLessThanOrEqual(10);
    // S-07: the per-account checkout window may refuse part of the burst before capacity does.
    expect(
      refused.every((r) =>
        ["ACCOUNT_CAPACITY_EXCEEDED", "RATE_LIMITED"].includes(r.json?.error?.code),
      ),
    ).toBe(true);
    const [row] = await sql("SELECT count(*)::int n FROM weekly_subscriptions WHERE user_id=$1", [
      trader.userId,
    ]);
    expect(row.n).toBe(accepted.length);
  });

  it("20 parallel completed IPNs and reconciliation passes for one payment fulfil exactly once", async () => {
    const trader = await loginTrader();
    const direct = nowpaymentsClient(trader);
    const product = await firstProduct(direct);
    const subscription = (
      await direct.post(
        "/api/v1/billing/subscriptions",
        { productId: product.id, weeks: 1, acceptCheckoutPolicies: true },
        idem(),
      )
    ).json.data;
    const payment = (
      await direct.post(
        `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
        {},
        idem(),
      )
    ).json.data;
    const record = await fakeScenarios.finished(payment.paymentId);
    const deliveries = Array.from({ length: PARALLEL }, (_, i) => {
      // Differently serialized deliveries of the same provider payment (distinct raw bodies).
      const { body, signature } = signedIpn({
        ...ipnPayload({
          paymentId: record.payment_id,
          orderId: payment.paymentId,
          invoiceId: record.invoice_id,
          priceAmount: record.price_amount,
        }),
        delivery_sequence: i,
      });
      return postIpn(state.urls.apiNowpayments, body, signature);
    });
    const responses = await Promise.all(deliveries);
    expect(responses.every((r) => r.status === 200)).toBe(true);
    await Promise.all(Array.from({ length: PARALLEL }, () => reconcileNow()));
    const [row] = await sql("SELECT count(*)::int n FROM challenges WHERE user_id=$1", [
      trader.userId,
    ]);
    expect(row.n).toBe(1);
  });
});
