import { createCipheriv, randomBytes, randomUUID } from "node:crypto";
import { nowpaymentsClient, reconcileNow, settleViaFake } from "./payments.mjs";
import { loginTrader, sql, state } from "./stack.mjs";

export const idem = (extra = {}) => ({ headers: { "idempotency-key": randomUUID(), ...extra } });

export async function firstProduct(client) {
  return (await client.get("/api/v1/challenge-products")).json.data[0];
}

/** KYC field encryption as the API writes it (`v1:<kid>:<nonce>.<tag>.<ciphertext>`, base64 parts). */
function encryptKycField(plaintext) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(state.secrets.kyc, "base64"), nonce, {
    authTagLength: 16,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const body = [nonce, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64"));
  return `v1:k1:${body.join(".")}`;
}

/** F-03: an approved case carries the identity evidence (allowed country, adult DOB) payout gates read. */
async function insertKycEvidence(kycCaseId) {
  await sql(
    `INSERT INTO kyc_submissions(id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
       date_of_birth_encrypted,residential_address_encrypted,country_code,phone_encrypted,submitted_at)
     VALUES($1,$2,1,$3,$4,$5,$6,'IN',$7,now())`,
    [
      randomUUID(),
      kycCaseId,
      encryptKycField("Sec"),
      encryptKycField("Tester"),
      encryptKycField("1990-01-02"),
      encryptKycField("1 Test Street"),
      encryptKycField("+910000000000"),
    ],
  );
}

/** Returns `json.data` of a 2xx response; otherwise throws with the status and error code only (no body). */
function dataOrThrow(step, res) {
  if (res.status < 200 || res.status >= 300 || res.json?.data === undefined) {
    const code = res.json?.error?.code ?? res.json?.code ?? "unknown";
    const message = res.json?.error?.message ?? res.json?.message ?? "";
    throw new Error(
      `${step} failed: HTTP ${res.status} code=${code} ${String(message).slice(0, 200)}`,
    );
  }
  return res.json.data;
}

/** Buys a weekly evaluation through the real HTTP flow; settles it with a signed IPN backed by the fake provider. */
export async function purchasedTrader() {
  const trader = await loginTrader();
  // The NOWPayments-provider API instance (not behind Caddy) shares the trader's session.
  const direct = nowpaymentsClient(trader);
  const product = await firstProduct(direct);
  const subscription = dataOrThrow(
    "purchase",
    await direct.post(
      "/api/v1/billing/subscriptions",
      { productId: product.id, weeks: 1, acceptCheckoutPolicies: true },
      idem(),
    ),
  );
  const payment = dataOrThrow(
    "payment",
    await direct.post(
      `/api/v1/billing/obligations/${subscription.obligationId}/payments`,
      {},
      idem(),
    ),
  );
  // The invoice must be bound at creation; an unbound intent can only end in held review.
  if (payment.status !== "AWAITING_PAYMENT")
    throw new Error(`payment not bound to a provider invoice: status=${payment.status}`);
  const { response: settled } = await settleViaFake(payment);
  if (settled.status !== 200) throw new Error(`settle ${settled.status} ${settled.text}`);
  // The IPN only enqueues; one reconciliation pass (what the Worker runs) fulfils it.
  const reconciled = await reconcileNow();
  if (reconciled.status >= 300)
    throw new Error(`reconcile ${reconciled.status} ${reconciled.text}`);
  const [challenge] = await sql("SELECT id::text FROM challenges WHERE user_id=$1", [
    trader.userId,
  ]);
  const accounts = await sql(
    "SELECT id::text, public_account_id FROM trading_accounts WHERE user_id=$1",
    [trader.userId],
  );
  // A settled payment must have produced the challenge and its trading account.
  if (challenge === undefined || accounts.length === 0)
    throw new Error(
      `purchase not fulfilled: challenge=${challenge?.id ?? "none"} accounts=${accounts.length}`,
    );
  return { ...trader, product, subscription, payment, challengeId: challenge.id, accounts };
}

/**
 * Mirrors @propfirm/database test-utils promoteWeeklyTradingFixtureToFunded on the disposable DB,
 * minus its legacy subscription link (the purchase here is a rolling subscription). It also mirrors the
 * funded activation's drawdown state (STATIC, reference = starting balance, 2%, floor = starting balance
 * * 0.98, NUMERIC arithmetic), which the Engine's reconciliation requires of every FUNDED account;
 * without it the account is quarantined and the whole Engine refuses socket AUTH (product finding R-07).
 * The drawdown row is written before the purpose change so the Engine never sees a FUNDED account
 * with a trailing row.
 */
export async function fundedTrader({ kyc } = {}) {
  const trader = await purchasedTrader();
  const accountId = trader.accounts[0].id;
  const [source] = await sql(
    `SELECT s.user_id::text,s.evaluation_challenge_id::text FROM weekly_subscriptions s
     JOIN challenge_phases p ON p.challenge_id=s.evaluation_challenge_id
     JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE a.trading_account_id=$1`,
    [accountId],
  );
  const funded = randomUUID();
  await sql(
    `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,activated_at,created_at,updated_at)
     SELECT $1::uuid,$2::uuid,$3::uuid,$1::text,(SELECT COALESCE(max(public_number),0)+1 FROM funded_accounts),'UNIVERSAL',starting_balance,starting_balance,'ACTIVE',prop_venturas_risk_now(),prop_venturas_risk_now(),prop_venturas_risk_now() FROM trading_accounts WHERE id=$4`,
    [funded, source.user_id, source.evaluation_challenge_id, accountId],
  );
  await sql(
    "INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES($1,$2,$3,1,'ACTIVE',prop_venturas_risk_now())",
    [randomUUID(), funded, accountId],
  );
  const drawdown = await sql(
    `UPDATE drawdown_states d SET drawdown_type='STATIC',highest_balance=NULL,reference_balance=t.starting_balance,
       rule_percent=2,current_floor=round(t.starting_balance*0.98,8),updated_at=prop_venturas_risk_now(),
       version=d.version+1
     FROM trading_accounts t WHERE t.id=d.trading_account_id AND d.trading_account_id=$1
     RETURNING d.trading_account_id`,
    [accountId],
  );
  if (drawdown.length !== 1)
    throw new Error(
      `fundedTrader: expected one drawdown_states row for ${accountId}, got ${drawdown.length}`,
    );
  await sql("UPDATE trading_accounts SET purpose='FUNDED' WHERE id=$1", [accountId]);
  // A rolling EVALUATION subscription keeps funded_account_id NULL (weekly_subscriptions_rolling_check);
  // a real funded account gets its own FUNDED-scope subscription, which these tests do not need.
  let kycCaseId;
  if (kyc) {
    kycCaseId = randomUUID();
    const approved = kyc === "APPROVED";
    await sql(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES($1,$2,'CHALLENGE',$3,$4,prop_venturas_risk_now(),$5,$5,$6)`,
      [
        kycCaseId,
        trader.userId,
        trader.challengeId,
        kyc,
        approved ? new Date() : null,
        approved ? 3 : 0,
      ],
    );
    if (approved) await insertKycEvidence(kycCaseId);
  }
  return { ...trader, fundedAccountId: funded, kycCaseId };
}
