import { describe, expect, it } from "vitest";
import { firstProduct, idem } from "../lib/fixtures.mjs";
import { completedPayload, postCallback, mockSecret, signedCallback } from "../lib/payments.mjs";
import { loginTrader, sql, state } from "../lib/stack.mjs";

const PARALLEL = 20;

describe("[Races] concurrent money-path requests", () => {
  it("20 parallel payment creations on one obligation produce at most one live payment", async () => {
    const trader = await loginTrader();
    const product = await firstProduct(trader.client);
    const subscription = (
      await trader.client.post(
        "/api/v1/billing/subscriptions",
        { productId: product.id, acceptCheckoutPolicies: true },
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
          { productId: product.id, acceptCheckoutPolicies: true },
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

  it("20 parallel completed callbacks for one payment fulfil exactly once", async () => {
    const trader = await loginTrader();
    const product = await firstProduct(trader.client);
    const subscription = (
      await trader.client.post(
        "/api/v1/billing/subscriptions",
        { productId: product.id, acceptCheckoutPolicies: true },
        idem(),
      )
    ).json.data;
    const payment = (
      await trader.client.post(
        `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
        {},
        idem(),
      )
    ).json.data;
    const base = completedPayload({
      txnId: `mock-${payment.paymentId}`,
      orderNumber: payment.paymentId,
      amount: payment.amount,
    });
    await Promise.all(
      Array.from({ length: PARALLEL }, (_, i) =>
        postCallback(
          state.urls.api,
          signedCallback({ ...base, confirmations: 6 + i }, mockSecret()),
        ),
      ),
    );
    const [row] = await sql("SELECT count(*)::int n FROM challenges WHERE user_id=$1", [
      trader.userId,
    ]);
    expect(row.n).toBe(1);
  });
});
