// Needs PostgreSQL; excluded from `pnpm test` by its --exclude flag and run by
// `pnpm test:integration` with the destructive-test-database environment of the database package tests.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  createAccountLifecycleForActivation,
  openAccountLifecycle,
  readPayoutLifecycleMapping,
  withTransaction,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { variantFor } from "./config.js";
import { promoteSeedAccountToFunded, seedVariants } from "./phases.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/src/migrations", import.meta.url),
);
const AT = new Date("2026-10-12T08:00:00Z");

describe("seed funded promotion under the rolling billing model", () => {
  let database: IsolatedTestDatabase;
  beforeAll(async () => {
    const url = process.env["DATABASE_URL"];
    if (url === undefined) throw new Error("DATABASE_URL is required for the seed database test");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase({
        appEnv: "test",
        databaseUrl: url,
        allowDestructiveTestDatabase: process.env["ALLOW_DESTRUCTIVE_TEST_DATABASE"] === "true",
        migrationMode: "apply",
        migrationDeploymentContext: "test",
        migrationLockTimeoutSeconds: 30,
      }),
      migrationsFolder,
    });
  }, 60_000);
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  /** A seeded evaluation account shaped as the API creates it: an EVALUATION-scope subscription. */
  async function evaluationAccount(
    withSubscription = true,
    id: string = randomUUID(),
    db: IsolatedTestDatabase = database,
  ): Promise<{
    accountId: string;
    challengeId: string;
    userId: string;
  }> {
    const q = (text: string, params: unknown[]) => db.client.query(text, params);
    const userId = randomUUID(),
      accountId = id,
      productId = randomUUID(),
      orderId = randomUUID(),
      challengeId = randomUUID(),
      phaseId = randomUUID();
    await q(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,(SELECT COALESCE(max(display_number),100000)+1 FROM users),$2,$2,'ACTIVE',$3,$3)",
      [userId, `seed-${userId}@seed.propventuras.test`, AT],
    );
    await q(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,'ACTIVE','{"originalRules":true}',1,$3,$3)`,
      [accountId, userId, AT],
    );
    await q(
      "INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at) VALUES($1::uuid,1,'ONE_STEP',100000,69.99,'USD','ACTIVE','WEEKLY',$2,$2)",
      [productId, AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(db, {
      userId,
      challengeProductId: productId,
      productSnapshot: { fixture: "seed-funded-promotion" },
      unitBaseAmount: "69.99",
      unitFinalAmount: "69.99",
      createdAt: AT,
    });
    await q(
      `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at) VALUES($1::uuid,$1::text,$2,$3,$4,'{}',69.99,69.99,'USD','NONE','COMPLETED',$5,$5)`,
      [orderId, checkoutId, userId, productId, AT],
    );
    await q(
      `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at) VALUES($1::uuid,$2,$3,'ONE_STEP',100000,1,1,'ACTIVE',$4)`,
      [challengeId, userId, orderId, AT],
    );
    await q(
      `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at) VALUES($1::uuid,$2::uuid,1,'{}',12,'PENDING',$3)`,
      [phaseId, challengeId, AT],
    );
    await q(
      `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,status,created_at) VALUES($1::uuid,$2,1,$3::uuid,$3::text,1,'PENDING',$4)`,
      [randomUUID(), phaseId, accountId, AT],
    );
    await q(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,updated_at) VALUES($1::uuid,'TRAILING_BALANCE',100000,NULL,90000,10,$2)`,
      [accountId, AT],
    );
    // Real settlement leaves an opened EVALUATION lifecycle mapped to the challenge's trading account
    // (rolling-fulfillment.ts, createAccountLifecycleForActivation then openAccountLifecycle).
    await withTransaction(db.client.pool, async (tx) => {
      const lifecycle = await createAccountLifecycleForActivation(tx, {
        scope: "EVALUATION",
        challengeId,
        tradingAccountId: accountId,
      });
      await openAccountLifecycle(tx, lifecycle);
    });
    if (!withSubscription) return { accountId, challengeId, userId };
    // Rolling shape, as the commerce module writes it: unpaid, no funded account, price lineage.
    await q(
      `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,evaluation_challenge_id,account_size,weekly_fee,scope,plan,price_version_id,billing_state,created_at,updated_at,version)
       SELECT $1::uuid,$2,$3,$4,v.account_size,v.unit_price,'EVALUATION',v.plan,v.id,'PENDING',$5,$5,0
         FROM subscription_price_versions v WHERE v.plan='ONE_STEP' AND v.account_size=100000 AND v.status='PUBLISHED'`,
      [randomUUID(), userId, checkoutId, challengeId, AT],
    );
    const created = await q(
      "SELECT 1 FROM weekly_subscriptions WHERE evaluation_challenge_id=$1 AND scope='EVALUATION'",
      [challengeId],
    );
    expect(
      created.rowCount,
      "fixture needs a PUBLISHED ONE_STEP 100000 price version from the migrations",
    ).toBe(1);
    return { accountId, challengeId, userId };
  }

  it("promotes an evaluation account with a FUNDED-scope subscription that satisfies the schema", async () => {
    const { accountId, challengeId } = await evaluationAccount();
    await expect(promoteSeedAccountToFunded(database.client.pool, accountId)).resolves.toBe(true);
    const funded = (
      await database.client.query<{ id: string }>(
        "SELECT id::text FROM funded_accounts WHERE source_challenge_id=$1",
        [challengeId],
      )
    ).rows[0];
    expect(funded).toBeDefined();
    const subscriptions = (
      await database.client.query<{
        scope: string;
        funded_account_id: string | null;
        evaluation_challenge_id: string | null;
        paid_through: Date | null;
        weekly_fee: string;
      }>(
        "SELECT scope,funded_account_id::text,evaluation_challenge_id::text,paid_through,weekly_fee::text FROM weekly_subscriptions s WHERE user_id=(SELECT user_id FROM trading_accounts WHERE id=$1) ORDER BY scope",
        [accountId],
      )
    ).rows;
    expect(subscriptions.map((s) => s.scope)).toEqual(["EVALUATION", "FUNDED"]);
    expect(subscriptions[0]).toMatchObject({
      funded_account_id: null,
      evaluation_challenge_id: challengeId,
    });
    expect(subscriptions[1]).toMatchObject({
      funded_account_id: funded?.id,
      evaluation_challenge_id: null,
      weekly_fee: "69.99000000",
    });
    expect(subscriptions[1]?.paid_through).toBeInstanceOf(Date);
    const one = async <T extends Record<string, unknown>>(text: string, params: unknown[]) =>
      (await database.client.query<T>(text, params)).rows[0];
    // The product activates onto a NEW trading account; the challenge account keeps its purpose.
    const instance = await one<{ trading_account_id: string }>(
      "SELECT trading_account_id::text FROM funded_account_instances WHERE funded_account_id=$1",
      [funded?.id],
    );
    const fundedAccountId = instance?.trading_account_id;
    expect(fundedAccountId).toBeDefined();
    expect(fundedAccountId).not.toBe(accountId);
    expect(
      await one("SELECT purpose FROM trading_accounts WHERE id=$1", [fundedAccountId]),
    ).toEqual({ purpose: "FUNDED" });
    expect(await one("SELECT purpose FROM trading_accounts WHERE id=$1", [accountId])).toEqual({
      purpose: "CHALLENGE",
    });
    expect(
      await one(
        "SELECT drawdown_type,highest_balance::text,reference_balance::text,current_floor::text,rule_percent::text FROM drawdown_states WHERE trading_account_id=$1",
        [fundedAccountId],
      ),
    ).toEqual({
      drawdown_type: "STATIC",
      highest_balance: null,
      reference_balance: "100000.00000000",
      current_floor: "98000.00000000",
      rule_percent: "2.00000000",
    });
    expect(
      await one(
        "SELECT status,original_funded_size::text,current_funded_size::text,mode FROM funded_accounts WHERE id=$1",
        [funded?.id],
      ),
    ).toEqual({
      status: "ACTIVE",
      original_funded_size: "100000.00000000",
      current_funded_size: "100000.00000000",
      mode: "UNIVERSAL",
    });
    expect(
      await one(
        "SELECT status,instance_number,trading_account_id::text FROM funded_account_instances WHERE funded_account_id=$1",
        [funded?.id],
      ),
    ).toEqual({ status: "ACTIVE", instance_number: 1, trading_account_id: fundedAccountId });
    const evaluationRow = await one<{ price_version_id: string }>(
      "SELECT price_version_id::text FROM weekly_subscriptions WHERE evaluation_challenge_id=$1",
      [challengeId],
    );
    expect(
      await one(
        "SELECT plan,price_version_id::text,account_size::text,billing_state FROM weekly_subscriptions WHERE funded_account_id=$1",
        [funded?.id],
      ),
    ).toEqual({
      plan: "ONE_STEP",
      price_version_id: evaluationRow?.price_version_id,
      account_size: "100000.00000000",
      billing_state: "PAID",
    });
    expect(
      await one("SELECT status FROM kyc_cases WHERE source_challenge_id=$1", [challengeId]),
    ).toEqual({ status: "APPROVED" });
  }, 30_000);

  it("pays the funded activation as the product records it and passes the payout subscription gate", async () => {
    const { accountId } = await evaluationAccount();
    await expect(promoteSeedAccountToFunded(database.client.pool, accountId)).resolves.toBe(true);
    const q = <T extends Record<string, unknown>>(text: string, params: unknown[]) =>
      database.client.query<T>(text, params);
    const fundedRow = (
      await q<{ id: string; trading_account_id: string }>(
        "SELECT f.id::text, i.trading_account_id::text FROM funded_accounts f JOIN funded_account_instances i ON i.funded_account_id=f.id JOIN challenge_phases p ON p.challenge_id=f.source_challenge_id JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE a.trading_account_id=$1",
        [accountId],
      )
    ).rows[0];
    const funded = fundedRow?.id;
    const fundedAccountId = fundedRow?.trading_account_id;
    expect(funded).toBeDefined();
    const sub = (
      await q<{ id: string; billing_state: string; in_future: boolean }>(
        "SELECT id::text,billing_state,(paid_through>public.prop_venturas_risk_now()+interval '6 days') AS in_future FROM weekly_subscriptions WHERE funded_account_id=$1",
        [funded],
      )
    ).rows[0];
    expect(sub).toMatchObject({ billing_state: "PAID", in_future: true });
    const obligation = (
      await q<Record<string, unknown>>(
        "SELECT id::text,purpose,amount::text,commission_basis::text,discount_amount::text,state,purchased_weeks,duration_seconds::text,unit_price::text,commission_category FROM billing_obligations WHERE subscription_id=$1",
        [sub?.id],
      )
    ).rows;
    expect(obligation).toHaveLength(1);
    expect(obligation[0]).toMatchObject({
      purpose: "FUNDED_ACTIVATION",
      amount: "69.99000000",
      commission_basis: "69.99000000",
      discount_amount: "0.00000000",
      state: "SETTLED",
      purchased_weeks: 1,
      duration_seconds: "604800",
      unit_price: "69.99000000",
      commission_category: "FIRST_PURCHASE",
    });
    const payment = (
      await q<Record<string, unknown>>(
        "SELECT id::text,status,purpose,confirmed_at FROM payments WHERE billing_obligation_id=$1",
        [obligation[0]?.["id"]],
      )
    ).rows;
    expect(payment).toHaveLength(1);
    expect(payment[0]).toMatchObject({ status: "CONFIRMED", purpose: "FUNDED_ACTIVATION" });
    expect(payment[0]?.["confirmed_at"]).toBeInstanceOf(Date);
    const entries = (
      await q<Record<string, unknown>>(
        `SELECT e.ledger_scope,e.direction,e.amount::text,e.entry_type,t.transaction_type,t.status
           FROM ledger_transactions t JOIN ledger_entries e ON e.ledger_transaction_id=t.id
          WHERE t.source_id=$1 ORDER BY e.direction`,
        [payment[0]?.["id"]],
      )
    ).rows;
    expect(entries).toEqual([
      {
        ledger_scope: "SUBSCRIPTION_REVENUE",
        direction: "CREDIT",
        amount: "69.99000000",
        entry_type: "WEEKLY_BILLING_RECEIPT",
        transaction_type: "WEEKLY_BILLING_RECEIPT",
        status: "POSTED",
      },
      {
        ledger_scope: "PROVIDER_CLEARING",
        direction: "DEBIT",
        amount: "69.99000000",
        entry_type: "WEEKLY_BILLING_RECEIPT",
        transaction_type: "WEEKLY_BILLING_RECEIPT",
        status: "POSTED",
      },
    ]);
    const periods = (
      await q<Record<string, unknown>>(
        "SELECT payment_id::text,obligation_id::text,ledger_transaction_id::text,kind FROM billing_periods WHERE subscription_id=$1",
        [sub?.id],
      )
    ).rows;
    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({
      payment_id: payment[0]?.["id"],
      obligation_id: obligation[0]?.["id"],
      kind: "INITIAL",
    });
    const snapshot = (
      await q<{ rule_snapshot_version: number; rule_snapshot: unknown; public_account_id: string }>(
        "SELECT rule_snapshot_version,rule_snapshot,public_account_id FROM trading_accounts WHERE id=$1",
        [fundedAccountId],
      )
    ).rows[0];
    expect(snapshot?.rule_snapshot_version).toBe(2);
    expect(snapshot?.public_account_id).toBe(funded);
    // Literal copy of buildFundedRuleSnapshot (funded-static-risk-policy.ts:70-117) for UNIVERSAL, 100000.
    expect(snapshot?.rule_snapshot).toEqual({
      schemaVersion: 1,
      fundedMode: "UNIVERSAL",
      newsOperationalPolicy: {
        policyId: "NEWS-RULES-001",
        provider: "FOREX_FACTORY",
        impact: "HIGH",
        scope: "ALL_FUNDED_INSTRUMENTS",
        windowMinutes: 3,
        interval: "HALF_OPEN",
        pendingEntries: "CANCEL",
        openPositions: "CLOSE_AT_EXECUTABLE_PRICES",
        entryLockedUntilReconciled: true,
        calendarMaximumAgeMinutes: 30,
        strikes: false,
      },
      staticDrawdownPct: "2.00000000",
      staticDrawdownReference: "ORIGINAL_FUNDED_STARTING_BALANCE",
      staticDrawdownFloor: "98000.00000000",
      payoutSplitSequence: [
        "60.00000000",
        "70.00000000",
        "80.00000000",
        "90.00000000",
        "100.00000000",
      ],
      minimumPayoutPercent: "2.00000000",
      minimumPayout: "2000.00000000",
      eaBotsAllowed: false,
      overnightAllowed: true,
      weekendAllowed: true,
      dailyLossRule: null,
      trailingLossRule: null,
      profitTarget: null,
      maximumDurationDays: null,
      consistencyRule: null,
      paidResetAllowed: false,
      minimumTradingDays: 0,
    });
    // The payout subscription gate: the product's mapping reader, then a copy of the entitlement query
    // from DrizzleUniversalPayoutService (drizzle-universal-payout-service.ts near line 315, "entitled").
    // The `entitled` SQL below must stay equal to that file; the harness cannot import apps/api.
    const mapping = await readPayoutLifecycleMapping(database.client.pool, fundedAccountId!);
    expect(mapping).not.toBeNull();
    const gate = (
      await q<{ state: string; entitled: boolean }>(
        `SELECT l.state,
        EXISTS (SELECT 1 FROM weekly_subscriptions s WHERE s.funded_account_id=l.funded_account_id AND s.evaluation_challenge_id IS NULL AND s.paid_through>public.prop_venturas_risk_now()) AS entitled
        FROM account_lifecycles l WHERE l.id=$1`,
        [mapping?.lifecycleId],
      )
    ).rows[0];
    expect(gate).toEqual({ state: "OPEN", entitled: true });
  }, 30_000);

  it("leaves a challenge account without an evaluation subscription untouched", async () => {
    const { accountId, challengeId } = await evaluationAccount(false);
    await expect(promoteSeedAccountToFunded(database.client.pool, accountId)).resolves.toBe(false);
    const count = async (text: string, params: unknown[]) =>
      (await database.client.query<{ n: string }>(text, params)).rows[0]?.n;
    expect(
      await count("SELECT count(*)::text n FROM funded_accounts WHERE source_challenge_id=$1", [
        challengeId,
      ]),
    ).toBe("0");
    expect(
      (
        await database.client.query<{ purpose: string }>(
          "SELECT purpose FROM trading_accounts WHERE id=$1",
          [accountId],
        )
      ).rows[0]?.purpose,
    ).toBe("CHALLENGE");
    expect(
      await count(
        "SELECT count(*)::text n FROM weekly_subscriptions WHERE user_id=(SELECT user_id FROM trading_accounts WHERE id=$1)",
        [accountId],
      ),
    ).toBe("0");
  });

  it("seedVariants promotes a funded-bucket account once and a second run changes nothing", async () => {
    const own = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase({
        appEnv: "test",
        databaseUrl: process.env["DATABASE_URL"] ?? "",
        allowDestructiveTestDatabase: process.env["ALLOW_DESTRUCTIVE_TEST_DATABASE"] === "true",
        migrationMode: "apply",
        migrationDeploymentContext: "test",
        migrationLockTimeoutSeconds: 30,
      }),
      migrationsFolder,
    });
    try {
      let fundedId = randomUUID();
      while (variantFor(fundedId) !== "FUNDED") fundedId = randomUUID();
      await evaluationAccount(true, fundedId, own);
      const count = async (text: string) =>
        (await own.client.query<{ n: string }>(text, [])).rows[0]?.n;
      const snapshot = async () => ({
        funded: await count("SELECT count(*)::text n FROM funded_accounts"),
        fundedSubscriptions: await count(
          "SELECT count(*)::text n FROM weekly_subscriptions WHERE scope='FUNDED'",
        ),
        lifecycles: await count("SELECT count(*)::text n FROM account_lifecycles"),
        tradingAccounts: await count("SELECT count(*)::text n FROM trading_accounts"),
        obligations: await count("SELECT count(*)::text n FROM billing_obligations"),
        payments: await count("SELECT count(*)::text n FROM payments"),
        ledgerTransactions: await count("SELECT count(*)::text n FROM ledger_transactions"),
      });
      const before = await snapshot();
      expect(before.funded).toBe("0");
      await expect(seedVariants(own.client.pool)).resolves.toEqual({
        funded: 1,
        failed: 0,
        pendingReview: 0,
      });
      const afterFirst = await snapshot();
      expect(afterFirst).toEqual({
        funded: "1",
        fundedSubscriptions: "1",
        lifecycles: "2",
        tradingAccounts: "2",
        obligations: "1",
        payments: "1",
        ledgerTransactions: "1",
      });
      await expect(seedVariants(own.client.pool)).resolves.toEqual({
        funded: 0,
        failed: 0,
        pendingReview: 0,
      });
      expect(await snapshot()).toEqual(afterFirst);
    } finally {
      await own.close();
      await own.destroy();
    }
  }, 60_000);
});
