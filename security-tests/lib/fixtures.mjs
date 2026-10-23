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

/** Mirrors @propfirm/database test-utils promoteWeeklyTradingFixtureToFunded on the disposable DB. */
export async function fundedTrader({ kyc } = {}) {
  const trader = await purchasedTrader();
  const accountId = trader.accounts[0].id;
  const [source] = await sql(
    `SELECT s.id::text,s.user_id::text,s.evaluation_challenge_id::text FROM weekly_subscriptions s
     JOIN challenge_phases p ON p.challenge_id=s.evaluation_challenge_id
     JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE a.trading_account_id=$1`,
    [accountId],
  );
  const funded = randomUUID();
  await sql(
    `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,activated_at,created_at,updated_at)
     SELECT $1::uuid,$2::uuid,$3::uuid,$1::text,(SELECT COALESCE(max(public_number),0)+1 FROM funded_accounts),'UNIVERSAL',starting_balance,starting_balance,'ACTIVE',pipzora_risk_now(),pipzora_risk_now(),pipzora_risk_now() FROM trading_accounts WHERE id=$4`,
    [funded, source.user_id, source.evaluation_challenge_id, accountId],
  );
  await sql(
    "INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES($1,$2,$3,1,'ACTIVE',pipzora_risk_now())",
    [randomUUID(), funded, accountId],
  );
  await sql("UPDATE trading_accounts SET purpose='FUNDED' WHERE id=$1", [accountId]);
  await sql("UPDATE weekly_subscriptions SET funded_account_id=$2 WHERE id=$1", [
    source.id,
    funded,
  ]);
  let kycCaseId;
  if (kyc) {
    kycCaseId = randomUUID();
    const approved = kyc === "APPROVED";
    await sql(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES($1,$2,'CHALLENGE',$3,$4,pipzora_risk_now(),$5,$5,$6)`,
      [
        kycCaseId,
        trader.userId,
        trader.challengeId,
        kyc,
        approved ? new Date() : null,
        approved ? 3 : 0,
      ],
    );
  }
  return { ...trader, fundedAccountId: funded, kycCaseId };
}
