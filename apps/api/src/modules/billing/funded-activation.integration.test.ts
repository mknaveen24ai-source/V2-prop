import { NowPaymentsTestRig, testPaymentPolicy } from "../commerce/testing/nowpayments-test-rig.js";
import { deployRollingCatalog } from "../commerce/testing/payment-test-database.js";
/**
 * PV-ROLLING-MODEL-002 Phase 6 (design 7.2, 7.3, 9): paid Funded activation on a real PostgreSQL
 * schema. FA-1..FA-14 and races R6/R7 (V22), FA-23-1..3 (V23: the static 2% floor), FAL-LEG-1 (the
 * unmapped legacy activation is retired in Phase 10: shell only).
 *
 * Journeys are bought through the real rolling pipeline (purchase, invoice, confirmation), so every
 * evaluation account is lifecycle-mapped. Only facts the Phase 6 trader flow produces elsewhere
 * (U3 final pass, Admin KYC) are planted: PASSED status, an approved KYC case, an overridden origin
 * plan, a COMPLETED lifecycle. Planting runs with the user triggers of the touched table off in the
 * disposable database. Every race proves its overlap with `pg_stat_activity` before it releases.
 */
import { randomUUID } from "node:crypto";
import { withTransaction } from "@propfirm/database";
import type { IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { MockPaymentProvider, type PaymentInvoice } from "@propfirm/providers";
import { APPROVED_EVALUATION_PRICES } from "@propfirm/shared/challenge-products";
import { SystemClock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  openFactoryDatabase,
  seedAdmin,
  seedAffiliate,
  seedUser,
  type SeededAdmin,
} from "../affiliates/affiliate-test-fixtures.js";
import { AffiliateCategoryPolicyService } from "../affiliates/affiliate-category-policy-service.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "../commerce/infrastructure/drizzle-payment-persistence.js";
import {
  DrizzleUniversalFundedService,
  FundedActivationEligibility,
  activateFundedForPaidSubscription,
} from "../funded/infrastructure/index.js";
import { type IssueResult, type RollingObligationView } from "./billing-port.js";
import { BillingRouter } from "./billing-router.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";
import { RollingBillingService } from "./rolling-billing-service.js";
import { LegacyBillingRetirement } from "./legacy-billing-retirement.js";

const TS = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const SIZES = ["10000", "25000", "50000", "100000", "200000"] as const;
type Size = (typeof SIZES)[number];
type Plan = "ONE_STEP" | "TWO_STEP";
const price = (plan: Plan, size: Size) => APPROVED_EVALUATION_PRICES[plan][`${size}.00000000`];
const floorOf = (size: Size) => (Number(size) * 0.98).toFixed(8);

interface Blocker {
  readonly pid: number;
  release(end?: "COMMIT" | "ROLLBACK"): Promise<void>;
}

describe("paid Funded activation on PostgreSQL (FA)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  const clock = new SystemClock();
  let provider: MockPaymentProvider;
  let rolling: RollingBillingService;
  let funded: DrizzleUniversalFundedService;
  let payments: DrizzlePaymentPersistence;
  let initiation: InitiateBillingPayment;
  let settlement: NowPaymentsTestRig;
  const productBySize = new Map<string, string>();

  const q = <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ) => db.client.query<T>(sql, [...params]);
  const row = async <T extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<T> => {
    const found = (await q<T>(sql, params)).rows[0];
    if (found === undefined) throw new Error(`ROW_EXPECTED: ${sql.slice(0, 80)}`);
    return found;
  };
  const count = async (sql: string, params: readonly unknown[] = []) =>
    Number((await row<{ n: string }>(`SELECT count(*)::text AS n FROM (${sql}) t`, params)).n);
  const setCap = (cap: number) =>
    q("UPDATE platform_limits SET max_funded_accounts_per_user=$1 WHERE id=1", [cap]);

  /** Runs `change` with the user triggers of `table` off (disposable database only). */
  async function planted(table: string, change: () => Promise<unknown>): Promise<void> {
    await q(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    try {
      await change();
    } finally {
      await q(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    }
  }

  beforeAll(async () => {
    db = await openFactoryDatabase();
    // The deployed catalog (P0-7): production never sells from the pre-flip 9..99 rows.
    await deployRollingCatalog(db);
    admin = await seedAdmin(db, new Date());
    await q("UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'", [
      new Date("2026-01-01T00:00:00Z"),
    ]);
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(db.client);
    const orders = new CreateChallengeOrderUseCase(
      commerce,
      creation,
      new DrizzleActiveChallengeRuleResolver(db.client),
      clock,
      { generate: randomUUID },
    );
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    funded = new DrizzleUniversalFundedService(db.client);
    rolling = new RollingBillingService({
      database: db.client,
      clock,
      orders,
      fulfillment,
      eligibility: new FundedActivationEligibility(),
      fundedActivation: { activate: activateFundedForPaidSubscription },
    });
    const router = new BillingRouter(new LegacyBillingRetirement(db.client, clock), rolling);
    payments = new DrizzlePaymentPersistence(db.client, router);
    provider = new MockPaymentProvider({ clock });
    initiation = new InitiateBillingPayment(router, payments, provider, testPaymentPolicy());
    settlement = new NowPaymentsTestRig({
      persistence: payments,
      provider,
      fulfillment: fulfillment,
      clock: clock,
      billing: router,
    });
    for (const found of (
      await q<{ id: string; size: string }>(
        `SELECT p.id, trunc(p.account_size)::text AS size FROM challenge_products p
           JOIN challenge_models m ON m.id=p.model_id
          WHERE p.billing_kind='WEEKLY' AND p.challenge_type='ONE_STEP' AND p.status='ACTIVE'
            AND m.status='ACTIVE'`,
      )
    ).rows)
      productBySize.set(found.size, found.id);
    await setCap(10);
  }, 120_000);

  afterEach(async () => {
    await setCap(10);
  });

  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  // ---------------------------------------------------------------------------------------------
  // Fixtures
  // ---------------------------------------------------------------------------------------------

  function issued(result: IssueResult): RollingObligationView {
    if (result.outcome !== "ISSUED") throw new Error(`NOT_ISSUED:${JSON.stringify(result)}`);
    return result.obligation;
  }

  async function invoiceFor(userId: string, obligationId: string) {
    const created = await initiation.execute({
      userId,
      obligationId,
      idempotencyKey: randomUUID(),
    });
    const payment = await payments.getPaymentByPublicId(created.paymentId);
    return {
      paymentId: payment.id,
      invoice: await provider.getInvoice(payment.providerReference!),
    };
  }
  const complete = (invoice: PaymentInvoice) =>
    settlement.apply({
      invoice: { ...invoice, status: "completed", receivedAmount: "0.001" },
      trigger: "SCHEDULED",
    });

  interface Journey {
    readonly userId: string;
    readonly challengeId: string;
    readonly evaluationSubscriptionId: string;
    readonly fundedAccountId: string;
    readonly plan: Plan;
    readonly size: Size;
  }

  /**
   * One evaluation journey bought and paid through the real pipeline, then PASSED with approved KYC
   * (planted), then the Funded shell created by `ensureForApprovedChallenge`.
   */
  async function journey(
    options: { userId?: string; size?: Size; plan?: Plan; shell?: boolean } = {},
  ): Promise<Journey> {
    const userId = options.userId ?? (await seedUser(db, new Date()));
    const size = options.size ?? "10000";
    const plan = options.plan ?? "ONE_STEP";
    const purchase = issued(
      await rolling.issue({
        userId,
        kind: "PURCHASE",
        productId: productBySize.get(size)!,
        weeks: 1,
        idempotencyKey: randomUUID(),
      }),
    );
    await complete((await invoiceFor(userId, purchase.obligationId)).invoice);
    const { evaluation_challenge_id: challengeId } = await row<{
      evaluation_challenge_id: string;
    }>("SELECT evaluation_challenge_id FROM weekly_subscriptions WHERE id=$1", [
      purchase.subscriptionId,
    ]);
    await planted("challenges", () =>
      q(
        "UPDATE challenges SET status='PASSED', completed_at=now(), challenge_type=$2 WHERE id=$1",
        [challengeId, plan],
      ),
    );
    await q(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',now(),now(),now(),3)`,
      [randomUUID(), userId, challengeId],
    );
    const shell = await funded.ensureForApprovedChallenge(challengeId, new Date());
    return {
      userId,
      challengeId,
      evaluationSubscriptionId: purchase.subscriptionId,
      fundedAccountId: shell.fundedAccountId,
      plan,
      size,
    };
  }

  const sell = (
    j: Journey,
    weeks = 1,
    extra: Partial<Parameters<RollingBillingService["issue"]>[0]> = {},
  ) =>
    rolling.issue({
      userId: j.userId,
      kind: "FUNDED_ACTIVATION",
      fundedAccountId: j.fundedAccountId,
      weeks,
      idempotencyKey: randomUUID(),
      ...extra,
    });

  async function payFunded(j: Journey, weeks = 1) {
    const obligation = issued(await sell(j, weeks));
    const due = await invoiceFor(j.userId, obligation.obligationId);
    await complete(due.invoice);
    return { obligation, ...due };
  }

  const shellRow = (id: string) =>
    row<{
      status: string;
      activated_at: Date | null;
      inactivity_deadline_at: Date | null;
      last_closed_trade_at: Date | null;
      version: string;
    }>(
      `SELECT status, activated_at, inactivity_deadline_at, last_closed_trade_at, version::text
         FROM funded_accounts WHERE id=$1`,
      [id],
    );
  const subscriptionOf = (fundedAccountId: string) =>
    row<{
      id: string;
      scope: string;
      plan: string;
      size: string;
      fee: string;
      paid_through: string | null;
      checkout: string | null;
      evaluation: string | null;
    }>(
      `SELECT id, scope, plan, trunc(account_size)::text AS size, weekly_fee::text AS fee,
              ${TS("paid_through")} AS paid_through, initial_checkout_id AS checkout,
              evaluation_challenge_id AS evaluation
         FROM weekly_subscriptions WHERE funded_account_id=$1`,
      [fundedAccountId],
    );
  const obligationRow = (id: string) =>
    row<{
      state: string;
      purpose: string;
      amount: string;
      unit_price: string;
      category: string;
      review_reason: string | null;
    }>(
      `SELECT state, purpose, amount::text, unit_price::text, commission_category AS category,
              review_reason FROM billing_obligations WHERE id=$1`,
      [id],
    );
  const outbox = async (type: string, aggregateId: string) =>
    count("SELECT 1 FROM outbox_messages WHERE event_type=$1 AND aggregate_id=$2", [
      type,
      aggregateId,
    ]);
  const fundedRuntime = (fundedAccountId: string) =>
    row<{
      trading_account_id: string;
      purpose: string;
      status: string;
      balance: string;
      rule: Record<string, unknown>;
      drawdown_type: string;
      reference: string;
      floor: string;
      percent: string;
      highest: string | null;
      instances: string;
    }>(
      `SELECT t.id AS trading_account_id, t.purpose, t.status, t.balance::text, t.rule_snapshot AS rule,
              d.drawdown_type, d.reference_balance::text AS reference, d.current_floor::text AS floor,
              d.rule_percent::text AS percent, d.highest_balance::text AS highest,
              (SELECT count(*)::text FROM funded_account_instances WHERE funded_account_id=$1) AS instances
         FROM funded_account_instances i JOIN trading_accounts t ON t.id=i.trading_account_id
         JOIN drawdown_states d ON d.trading_account_id=t.id WHERE i.funded_account_id=$1`,
      [fundedAccountId],
    );

  // ---------------------------------------------------------------------------------------------
  // Barrier (pg_stat_activity, never a sleep)
  // ---------------------------------------------------------------------------------------------

  async function hold(sql: string, params: readonly unknown[]): Promise<Blocker> {
    const client = await db.client.pool.connect();
    try {
      await client.query("BEGIN");
      const pid = Number(
        (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid,
      );
      await client.query(sql, [...params]);
      return {
        pid,
        release: async (end = "COMMIT") => {
          try {
            await client.query(end);
          } finally {
            client.release();
          }
        },
      };
    } catch (error) {
      client.release(true);
      throw error;
    }
  }
  async function waitForLockWaiters(blockerPid: number, minimum: number): Promise<void> {
    const limit = Date.now() + 8000;
    for (;;) {
      const seen = Number(
        (
          await row<{ n: string }>(
            `SELECT count(*)::text AS n FROM pg_stat_activity
              WHERE datname = current_database() AND pid NOT IN ($1, pg_backend_pid())
                AND wait_event_type = 'Lock' AND state = 'active'`,
            [blockerPid],
          )
        ).n,
      );
      if (seen >= minimum) return;
      if (Date.now() > limit) throw new Error(`NO_LOCK_WAIT_OBSERVED:${seen}/${minimum}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  async function race(
    userId: string,
    contenders: readonly (() => Promise<unknown>)[],
  ): Promise<PromiseSettledResult<unknown>[]> {
    const blocker = await hold("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
    const settled = Promise.allSettled(contenders.map((start) => start()));
    try {
      await waitForLockWaiters(blocker.pid, contenders.length);
    } catch (error) {
      await blocker.release("ROLLBACK");
      await settled;
      throw error;
    }
    await blocker.release("COMMIT");
    return settled;
  }

  // ---------------------------------------------------------------------------------------------
  // The shell (design 7.2)
  // ---------------------------------------------------------------------------------------------

  it.each(["ONE_STEP", "TWO_STEP"] as const)(
    "FA-1 (%s origin) approval creates only the shell: no account, no activation, no subscription change",
    async (plan) => {
      const j = await journey({ plan });
      const before = await row<{ paid_through: string | null; version: string }>(
        `SELECT ${TS("paid_through")} AS paid_through, version::text FROM weekly_subscriptions WHERE id=$1`,
        [j.evaluationSubscriptionId],
      );
      const shell = await shellRow(j.fundedAccountId);
      expect(shell).toMatchObject({
        status: "PENDING_ACTIVATION",
        activated_at: null,
        inactivity_deadline_at: null,
      });
      expect(
        await count("SELECT 1 FROM funded_account_instances WHERE funded_account_id=$1", [
          j.fundedAccountId,
        ]),
      ).toBe(0);
      expect(
        await count("SELECT 1 FROM trading_accounts WHERE user_id=$1 AND purpose='FUNDED'", [
          j.userId,
        ]),
      ).toBe(0);
      expect(
        await count("SELECT 1 FROM weekly_subscriptions WHERE funded_account_id=$1", [
          j.fundedAccountId,
        ]),
      ).toBe(0);
      expect(await outbox("FundedSubscriptionActivationRequired", j.fundedAccountId)).toBe(1);
      expect(await outbox("UniversalFundedActivated", j.fundedAccountId)).toBe(0);
      // A replay (the KYC service and the risk-hold service both call it) changes nothing.
      const again = await funded.ensureForApprovedChallenge(j.challengeId, new Date());
      expect(again).toMatchObject({
        fundedAccountId: j.fundedAccountId,
        status: "PENDING_ACTIVATION",
      });
      expect(await outbox("FundedSubscriptionActivationRequired", j.fundedAccountId)).toBe(1);
      const after = await row<{ paid_through: string | null; version: string }>(
        `SELECT ${TS("paid_through")} AS paid_through, version::text FROM weekly_subscriptions WHERE id=$1`,
        [j.evaluationSubscriptionId],
      );
      expect(after).toEqual(before);
    },
  );

  it("FAL-LEG-1 an unmapped passed challenge gets only a shell: no immediate activation, no 30-day deadline", async () => {
    const userId = await seedUser(db, new Date());
    const challengeId = randomUUID();
    const now = new Date();
    const product = productBySize.get("10000")!;
    const checkoutId = randomUUID();
    const orderId = randomUUID();
    await q(
      `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
      [checkoutId, randomUUID(), userId, product, randomUUID(), randomUUID(), now],
    );
    await q(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, userId, product, now],
    );
    await q(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,5000,1,1,'PASSED',$4,$4,1)`,
      [challengeId, userId, orderId, now],
    );
    await q(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [randomUUID(), userId, challengeId, now],
    );
    const result = await funded.ensureForApprovedChallenge(challengeId, now);
    // Phase 10 (DESIGN 3.2): the unmapped immediate activation, its 30 day deadline and the
    // subscription carry are retired. An unmapped passed challenge gets only a shell.
    expect(result.status).not.toBe("ACTIVE");
    expect(result.tradingAccountId).toBeNull();
    const legacy = await shellRow(result.fundedAccountId);
    expect(legacy.inactivity_deadline_at).toBeNull();
    expect(await outbox("UniversalFundedActivated", result.fundedAccountId)).toBe(0);
    expect(await outbox("FundedSubscriptionActivationRequired", result.fundedAccountId)).toBe(0);
    await expect(funded.activatePending(result.fundedAccountId, now)).rejects.toMatchObject({
      code: "FUNDED_ACTIVATION_NOT_ALLOWED",
    });
    expect(
      await count("SELECT 1 FROM account_lifecycles WHERE funded_account_id=$1", [
        result.fundedAccountId,
      ]),
    ).toBe(0);
  });

  // ---------------------------------------------------------------------------------------------
  // The sale (design 7.3)
  // ---------------------------------------------------------------------------------------------

  it.each(["ONE_STEP", "TWO_STEP"] as const)(
    "FA-2 (%s origin) prices by origin plan and size, with a FUNDED subscription and no checkout",
    async (plan) => {
      const j = await journey({ plan });
      await expect(sell(j, 3)).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
      expect(
        await count("SELECT 1 FROM weekly_subscriptions WHERE funded_account_id=$1", [
          j.fundedAccountId,
        ]),
      ).toBe(0);
      const three = issued(await sell(j, 1));
      const unit = price(plan, "10000");
      expect(three).toMatchObject({
        purpose: "FUNDED_ACTIVATION",
        purchasedWeeks: 1,
        unitPrice: unit,
        discountSource: "NONE",
        discountAmount: "0.00000000",
        commissionCategory: "FIRST_PURCHASE",
        state: "DUE",
        evaluationChallengeId: null,
      });
      expect(Number(three.amount)).toBeCloseTo(Number(unit), 8);
      expect(three.baseAmount).toBe(three.amount);
      const subscription = await subscriptionOf(j.fundedAccountId);
      expect(subscription).toMatchObject({
        scope: "FUNDED",
        plan,
        size: "10000",
        fee: unit,
        paid_through: null,
        checkout: null,
        evaluation: null,
      });
      expect(subscription.id).toBe(three.subscriptionId);
      // The same key replays; a new key on the still-unpaid shell reuses its subscription.
      const one = issued(await sell(j, 1));
      expect(one.commissionCategory).toBe("FIRST_PURCHASE");
      expect(one.subscriptionId).toBe(three.subscriptionId);
      expect(one.amount).toBe(unit);
      expect(
        await count("SELECT 1 FROM weekly_subscriptions WHERE funded_account_id=$1", [
          j.fundedAccountId,
        ]),
      ).toBe(1);
      const key = randomUUID();
      const first = issued(await sell(j, 1, { idempotencyKey: key }));
      expect(issued(await sell(j, 1, { idempotencyKey: key }))).toEqual(first);
      await expect(sell(j, 3, { idempotencyKey: key })).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
      });
    },
  );

  it("FA-2b weeks outside the offered window, a stranger and an unapproved size are refused", async () => {
    const j = await journey();
    await expect(sell(j, 5)).rejects.toMatchObject({ code: "WEEKS_NOT_OFFERED" });
    await expect(sell({ ...j, userId: await seedUser(db, new Date()) })).rejects.toMatchObject({
      code: "SUBSCRIPTION_NOT_FOUND",
    });
    await expect(sell({ ...j, fundedAccountId: randomUUID() })).rejects.toMatchObject({
      code: "SUBSCRIPTION_NOT_FOUND",
    });
    await planted("funded_accounts", () =>
      q(
        "UPDATE funded_accounts SET original_funded_size=5000, current_funded_size=5000 WHERE id=$1",
        [j.fundedAccountId],
      ),
    );
    await expect(sell(j)).rejects.toMatchObject({ code: "WEEKLY_PRODUCT_NOT_SALEABLE" });
    expect(
      await count("SELECT 1 FROM weekly_subscriptions WHERE funded_account_id=$1", [
        j.fundedAccountId,
      ]),
    ).toBe(0);
  });

  it("FA-3 there is no free activation: no coupon, no admin activation, no activation without the paid subscription", async () => {
    const j = await journey();
    await expect(sell(j, 1, { couponCode: "FREE100" })).rejects.toMatchObject({
      code: "FREE_FUNDED_FORBIDDEN",
    });
    await planted("funded_accounts", () =>
      q("UPDATE funded_accounts SET status='FUNDED_ACTIVATION_PENDING' WHERE id=$1", [
        j.fundedAccountId,
      ]),
    );
    await expect(funded.activatePending(j.fundedAccountId, new Date())).rejects.toMatchObject({
      code: "FUNDED_ACTIVATION_NOT_ALLOWED",
    });
    await expect(
      withTransaction(db.client.pool, (tx) =>
        activateFundedForPaidSubscription(tx, {
          fundedAccountId: j.fundedAccountId,
          subscriptionId: j.evaluationSubscriptionId,
          now: new Date(),
        }),
      ),
    ).rejects.toMatchObject({ code: "FUNDED_ACTIVATION_NOT_ALLOWED" });
    expect(
      await count("SELECT 1 FROM funded_account_instances WHERE funded_account_id=$1", [
        j.fundedAccountId,
      ]),
    ).toBe(0);
    expect((await shellRow(j.fundedAccountId)).status).toBe("FUNDED_ACTIVATION_PENDING");
    // A shell that was created while capacity was full is still sellable once capacity allows (DEV-1).
    expect(issued(await sell(j)).purpose).toBe("FUNDED_ACTIVATION");
  });

  it("FA-4 D17 is validated before the sale: KYC and capacity", async () => {
    const kycless = await journey();
    await planted("kyc_cases", () =>
      q("UPDATE kyc_cases SET status='REJECTED' WHERE source_challenge_id=$1", [
        kycless.challengeId,
      ]),
    );
    await expect(sell(kycless)).rejects.toMatchObject({ code: "FUNDED_KYC_NOT_APPROVED" });
    expect(
      await count("SELECT 1 FROM weekly_subscriptions WHERE funded_account_id=$1", [
        kycless.fundedAccountId,
      ]),
    ).toBe(0);

    const first = await journey();
    const second = await journey({ userId: first.userId });
    await setCap(1);
    await payFunded(first);
    expect((await shellRow(first.fundedAccountId)).status).toBe("ACTIVE");
    await expect(sell(second)).rejects.toMatchObject({ code: "FUNDED_CAPACITY_EXCEEDED" });
    // An activated shell is not for sale again.
    await expect(sell(first)).rejects.toMatchObject({ code: "FUNDED_ACTIVATION_NOT_PENDING" });
  });

  // ---------------------------------------------------------------------------------------------
  // Confirmation: activation, time, held path
  // ---------------------------------------------------------------------------------------------

  it.each(["ONE_STEP", "TWO_STEP"] as const)(
    "FA-5 (%s origin) one confirmed payment activates the Funded account and starts the paid time and the 240 h deadline together",
    async (plan) => {
      const j = await journey({ plan });
      const evaluationBefore = await row<{ paid_through: string | null; version: string }>(
        `SELECT ${TS("paid_through")} AS paid_through, version::text FROM weekly_subscriptions WHERE id=$1`,
        [j.evaluationSubscriptionId],
      );
      const paid = await payFunded(j, 1);
      expect((await obligationRow(paid.obligation.obligationId)).state).toBe("SETTLED");
      const account = await shellRow(j.fundedAccountId);
      expect(account).toMatchObject({
        status: "ACTIVE",
        inactivity_deadline_at: null,
        last_closed_trade_at: null,
      });
      const runtime = await fundedRuntime(j.fundedAccountId);
      expect(runtime).toMatchObject({
        purpose: "FUNDED",
        status: "ACTIVE",
        balance: "10000.00000000",
        drawdown_type: "STATIC",
        floor: "9800.00000000",
        instances: "1",
      });
      const period = await row<{
        kind: string;
        start: string;
        end: string;
        activated: string;
        same_ms: boolean;
        weeks: number;
        seconds: string;
      }>(
        `SELECT p.kind, ${TS("p.period_start")} AS start, ${TS("p.period_end")} AS "end",
                ${TS("p.activated_at")} AS activated, p.purchased_weeks AS weeks,
                extract(epoch FROM p.period_end - p.period_start)::bigint::text AS seconds,
                f.activated_at = date_trunc('milliseconds', p.activated_at) AS same_ms
           FROM billing_periods p, funded_accounts f
          WHERE p.subscription_id=$1 AND f.id=$2`,
        [paid.obligation.subscriptionId, j.fundedAccountId],
      );
      expect(period).toMatchObject({
        kind: "INITIAL",
        weeks: 1,
        seconds: String(604800),
        same_ms: true,
      });
      expect(period.start).toBe(period.activated);
      const subscription = await subscriptionOf(j.fundedAccountId);
      expect(subscription.paid_through).toBe(period.end);
      const lifecycle = await row<{
        id: string;
        scope: string;
        state: string;
        activated: string;
        deadline: string;
        ordinal: number;
        trading_account_id: string;
        window_hours: string;
      }>(
        `SELECT l.id, l.scope, l.state, ${TS("l.activated_at")} AS activated,
                ${TS("l.inactivity_deadline_at")} AS deadline, m.ordinal, m.trading_account_id,
                extract(epoch FROM l.inactivity_deadline_at - l.activated_at)::bigint::text AS window_hours
           FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id=l.id
          WHERE l.funded_account_id=$1`,
        [j.fundedAccountId],
      );
      expect(lifecycle).toMatchObject({
        scope: "FUNDED",
        state: "OPEN",
        activated: period.activated,
        ordinal: 1,
        trading_account_id: runtime.trading_account_id,
        window_hours: String(240 * 3600),
      });
      expect(await outbox("FundedActivated", j.fundedAccountId)).toBe(1);
      expect(
        await count(
          "SELECT 1 FROM outbox_messages WHERE event_type='SubscriptionActivated' AND aggregate_id=$1",
          [lifecycle.id],
        ),
      ).toBe(1);
      expect(
        await count(
          "SELECT 1 FROM ledger_transactions WHERE source_id=$1 AND transaction_type='WEEKLY_BILLING_RECEIPT'",
          [paid.paymentId],
        ),
      ).toBe(1);
      // FA-6: no evaluation time transfers; the evaluation subscription is untouched.
      const evaluationAfter = await row<{ paid_through: string | null; version: string }>(
        `SELECT ${TS("paid_through")} AS paid_through, version::text FROM weekly_subscriptions WHERE id=$1`,
        [j.evaluationSubscriptionId],
      );
      expect(evaluationAfter).toEqual(evaluationBefore);
      expect(subscription.paid_through).not.toBe(evaluationBefore.paid_through);
    },
  );

  it("FA-7 a blocked confirmation is held: money kept, no activation, no time; release starts the full interval then", async () => {
    const j = await journey();
    const obligation = issued(await sell(j, 1));
    const due = await invoiceFor(j.userId, obligation.obligationId);
    await planted("kyc_cases", () =>
      q("UPDATE kyc_cases SET status='UNDER_REVIEW' WHERE source_challenge_id=$1", [j.challengeId]),
    );
    await complete(due.invoice);
    expect(await obligationRow(obligation.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "FUNDED_KYC_NOT_APPROVED",
    });
    expect(
      await count("SELECT 1 FROM billing_periods WHERE subscription_id=$1", [
        obligation.subscriptionId,
      ]),
    ).toBe(0);
    expect((await subscriptionOf(j.fundedAccountId)).paid_through).toBeNull();
    expect((await shellRow(j.fundedAccountId)).status).toBe("PENDING_ACTIVATION");
    expect(
      await count("SELECT 1 FROM funded_account_instances WHERE funded_account_id=$1", [
        j.fundedAccountId,
      ]),
    ).toBe(0);
    expect(
      await count("SELECT 1 FROM account_lifecycles WHERE funded_account_id=$1", [
        j.fundedAccountId,
      ]),
    ).toBe(0);
    expect(
      await count(
        "SELECT 1 FROM ledger_transactions WHERE source_id=$1 AND transaction_type='WEEKLY_BILLING_RECEIPT_HELD'",
        [due.paymentId],
      ),
    ).toBe(1);
    const heldAt = await row<{ at: string }>(
      `SELECT ${TS("updated_at")} AS at FROM billing_obligations WHERE id=$1`,
      [obligation.obligationId],
    );
    // Still blocked: the release stays held.
    const reason = "Funded KYC review";
    const still = await rolling.releaseHeldReceipt(admin.adminId, obligation.obligationId, {
      reason,
      auditEventId: await admin.audit("billing.release.funded.blocked"),
    });
    expect(still).toMatchObject({ outcome: "STILL_HELD", reason: "FUNDED_KYC_NOT_APPROVED" });
    await q("UPDATE kyc_cases SET status='APPROVED' WHERE source_challenge_id=$1", [j.challengeId]);
    const auditEventId = await admin.audit("billing.release.funded");
    const released = await rolling.releaseHeldReceipt(admin.adminId, obligation.obligationId, {
      reason,
      auditEventId,
    });
    expect(released).toMatchObject({ outcome: "GRANTED", kind: "INITIAL", released: true });
    const period = await row<{ activated: string; later: boolean; seconds: string }>(
      `SELECT ${TS("activated_at")} AS activated, activated_at > $2::timestamptz AS later,
              extract(epoch FROM period_end - period_start)::bigint::text AS seconds
         FROM billing_periods WHERE subscription_id=$1`,
      [obligation.subscriptionId, heldAt.at],
    );
    expect(period).toMatchObject({ later: true, seconds: String(604800) });
    expect((await shellRow(j.fundedAccountId)).status).toBe("ACTIVE");
    expect(
      (
        await row<{ activated: string }>(
          `SELECT ${TS("activated_at")} AS activated FROM account_lifecycles WHERE funded_account_id=$1`,
          [j.fundedAccountId],
        )
      ).activated,
    ).toBe(period.activated);
    expect(
      await rolling.releaseHeldReceipt(admin.adminId, obligation.obligationId, {
        reason,
        auditEventId,
      }),
    ).toEqual({ outcome: "REPLAYED" });
  });

  it("FA-8 capacity is checked again at confirmation: the second purchase is held, not activated", async () => {
    const a = await journey();
    const b = await journey({ userId: a.userId });
    await setCap(1);
    const obligationA = issued(await sell(a));
    const obligationB = issued(await sell(b));
    const dueA = await invoiceFor(a.userId, obligationA.obligationId);
    const dueB = await invoiceFor(b.userId, obligationB.obligationId);
    await complete(dueA.invoice);
    await complete(dueB.invoice);
    expect((await shellRow(a.fundedAccountId)).status).toBe("ACTIVE");
    expect((await shellRow(b.fundedAccountId)).status).toBe("PENDING_ACTIVATION");
    expect(await obligationRow(obligationB.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "FUNDED_CAPACITY_EXCEEDED",
    });
    expect(
      await count("SELECT 1 FROM billing_periods WHERE subscription_id=$1", [
        obligationB.subscriptionId,
      ]),
    ).toBe(0);
  });

  it("FA-9 R7 the last Funded slot goes to exactly one of two simultaneous confirmations", async () => {
    const a = await journey();
    const b = await journey({ userId: a.userId });
    await setCap(1);
    const dueA = await invoiceFor(a.userId, issued(await sell(a)).obligationId);
    const dueB = await invoiceFor(b.userId, issued(await sell(b)).obligationId);
    const results = await race(a.userId, [
      () => complete(dueA.invoice),
      () => complete(dueB.invoice),
    ]);
    for (const result of results) expect(result.status).toBe("fulfilled");
    const statuses = [
      (await shellRow(a.fundedAccountId)).status,
      (await shellRow(b.fundedAccountId)).status,
    ].sort();
    expect(statuses).toEqual(["ACTIVE", "PENDING_ACTIVATION"]);
    expect(
      await count("SELECT 1 FROM funded_accounts WHERE user_id=$1 AND status='ACTIVE'", [a.userId]),
    ).toBe(1);
    expect(
      await count(
        `SELECT 1 FROM billing_obligations o JOIN weekly_subscriptions s ON s.id=o.subscription_id
          WHERE s.user_id=$1 AND s.scope='FUNDED' AND o.state='REVIEW'
            AND o.review_reason='FUNDED_CAPACITY_EXCEEDED'`,
        [a.userId],
      ),
    ).toBe(1);
  });

  it("FA-10 R6 a duplicate confirmation of one payment yields one grant and one Funded instance", async () => {
    const j = await journey();
    const obligation = issued(await sell(j));
    const due = await invoiceFor(j.userId, obligation.obligationId);
    const results = await race(j.userId, [
      () => complete(due.invoice),
      () => complete(due.invoice),
    ]);
    for (const result of results) expect(result.status).toBe("fulfilled");
    await complete(due.invoice);
    expect(
      await count("SELECT 1 FROM billing_periods WHERE subscription_id=$1", [
        obligation.subscriptionId,
      ]),
    ).toBe(1);
    expect(
      await count("SELECT 1 FROM funded_account_instances WHERE funded_account_id=$1", [
        j.fundedAccountId,
      ]),
    ).toBe(1);
    expect(
      await count("SELECT 1 FROM trading_accounts WHERE user_id=$1 AND purpose='FUNDED'", [
        j.userId,
      ]),
    ).toBe(1);
    expect(
      await count("SELECT 1 FROM account_lifecycles WHERE funded_account_id=$1", [
        j.fundedAccountId,
      ]),
    ).toBe(1);
    expect(await outbox("FundedActivated", j.fundedAccountId)).toBe(1);
    expect(
      await count(
        "SELECT 1 FROM ledger_transactions WHERE source_id=$1 AND transaction_type='WEEKLY_BILLING_RECEIPT'",
        [due.paymentId],
      ),
    ).toBe(1);
  });

  // ---------------------------------------------------------------------------------------------
  // Renewal, completed evaluations, G4
  // ---------------------------------------------------------------------------------------------

  it("FA-11 a renewal of a COMPLETED evaluation lifecycle is refused and burns no paid time", async () => {
    const j = await journey();
    const renewal = issued(
      await rolling.issue({
        userId: j.userId,
        kind: "RENEWAL",
        subscriptionId: j.evaluationSubscriptionId,
        weeks: 1,
        idempotencyKey: randomUUID(),
      }),
    );
    await planted("account_lifecycles", () =>
      q(
        `UPDATE account_lifecycles SET state='COMPLETED', completed_at=now(), version=version+1
          WHERE challenge_id=$1`,
        [j.challengeId],
      ),
    );
    const before = await count("SELECT 1 FROM billing_obligations WHERE subscription_id=$1", [
      j.evaluationSubscriptionId,
    ]);
    await expect(
      rolling.issue({
        userId: j.userId,
        kind: "RENEWAL",
        subscriptionId: j.evaluationSubscriptionId,
        weeks: 2,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_COMPLETED" });
    // An invoice issued before completion cannot be paid either.
    await expect(
      initiation.execute({
        userId: j.userId,
        obligationId: renewal.obligationId,
        idempotencyKey: randomUUID(),
      }),
    ).rejects.toThrow(/ACCOUNT_COMPLETED/);
    expect(
      await count("SELECT 1 FROM billing_obligations WHERE subscription_id=$1", [
        j.evaluationSubscriptionId,
      ]),
    ).toBe(before);
    expect(
      await count("SELECT 1 FROM billing_periods WHERE subscription_id=$1 AND kind<>'INITIAL'", [
        j.evaluationSubscriptionId,
      ]),
    ).toBe(0);
  });

  it("FA-12 an activated Funded subscription renews as an ordinary renewal and leaves the static floor alone (FA-23-3)", async () => {
    const j = await journey({ size: "50000" });
    const paid = await payFunded(j, 1);
    const before = await fundedRuntime(j.fundedAccountId);
    const drawdownBefore = await row<Record<string, unknown>>(
      "SELECT * FROM drawdown_states WHERE trading_account_id=$1",
      [before.trading_account_id],
    );
    const renewal = issued(
      await rolling.issue({
        userId: j.userId,
        kind: "RENEWAL",
        subscriptionId: paid.obligation.subscriptionId,
        weeks: 2,
        idempotencyKey: randomUUID(),
      }),
    );
    expect(renewal).toMatchObject({
      purpose: "SUBSCRIPTION_RENEWAL",
      commissionCategory: "ORDINARY_RENEWAL",
      unitPrice: price("ONE_STEP", "50000"),
    });
    await complete((await invoiceFor(j.userId, renewal.obligationId)).invoice);
    expect(
      await count("SELECT 1 FROM billing_periods WHERE subscription_id=$1 AND kind='ADVANCE'", [
        paid.obligation.subscriptionId,
      ]),
    ).toBe(1);
    expect(await fundedRuntime(j.fundedAccountId)).toEqual(before);
    expect(
      await row<Record<string, unknown>>(
        "SELECT * FROM drawdown_states WHERE trading_account_id=$1",
        [before.trading_account_id],
      ),
    ).toEqual(drawdownBefore);
  });

  it("FA-13 the Funded eligibility port allows the evaluation scope and re-checks a Funded renewal target", async () => {
    const eligibility = new FundedActivationEligibility();
    const j = await journey();
    const context = {
      obligationId: randomUUID(),
      subscriptionId: j.evaluationSubscriptionId,
      userId: j.userId,
      scope: "EVALUATION" as const,
      purpose: "SUBSCRIPTION_PURCHASE" as const,
      plan: "ONE_STEP",
      mode: "PAYMENT" as const,
      nowText: new Date().toISOString(),
    };
    await expect(
      withTransaction(db.client.pool, (tx) => eligibility.assertConfirmable(tx, context)),
    ).resolves.toEqual({ ok: true });
    // A FUNDED context whose subscription names no Funded account is never eligible.
    await expect(
      withTransaction(db.client.pool, (tx) =>
        eligibility.assertConfirmable(tx, {
          ...context,
          scope: "FUNDED",
          purpose: "FUNDED_ACTIVATION",
        }),
      ),
    ).resolves.toEqual({ ok: false, reason: "FUNDED_ACTIVATION_NOT_PENDING" });
  });

  it("FA-14 G4 refuses an attributed Funded activation while the policy is unset and sells an unattributed one; a set policy opens it", async () => {
    const affiliate = await seedAffiliate(db, new Date(), `FA${Date.now() % 100000}`);
    const attributed = await journey();
    await rolling.recordAttribution(attributed.userId, affiliate.code);
    const subscriptionsBefore = await count(
      "SELECT 1 FROM weekly_subscriptions WHERE funded_account_id=$1",
      [attributed.fundedAccountId],
    );
    await expect(sell(attributed)).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    expect(
      await count("SELECT 1 FROM weekly_subscriptions WHERE funded_account_id=$1", [
        attributed.fundedAccountId,
      ]),
    ).toBe(subscriptionsBefore);
    // FD-3: nothing is attributed, so nothing is gated.
    const plain = await journey();
    expect(issued(await sell(plain)).commissionCategory).toBe("FIRST_PURCHASE");

    const policies = new AffiliateCategoryPolicyService(db.client);
    const draft = await policies.createDraft(
      { adminId: admin.adminId },
      {
        values: { firstFundedActivationCategory: "FIRST_PURCHASE" },
        reason: "Funded activation category",
        expectedLatestVersion: 0,
      },
    );
    const active = await policies.activate(
      { adminId: admin.adminId, auditEventId: await admin.audit("policy.activate.funded") },
      draft.id,
      { expectedActiveVersion: null },
    );
    const obligation = issued(await sell(attributed));
    expect(obligation.commissionCategory).toBe("FIRST_PURCHASE");
    expect(
      (
        await row<{ policy: string | null }>(
          "SELECT category_policy_version_id AS policy FROM billing_obligations WHERE id=$1",
          [obligation.obligationId],
        )
      ).policy,
    ).toBe(active.id);
    await complete((await invoiceFor(attributed.userId, obligation.obligationId)).invoice);
    const event = await row<{ category: string; amount: string; basis: string }>(
      `SELECT e.category, e.commission_amount::text AS amount, o.commission_basis::text AS basis
         FROM affiliate_commission_events e JOIN billing_obligations o ON o.id=e.obligation_id
        WHERE e.obligation_id=$1`,
      [obligation.obligationId],
    );
    expect(event).toMatchObject({ category: "FIRST_PURCHASE", basis: price("ONE_STEP", "10000") });
    expect(Number(event.amount)).toBeCloseTo(Number(price("ONE_STEP", "10000")) * 0.4, 7);
  });

  // ---------------------------------------------------------------------------------------------
  // V23: the static floor
  // ---------------------------------------------------------------------------------------------

  it.each(SIZES)(
    "FA-23-1 a paid activation of a $%s Funded account creates the STATIC 2% state with floor S*0.98",
    async (size) => {
      const j = await journey({ size });
      await payFunded(j);
      expect(await fundedRuntime(j.fundedAccountId)).toMatchObject({
        drawdown_type: "STATIC",
        reference: `${size}.00000000`,
        floor: floorOf(size),
        percent: "2.00000000",
        highest: null,
        balance: `${size}.00000000`,
      });
    },
  );

  it("FA-23-2 the $100K account floors at $98,000 and the rule snapshot is the Universal static rule", async () => {
    const j = await journey({ size: "100000" });
    await payFunded(j);
    const runtime = await fundedRuntime(j.fundedAccountId);
    expect(runtime.floor).toBe("98000.00000000");
    expect(runtime.rule).toMatchObject({
      fundedMode: "UNIVERSAL",
      staticDrawdownPct: "2.00000000",
    });
  });
});
