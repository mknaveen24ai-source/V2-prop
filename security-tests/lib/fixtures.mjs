import { randomUUID } from "node:crypto";
import { completedPayload, postCallback, PUBLIC_MOCK_SECRET, signedCallback } from "./payments.mjs";
import { loginTrader, sql, state } from "./stack.mjs";

export const idem = (extra = {}) => ({ headers: { "idempotency-key": randomUUID(), ...extra } });

export async function firstProduct(client) {
  return (await client.get("/api/v1/challenge-products")).json.data[0];
}

/** Buys a weekly evaluation through the real HTTP flow; settles it with a mock callback. */
export async function purchasedTrader() {
  const trader = await loginTrader();
  const product = await firstProduct(trader.client);
  const subscription = (
    await trader.client.post("/api/v1/billing/subscriptions", { productId: product.id }, idem())
  ).json.data;
  const payment = (
    await trader.client.post(
      `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
      {},
      idem(),
    )
  ).json.data;
  const settled = await postCallback(
    state.urls.api,
    signedCallback(
      completedPayload({
        txnId: `mock-${payment.paymentId}`,
        orderNumber: payment.paymentId,
        amount: payment.amount,
      }),
      PUBLIC_MOCK_SECRET,
    ),
  );
  if (settled.status !== 200) throw new Error(`settle ${settled.status} ${settled.text}`);
  const [challenge] = await sql("SELECT id::text FROM challenges WHERE user_id=$1", [
    trader.userId,
  ]);
  const accounts = await sql(
    "SELECT id::text, public_account_id FROM trading_accounts WHERE user_id=$1",
    [trader.userId],
  );
  return { ...trader, product, subscription, payment, challengeId: challenge?.id, accounts };
}
