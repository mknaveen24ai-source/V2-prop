import "../ticks/environment.js";
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  createFundedLifecycleForActivation,
  grantSubscriptionCoverage,
  lockRollingBillingAuthority,
  openAccountLifecycle,
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseTransaction,
} from "@propfirm/database";
import type pg from "pg";
import { seedEmail, variantFor, type SeedConfig } from "./config.js";
import { pool, postRaw, TraderSession } from "./http.js";

export const SEED_EMAIL_PATTERN = "seed-%@seed.propventuras.test";
const SEED_ADMIN_ID = "00000000-0000-4000-8000-5eed00000001";
// P-01 / D-23: seeded payout history needs distinct reviewing, approving and paying admins.
const SEED_PAYOUT_ADMINS = {
  UNDER_REVIEW: SEED_ADMIN_ID,
  APPROVED: "00000000-0000-4000-8000-5eed00000002",
  PROCESSING: "00000000-0000-4000-8000-5eed00000003",
  PAID: "00000000-0000-4000-8000-5eed00000003",
} as const;

type Db = pg.Pool;
const rows = async <T extends pg.QueryResultRow>(db: Db, text: string, params: unknown[] = []) =>
  (await db.query<T>(text, params)).rows;

/** Recursively key-sorted JSON, the documented NOWPayments IPN signing input. */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${sortedJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function envelopeData(json: unknown): Record<string, string> {
  return (json as { data?: Record<string, string> } | undefined)?.data ?? {};
}

/** Users through the real register endpoint, then marked verified (no email is sent locally). */
export async function seedUsers(db: Db, config: SeedConfig): Promise<number> {
  const existing = new Set(
    (
      await rows<{ e: string }>(
        db,
        "SELECT email_normalized e FROM users WHERE email_normalized LIKE $1",
        [SEED_EMAIL_PATTERN],
      )
    ).map((r) => r.e),
  );
  const missing = Array.from({ length: config.users }, (_, i) => i + 1).filter(
    (n) => !existing.has(seedEmail(n)),
  );
  await pool(missing, config.concurrency, async (n) => {
    const response = await new TraderSession(config.apiUrl, config.origin).send(
      "POST",
      "/api/v1/auth/register",
      {
        firstName: "Seed",
        lastName: `Trader${n}`,
        email: seedEmail(n),
        country: "IN",
        password: config.password,
        passwordConfirmation: config.password,
        acceptTerms: true,
        acceptPrivacy: true,
        acceptRiskDisclosure: true,
        acceptMarketing: n % 3 === 0,
      },
    );
    if (response.status !== 201 && response.status !== 409)
      throw new Error(
        `register ${seedEmail(n)} → ${response.status} ${JSON.stringify(response.json)}`,
      );
  });
  await db.query(
    "UPDATE users SET email_verified_at=COALESCE(email_verified_at,now()) WHERE email_normalized LIKE $1",
    [SEED_EMAIL_PATTERN],
  );
  return missing.length;
}

/** Weekly evaluations through the real purchase flow, settled with mock-provider callbacks. */
export async function seedPurchases(db: Db, config: SeedConfig): Promise<number> {
  if (config.users === 0) return 0;
  const products = await rows<{ id: string }>(
    db,
    "SELECT id::text FROM challenge_products WHERE status='ACTIVE' AND billing_kind='WEEKLY' ORDER BY account_size",
  );
  if (products.length === 0) throw new Error("No active weekly products to purchase");
  const owned = new Map(
    (
      await rows<{ e: string; n: number }>(
        db,
        "SELECT u.email_normalized e, count(c.id)::int n FROM users u LEFT JOIN challenges c ON c.user_id=u.id WHERE u.email_normalized LIKE $1 GROUP BY u.email_normalized",
        [SEED_EMAIL_PATTERN],
      )
    ).map((r) => [r.e, r.n]),
  );
  const base = Math.floor(config.accounts / config.users);
  const extra = config.accounts % config.users;
  const work: { n: number; need: number }[] = [];
  for (let n = 1; n <= config.users; n++) {
    const need = base + (n <= extra ? 1 : 0) - (owned.get(seedEmail(n)) ?? 0);
    if (need > 0) work.push({ n, need });
  }
  let created = 0;
  await pool(work, config.concurrency, async ({ n, need }) => {
    const session = new TraderSession(config.apiUrl, config.origin);
    const login = await session.send("POST", "/api/v1/auth/login", {
      email: seedEmail(n),
      password: config.password,
    });
    if (login.status !== 200 && login.status !== 201)
      throw new Error(`login ${seedEmail(n)} → ${login.status}`);
    // Settle obligations left DUE by an interrupted earlier run before buying more.
    const due = await rows<{ id: string }>(
      db,
      `SELECT o.id::text FROM billing_obligations o JOIN weekly_subscriptions s ON s.id=o.subscription_id
        JOIN users u ON u.id=s.user_id WHERE u.email_normalized=$1 AND o.state='DUE' AND o.purpose='SUBSCRIPTION_PURCHASE'`,
      [seedEmail(n)],
    );
    for (const obligation of due)
      if (await settle(config, session, obligation.id, `${n}-due-${obligation.id}`)) created++;
    for (let k = 0; k < need - due.length; k++) {
      const product = products[(n + k) % products.length]!;
      const purchase = await session.send(
        "POST",
        "/api/v1/billing/subscriptions",
        { productId: product.id, weeks: 1, acceptCheckoutPolicies: true },
        { "idempotency-key": randomUUID() },
      );
      if (purchase.status !== 201)
        throw new Error(
          `purchase ${seedEmail(n)} → ${purchase.status} ${JSON.stringify(purchase.json)}`,
        );
      if (await settle(config, session, envelopeData(purchase.json)["obligationId"]!, `${n}-${k}`))
        created++;
    }
  });
  return created;
}

async function settle(
  config: SeedConfig,
  session: TraderSession,
  obligationId: string,
  tag: string,
): Promise<boolean> {
  const payment = await session.send(
    "POST",
    `/api/v1/billing/obligations/${obligationId}/payments`,
    {},
    { "idempotency-key": randomUUID() },
  );
  if (payment.status !== 201)
    throw new Error(`payment ${obligationId} → ${payment.status} ${JSON.stringify(payment.json)}`);
  const { paymentId, amount } = envelopeData(payment.json);
  const userAgent = `prop-venturas-seed/${tag}`;
  const nowpayments = config.nowpayments;
  // The IPN only triggers an authenticated provider retrieval, so a settlement needs provider
  // evidence: the fake NOWPayments record is registered first, then the signed IPN is delivered.
  const record = nowpayments
    ? ((await (
        await fetch(`${nowpayments.fakeUrl}/__payments`, {
          method: "POST",
          body: JSON.stringify({ order_id: paymentId, price_amount: amount }),
        })
      ).json()) as Record<string, string | null>)
    : undefined;
  const claims = {
    payment_id: record?.["payment_id"] ?? `mock-${paymentId}`,
    payment_status: "finished",
    order_id: paymentId,
    invoice_id: record?.["invoice_id"] ?? null,
    parent_payment_id: null,
    price_amount: amount,
    price_currency: "usd",
    pay_currency: "btc",
    pay_amount: "0.00100000",
    actually_paid: "0.00100000",
    outcome_amount: "0.00099000",
    outcome_currency: "btc",
    network: "btc",
    updated_at: new Date().toISOString(),
  };
  const body = JSON.stringify(claims);
  const signature = createHmac("sha512", nowpayments?.ipnSecret ?? config.mockCallbackSecret)
    .update(sortedJson(claims))
    .digest("hex");
  // Each seeded settlement is an independent provider delivery.
  const status = await postRaw(config.apiUrl, "/api/v1/webhooks/payments/nowpayments", body, {
    "user-agent": userAgent,
    "x-nowpayments-sig": signature,
  });
  if (status !== 200) throw new Error(`settle ${paymentId} → ${status}`);
  if (nowpayments) {
    // One inbox pass (what the Worker runs) fulfils the delivery.
    const reconcile = await postRaw(config.apiUrl, "/api/v1/internal/payments/reconcile", "{}", {
      authorization: `Bearer ${nowpayments.internalSecret}`,
    });
    if (reconcile !== 200 && reconcile !== 201)
      throw new Error(`reconcile ${paymentId} → ${reconcile}`);
  }
  return true;
}

const SYMBOLS_SQL = `(VALUES (0,'EURUSD',1.08000),(1,'GBPUSD',1.27000),(2,'USDJPY',150.000),
  (3,'XAUUSD',2400.00),(4,'US30',39000.0),(5,'NAS100',18000.0)) s(k,symbol,price)`;

/** Closed trades (position + OPEN/CLOSE executions) inserted with the Engine's day-fence triggers enabled. */
export async function seedTrades(db: Db, config: SeedConfig): Promise<number> {
  const accounts = await rows<{ id: string; status: string; have: number }>(
    db,
    `SELECT ta.id::text, ta.status, count(p.id)::int have FROM trading_accounts ta
      JOIN users u ON u.id=ta.user_id AND u.email_normalized LIKE $1
      LEFT JOIN positions p ON p.trading_account_id=ta.id AND p.status='CLOSED'
     GROUP BY ta.id ORDER BY ta.id`,
    [SEED_EMAIL_PATTERN],
  );
  if (accounts.length === 0) return 0;
  const base = Math.floor(config.trades / accounts.length);
  const extra = config.trades % accounts.length;
  const plan = accounts
    .map((a, i) => ({ id: a.id, status: a.status, need: base + (i < extra ? 1 : 0) - a.have }))
    .filter((a) => a.need > 0 && a.status === "ACTIVE");
  let inserted = 0;
  const batches: (typeof plan)[] = [];
  for (let i = 0; i < plan.length; i += 50) batches.push(plan.slice(i, i + 50));
  // Batches hold disjoint accounts, so their day-fence row locks never contend.
  await pool(batches, config.concurrency, async (batch) => {
    const result = await db.query(
      `WITH want AS (SELECT * FROM unnest($1::uuid[], $2::int[]) AS w(account_id, n)),
       pos AS (
         INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,closed_at,status,version)
         SELECT gen_random_uuid(), w.account_id, s.symbol, CASE WHEN g % 2 = 0 THEN 'BUY' ELSE 'SELL' END,
                0.10, 0, round((s.price * (1 + (random() - 0.5) * 0.01))::numeric, 5),
                t.opened, t.opened + make_interval(mins => 5 + (g % 240)), 'CLOSED', 1
           FROM want w CROSS JOIN LATERAL generate_series(1, w.n) g
           JOIN ${SYMBOLS_SQL} ON s.k = g % 6
           CROSS JOIN LATERAL (SELECT public.prop_venturas_risk_now() - make_interval(days => 1 + (g % 29), mins => (g * 7) % 1440) AS opened) t
         RETURNING id, trading_account_id, symbol, side, initial_volume, entry_price, opened_at, closed_at)
       INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,
                                    commission,swap,gross_realized_pnl,net_realized_pnl,close_reason,executed_at,created_at)
       SELECT gen_random_uuid(), p.trading_account_id, p.id, x.kind, p.symbol,
              CASE WHEN x.kind = 'OPEN' THEN p.side WHEN p.side = 'BUY' THEN 'SELL' ELSE 'BUY' END,
              p.initial_volume,
              CASE WHEN x.kind = 'OPEN' THEN p.entry_price ELSE round(p.entry_price * (1 + x.move), 5) END,
              CASE WHEN x.kind = 'OPEN' THEN 0 ELSE 0.70 END, 0,
              CASE WHEN x.kind = 'OPEN' THEN NULL ELSE round(x.move * 50000, 2) END,
              CASE WHEN x.kind = 'OPEN' THEN NULL ELSE round(x.move * 50000, 2) - 0.70 END,
              CASE WHEN x.kind = 'OPEN' THEN NULL ELSE 'MANUAL' END,
              CASE WHEN x.kind = 'OPEN' THEN p.opened_at ELSE p.closed_at END,
              public.prop_venturas_risk_now()
         FROM pos p CROSS JOIN LATERAL (VALUES ('OPEN', 0::numeric), ('CLOSE', round(((random() - 0.5) * 0.004)::numeric, 6))) x(kind, move)`,
      [batch.map((a) => a.id), batch.map((a) => a.need)],
    );
    inserted += (result.rowCount ?? 0) / 2;
  });
  return inserted;
}

/**
 * Pays one funded activation week the way the product settles it: the lifecycle is opened, then
 * obligation, confirmed payment, receipt journal (rolling-fulfillment.ts insertJournal) and the
 * coverage grant (grantSubscriptionCoverage), and the obligation is settled. Rows follow
 * apps/api payout-rolling-test-fixtures.ts (mapFundedAccountToLifecycle) and rolling-billing-service.ts.
 */
async function payFundedActivation(
  tx: DatabaseTransaction,
  input: {
    subscriptionId: string;
    userId: string;
    fundedAccountId: string;
    tradingAccountId: string;
    weeklyFee: string;
    priceVersionId: string;
  },
): Promise<void> {
  const now = await readDatabaseRiskNow(tx);
  const lifecycle = await createFundedLifecycleForActivation(tx, {
    scope: "FUNDED",
    fundedAccountId: input.fundedAccountId,
    tradingAccountId: input.tradingAccountId,
  });
  await openAccountLifecycle(tx, lifecycle, { activatedAtText: now.text });
  const obligationId = randomUUID(),
    paymentId = randomUUID(),
    ledgerId = randomUUID();
  await tx.query(
    `INSERT INTO billing_obligations
       (id,subscription_id,purpose,amount,commission_basis,discount_amount,state,idempotency_key,created_at,updated_at,
        purchased_weeks,duration_seconds,unit_price,price_version_id,discount_source,commission_category,override_state,request_fingerprint)
     VALUES($1::uuid,$2::uuid,'FUNDED_ACTIVATION',$3::numeric,$3::numeric,0,'DUE',$1::text,$4::timestamptz,$4::timestamptz,
            1,604800,$3::numeric,$5::uuid,'NONE','FIRST_PURCHASE','NONE',$6)`,
    [
      obligationId,
      input.subscriptionId,
      input.weeklyFee,
      now.text,
      input.priceVersionId,
      "5".repeat(64),
    ],
  );
  // confirmed_at as drizzle-payment-persistence.ts:853 sets it. next_reconciliation_at stays NULL on
  // purpose: the provider reference is fake and must never be polled.
  await tx.query(
    `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,network,status,provider,provider_reference,confirmed_at,created_at,updated_at)
     VALUES($1::uuid,$1::text,$1::text,$2::uuid,'FUNDED_ACTIVATION',$3::uuid,'CRYPTO','NOWPAYMENTS_HOSTED','CONFIRMED','NOWPAYMENTS',$1::text,$4::timestamptz,$4::timestamptz,$4::timestamptz)`,
    [paymentId, input.userId, obligationId, now.text],
  );
  await tx.query(
    `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,metadata,created_at)
     VALUES($1::uuid,'WEEKLY_BILLING_RECEIPT','Payment',$2,$3,'POSTED',$4::timestamptz,$4::timestamptz,$5::jsonb,$4::timestamptz)`,
    [
      ledgerId,
      paymentId,
      `weekly-receipt:${paymentId}`,
      now.text,
      JSON.stringify({ obligationId }),
    ],
  );
  for (const [scope, direction] of [
    ["PROVIDER_CLEARING", "DEBIT"],
    ["SUBSCRIPTION_REVENUE", "CREDIT"],
  ] as const)
    await tx.query(
      `INSERT INTO ledger_entries(id,ledger_transaction_id,ledger_scope,user_id,entry_type,direction,amount,currency,created_at)
       VALUES($1,$2,$3,$4::uuid,'WEEKLY_BILLING_RECEIPT',$5,$6::numeric,'USD',$7::timestamptz)`,
      [randomUUID(), ledgerId, scope, input.userId, direction, input.weeklyFee, now.text],
    );
  const locked = await lockRollingBillingAuthority(tx, input.subscriptionId);
  await grantSubscriptionCoverage(tx, {
    subscriptionId: input.subscriptionId,
    obligationId,
    paymentId,
    couponGrantId: null,
    purchasedWeeks: 1,
    now,
    ledgerTransactionId: ledgerId,
    locked: locked.subscription,
  });
  await tx.query(
    `UPDATE billing_obligations SET state='SETTLED',settlement_identifier=$2,settled_at=$3::timestamptz,updated_at=$3::timestamptz,version=version+1
      WHERE id=$1 AND state='DUE'`,
    [obligationId, `NOWPAYMENTS:${paymentId}`, now.text],
  );
}

/**
 * Promotes one seeded challenge account to a funded account in one transaction, as the product
 * activates a funded account (drizzle-universal-funded-service.ts, `activate`): a NEW FUNDED trading
 * account with rule snapshot version 2, its own static drawdown and funded instance, and a paid
 * FUNDED-scope subscription (see payFundedActivation). Under the rolling model (migration 0063,
 * `weekly_subscriptions_rolling_check`) the EVALUATION subscription never carries a funded account.
 * The challenge account and its EVALUATION lifecycle stay as they are, as in the product (the
 * lifecycle mapping is permanent). Returns false when the account has no evaluation subscription.
 */
export async function promoteSeedAccountToFunded(db: Db, accountId: string): Promise<boolean> {
  return withTransaction(db, async (client) => {
    const source = (
      await client.query<{
        id: string;
        user_id: string;
        challenge_id: string;
        account_size: string;
        weekly_fee: string;
        plan: string;
        price_version_id: string;
      }>(
        `SELECT s.id::text, s.user_id::text, s.evaluation_challenge_id::text challenge_id,
                s.account_size::text, s.weekly_fee::text, s.plan, s.price_version_id::text FROM weekly_subscriptions s
          JOIN challenge_phases p ON p.challenge_id=s.evaluation_challenge_id
          JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
         WHERE a.trading_account_id=$1 AND s.scope='EVALUATION'`,
        [accountId],
      )
    ).rows[0];
    if (!source) return false;
    const funded = randomUUID();
    const fundedTradingAccountId = randomUUID();
    await client.query(
      `INSERT INTO funded_accounts(id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,activated_at,created_at,updated_at)
       SELECT $1::uuid,$2::uuid,$3::uuid,$1::text,(SELECT COALESCE(max(public_number),0)+1 FROM funded_accounts),'UNIVERSAL',starting_balance,starting_balance,'ACTIVE',public.prop_venturas_risk_now(),public.prop_venturas_risk_now(),public.prop_venturas_risk_now() FROM trading_accounts WHERE id=$4`,
      [funded, source.user_id, source.challenge_id, accountId],
    );
    // New FUNDED trading account, as the product inserts it (drizzle-universal-funded-service.ts:154-171):
    // purpose FUNDED, balance = starting balance = funded size, ACTIVE, rule snapshot version 2 with the body
    // of buildFundedRuleSnapshot (funded-static-risk-policy.ts:70-117), public id of the funded account (:158).
    await client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
          rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,closed_at,version)
       SELECT $1::uuid,t.user_id,$2,'FUNDED','USD',t.starting_balance,t.starting_balance,t.starting_balance,
              '0.00000000','0.00000000','0.00000000','ACTIVE',NULL,
              jsonb_build_object(
         'schemaVersion',1,'fundedMode','UNIVERSAL',
         'newsOperationalPolicy',jsonb_build_object('policyId','NEWS-RULES-001','provider','FOREX_FACTORY','impact','HIGH',
           'scope','ALL_FUNDED_INSTRUMENTS','windowMinutes',3,'interval','HALF_OPEN','pendingEntries','CANCEL',
           'openPositions','CLOSE_AT_EXECUTABLE_PRICES','entryLockedUntilReconciled',true,'calendarMaximumAgeMinutes',30,'strikes',false),
         'staticDrawdownPct','2.00000000','staticDrawdownReference','ORIGINAL_FUNDED_STARTING_BALANCE',
         'staticDrawdownFloor',to_char(t.starting_balance*0.98,'FM999999999990.00000000'),
         'payoutSplitSequence',jsonb_build_array('60.00000000','70.00000000','80.00000000','90.00000000','100.00000000'),
         'minimumPayoutPercent','2.00000000',
         'minimumPayout',to_char(t.starting_balance*0.02,'FM999999999990.00000000'),
         'eaBotsAllowed',false,'overnightAllowed',true,'weekendAllowed',true,'dailyLossRule',NULL,'trailingLossRule',NULL,
         'profitTarget',NULL,'maximumDurationDays',NULL,'consistencyRule',NULL,'paidResetAllowed',false,'minimumTradingDays',0),
              2,public.prop_venturas_risk_now(),public.prop_venturas_risk_now(),public.prop_venturas_risk_now(),NULL,0
         FROM trading_accounts t WHERE t.id=$3::uuid`,
      [fundedTradingAccountId, funded, accountId],
    );
    // Instance (drizzle-universal-funded-service.ts:172-177) and static drawdown (:178-184) for the NEW account.
    await client.query(
      "INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at,ended_at) VALUES($1,$2,$3,1,'ACTIVE',public.prop_venturas_risk_now(),NULL)",
      [randomUUID(), funded, fundedTradingAccountId],
    );
    await client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,updated_at,version)
       SELECT t.id,'STATIC',NULL,t.starting_balance,t.starting_balance*0.98,'2.00000000',public.prop_venturas_risk_now(),0
         FROM trading_accounts t WHERE t.id=$1::uuid`,
      [fundedTradingAccountId],
    );
    // The EVALUATION row keeps funded_account_id NULL (rolling_check); the funded account gets its own
    // FUNDED-scope row with the same plan, size and price lineage, written as the product writes the
    // activation shell (rolling-billing-service.ts, funded branch of the purchase): unpaid, then paid below.
    const subscriptionId = randomUUID();
    await client.query(
      `INSERT INTO weekly_subscriptions(id,user_id,funded_account_id,account_size,weekly_fee,scope,plan,price_version_id,billing_state,created_at,updated_at,version)
       VALUES($1::uuid,$2::uuid,$3::uuid,$4::numeric,$5::numeric,'FUNDED',$6,$7::uuid,'PENDING',public.prop_venturas_risk_now(),public.prop_venturas_risk_now(),0)`,
      [
        subscriptionId,
        source.user_id,
        funded,
        source.account_size,
        source.weekly_fee,
        source.plan,
        source.price_version_id,
      ],
    );
    await payFundedActivation(client, {
      subscriptionId,
      userId: source.user_id,
      fundedAccountId: funded,
      tradingAccountId: fundedTradingAccountId,
      weeklyFee: source.weekly_fee,
      priceVersionId: source.price_version_id,
    });
    await client.query(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES($1,$2,'CHALLENGE',$3,'APPROVED',public.prop_venturas_risk_now(),public.prop_venturas_risk_now(),public.prop_venturas_risk_now(),3)
       ON CONFLICT DO NOTHING`,
      [randomUUID(), source.user_id, source.challenge_id],
    );
    return true;
  });
}

/** Spreads accounts across lifecycle states; the bucket is a hash of the account id, so re-runs agree. */
export async function seedVariants(db: Db): Promise<Record<string, number>> {
  const candidates = await rows<{ id: string; user_id: string }>(
    db,
    `SELECT ta.id::text, ta.user_id::text FROM trading_accounts ta JOIN users u ON u.id=ta.user_id
      WHERE u.email_normalized LIKE $1 AND ta.purpose='CHALLENGE' AND ta.status='ACTIVE'
        AND NOT EXISTS (SELECT 1 FROM challenge_phase_attempts a JOIN challenge_phases p ON p.id=a.challenge_phase_id
                          JOIN funded_accounts f ON f.source_challenge_id=p.challenge_id
                         WHERE a.trading_account_id=ta.id)`,
    [SEED_EMAIL_PATTERN],
  );
  const by = { FUNDED: [] as string[], FAILED: [] as string[], PENDING_REVIEW: [] as string[] };
  for (const account of candidates) {
    const variant = variantFor(account.id);
    if (variant !== "ACTIVE") by[variant].push(account.id);
  }
  let funded = 0;
  for (const accountId of by.FUNDED) {
    if (await promoteSeedAccountToFunded(db, accountId)) funded += 1;
  }
  const lifecycle = async (ids: string[], status: string, accountStatus: string) => {
    if (ids.length === 0) return;
    await db.query(
      `WITH a AS (UPDATE challenge_phase_attempts SET status=$2 WHERE trading_account_id=ANY($1::uuid[]) RETURNING challenge_phase_id),
            p AS (UPDATE challenge_phases SET status=$2 WHERE id IN (SELECT challenge_phase_id FROM a) RETURNING challenge_id)
       UPDATE challenges SET status=$2 WHERE id IN (SELECT challenge_id FROM p)`,
      [ids, status],
    );
    await db.query(
      `UPDATE trading_accounts SET status=$2, lock_reason=CASE WHEN $2='LOCKED' THEN 'PENDING_ADMIN_REVIEW' ELSE lock_reason END,
              closed_at=CASE WHEN $2='FAILED' THEN public.prop_venturas_risk_now() ELSE closed_at END
        WHERE id=ANY($1::uuid[])`,
      [ids, accountStatus],
    );
  };
  await lifecycle(by.FAILED, "FAILED", "FAILED");
  await lifecycle(by.PENDING_REVIEW, "PENDING_ADMIN_REVIEW", "LOCKED");
  return {
    funded,
    failed: by.FAILED.length,
    pendingReview: by.PENDING_REVIEW.length,
  };
}

const ACTIVE_STATES = ["REQUESTED", "UNDER_REVIEW", "APPROVED", "PROCESSING"] as const;
const PATH: Record<string, readonly string[]> = {
  REQUESTED: ["REQUESTED"],
  UNDER_REVIEW: ["REQUESTED", "UNDER_REVIEW"],
  APPROVED: ["REQUESTED", "UNDER_REVIEW", "APPROVED"],
  PROCESSING: ["REQUESTED", "UNDER_REVIEW", "APPROVED", "PROCESSING"],
  PAID: ["REQUESTED", "UNDER_REVIEW", "APPROVED", "PROCESSING", "PAID"],
  REJECTED: ["REQUESTED", "UNDER_REVIEW", "REJECTED"],
  CANCELLED: ["REQUESTED", "CANCELLED"],
};

function encryptWallet(keyBase64: string, value: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), nonce, {
    authTagLength: 16,
  });
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), encrypted]
    .map((part) => part.toString("base64url"))
    .join(".");
}

/** Payouts in every status: one active request per funded account plus PAID/REJECTED/CANCELLED history. */
export async function seedPayouts(db: Db, config: SeedConfig): Promise<number> {
  const funded = await rows<{ id: string; user_id: string }>(
    db,
    `SELECT f.id::text, f.user_id::text FROM funded_accounts f JOIN users u ON u.id=f.user_id
      WHERE u.email_normalized LIKE $1 AND NOT EXISTS (SELECT 1 FROM payout_requests r WHERE r.funded_account_id=f.id)`,
    [SEED_EMAIL_PATTERN],
  );
  if (funded.length === 0) return 0;
  for (const [index, id] of [...new Set(Object.values(SEED_PAYOUT_ADMINS))].entries()) {
    const email =
      index === 0
        ? "seed-admin@seed.propventuras.test"
        : `seed-admin-${index}@seed.propventuras.test`;
    await db.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES($1,$2,$2,'Seed Admin','SUPER_ADMIN','ACTIVE',now(),now()) ON CONFLICT DO NOTHING`,
      [id, email],
    );
  }
  const perAccount = 4;
  const [{ first }] = (await rows<{ first: number }>(
    db,
    "UPDATE display_id_counters SET next_value=next_value+$1,updated_at=now() WHERE namespace='PAYOUT' RETURNING (next_value-$1)::int first",
    [funded.length * perAccount],
  )) as [{ first: number }];
  let number = first;
  let inserted = 0;
  for (const [index, account] of funded.entries()) {
    const statuses = [
      ACTIVE_STATES[index % ACTIVE_STATES.length]!,
      "PAID",
      "REJECTED",
      "CANCELLED",
    ];
    for (const [k, status] of statuses.entries()) {
      const id = randomUUID();
      const wallet = `TSEED${account.id.replaceAll("-", "").slice(0, 28)}`;
      const path = PATH[status]!;
      const at = (step: string) =>
        path.includes(step)
          ? `public.prop_venturas_risk_now() - interval '${(statuses.length - k) * 7 + (path.length - path.indexOf(step))} days'`
          : "NULL";
      const approved = path.includes("APPROVED");
      // One transaction per payout: the deferred duty check runs after its events exist.
      const client = await db.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          `INSERT INTO payout_requests(id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,requested_gross_amount,
           eligible_gross_amount_snapshot,eligibility_snapshot,reserved_gross_amount,approved_gross_amount,trader_net_amount,firm_share,
           forfeited_amount,amount_currency,split_trader_pct,split_firm_pct,asset,network,wallet_address_encrypted,wallet_normalized_hash,
           status,requested_at,review_started_at,approved_at,processing_at,paid_at,rejected_at,cancelled_at,version)
         VALUES($1,$2,$3,$4,'FUNDED_UNIVERSAL',$5,250,250,$6::jsonb,$7,$8,150,100,0,'USD',60,40,'USDT','TRC20',$9,$10,$11,
           ${at("REQUESTED")},${at("UNDER_REVIEW")},${at("APPROVED")},${at("PROCESSING")},${at("PAID")},${at("REJECTED")},${at("CANCELLED")},$12)`,
          [
            id,
            `PAYOUT-${String(number++).padStart(8, "0")}`,
            `seed-${id}`,
            account.user_id,
            account.id,
            JSON.stringify({ version: 2, policy: "UNIVERSAL_ROLLING_DAILY", seeded: true }),
            ["REJECTED", "CANCELLED", "PAID"].includes(status) ? 0 : 250,
            approved ? 250 : null,
            encryptWallet(config.payoutKeyBase64, wallet),
            createHash("sha256").update(wallet).digest("hex"),
            status,
            path.length - 1,
          ],
        );
        for (const [step, to] of path.entries())
          await client.query(
            `INSERT INTO payout_status_events(id,payout_id,from_status,to_status,actor_type,actor_id,reason,created_at)
           VALUES($1,$2,$3,$4,$5,$6,'seed',public.prop_venturas_risk_now())`,
            [
              randomUUID(),
              id,
              step === 0 ? null : path[step - 1],
              to,
              step === 0 ? "TRADER" : "ADMIN",
              step === 0
                ? account.user_id
                : (SEED_PAYOUT_ADMINS[to as keyof typeof SEED_PAYOUT_ADMINS] ?? SEED_ADMIN_ID),
            ],
          );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
      inserted++;
    }
  }
  return inserted;
}

/** A seed admin (no credentials, cannot log in) owns seeded coupons; affiliates are seeded traders. */
export async function seedCommerce(
  db: Db,
  config: SeedConfig,
): Promise<{ coupons: number; affiliates: number }> {
  await db.query(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
     VALUES($1,'seed-admin@seed.propventuras.test','seed-admin@seed.propventuras.test','Seed Admin','SUPER_ADMIN','ACTIVE',now(),now())
     ON CONFLICT DO NOTHING`,
    [SEED_ADMIN_ID],
  );
  const coupons = await db.query(
    `INSERT INTO coupons(id,code_normalized,code_display,discount_type,discount_value,minimum_purchase_amount,active,starts_at,expires_at,
                         global_usage_limit,usage_count,reuse_policy,created_by_admin_id,created_at,updated_at)
     SELECT gen_random_uuid(), 'SEED' || lpad(g::text, 5, '0'), 'SEED' || lpad(g::text, 5, '0'),
            CASE WHEN g % 4 = 0 THEN 'FIXED' ELSE 'PERCENTAGE' END,
            CASE WHEN g % 4 = 0 THEN 5 ELSE (ARRAY[10,15,20,50])[1 + g % 4] END,
            CASE WHEN g % 5 = 0 THEN 20 ELSE NULL END,
            g % 7 <> 0,
            now() - interval '30 days',
            CASE WHEN g % 6 = 0 THEN now() - interval '1 day' ELSE now() + interval '60 days' END,
            CASE WHEN g % 3 = 0 THEN 100 ELSE NULL END, 0,
            CASE WHEN g % 2 = 0 THEN 'ONE_TIME_PER_USER' ELSE 'REUSABLE' END,
            $2, now(), now()
       FROM generate_series(1, $1::int) g
     ON CONFLICT DO NOTHING`,
    [config.coupons, SEED_ADMIN_ID],
  );
  const affiliates = await db.query(
    `WITH picked AS (
       SELECT u.id FROM users u WHERE u.email_normalized LIKE $1
          AND NOT EXISTS (SELECT 1 FROM affiliate_profiles a WHERE a.user_id=u.id)
        ORDER BY u.email_normalized LIMIT GREATEST($2::int - (SELECT count(*) FROM affiliate_profiles a JOIN users x ON x.id=a.user_id WHERE x.email_normalized LIKE $1)::int, 0)),
     profiles AS (
       INSERT INTO affiliate_profiles(id,user_id,status,created_at,updated_at)
       SELECT gen_random_uuid(), id, 'ACTIVE', now(), now() FROM picked RETURNING id, user_id)
     INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at)
     SELECT gen_random_uuid(), p.id, 'SEEDAFF' || upper(substr(replace(p.user_id::text,'-',''),1,10)),
            'SEEDAFF' || upper(substr(replace(p.user_id::text,'-',''),1,10)), 'SYSTEM_GENERATED', 'ACTIVE', now(), now()
       FROM profiles p`,
    [SEED_EMAIL_PATTERN, config.affiliates],
  );
  return { coupons: coupons.rowCount ?? 0, affiliates: affiliates.rowCount ?? 0 };
}

export async function seedSummary(db: Db): Promise<Record<string, number>> {
  const [row] = await rows<Record<string, number>>(
    db,
    `SELECT (SELECT count(*) FROM users WHERE email_normalized LIKE $1)::int users,
            (SELECT count(*) FROM trading_accounts ta JOIN users u ON u.id=ta.user_id WHERE u.email_normalized LIKE $1)::int accounts,
            (SELECT count(*) FROM positions p JOIN trading_accounts ta ON ta.id=p.trading_account_id JOIN users u ON u.id=ta.user_id
              WHERE u.email_normalized LIKE $1 AND p.status='CLOSED')::int trades,
            (SELECT count(*) FROM funded_accounts f JOIN users u ON u.id=f.user_id WHERE u.email_normalized LIKE $1)::int funded,
            (SELECT count(*) FROM payout_requests r JOIN users u ON u.id=r.user_id WHERE u.email_normalized LIKE $1)::int payouts,
            (SELECT count(DISTINCT r.status) FROM payout_requests r JOIN users u ON u.id=r.user_id WHERE u.email_normalized LIKE $1)::int payout_states,
            (SELECT count(*) FROM coupons WHERE code_normalized LIKE 'SEED%')::int coupons,
            (SELECT count(*) FROM affiliate_codes WHERE code_normalized LIKE 'SEEDAFF%')::int affiliates`,
    [SEED_EMAIL_PATTERN],
  );
  return row ?? {};
}
