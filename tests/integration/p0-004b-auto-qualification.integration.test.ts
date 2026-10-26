import { advanceQualificationClock } from "./qualification-fixtures.js";
import { queryBalanceFixture } from "../../packages/database/dist/test-utils/index.js";
import "../../apps/api/node_modules/reflect-metadata/Reflect.js";
import { randomUUID } from "node:crypto";
import { readFile, mkdtemp, mkdir, readdir, symlink, writeFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
// This repository-level harness composes built applications through HTTP.
// No application imports another application's source or reimplements qualification.
import { loadDatabaseToolingConfig } from "../../packages/config/dist/database-tooling.js";
import type { DatabaseClient } from "../../packages/database/dist/index.js";
import { assertExposureEntitlement, withTransaction } from "../../packages/database/dist/index.js";
import { WeeklyBillingCalendar } from "../../packages/shared/dist/time/index.js";
import { MockPaymentProvider } from "../../packages/providers/dist/index.js";
import { applyMigrations } from "../../packages/database/dist/migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  setDatabaseRiskClock,
  seedWeeklyTradingFixture,
  type IsolatedTestDatabase,
} from "../../packages/database/dist/test-utils/index.js";
import type { JsonObject } from "../../packages/contracts/dist/api/index.js";
import type { ChallengeOrderId, UserId } from "../../packages/contracts/dist/ids/index.js";
import {
  CreateChallengeUseCase,
  RequestChallengeCompletionReviewUseCase,
} from "../../apps/api/dist/modules/challenges/application/index.js";
import type { ChallengeLifecycleResult } from "../../apps/api/dist/modules/challenges/application/ports.js";
import { DrizzleChallengeLifecyclePersistence } from "../../apps/api/dist/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.js";
import { DrizzleChallengeReadPersistence } from "../../apps/api/dist/modules/challenges/infrastructure/drizzle-challenge-read-persistence.js";
import { DrizzleChallengeRiskBootstrap } from "../../apps/api/dist/modules/challenges/infrastructure/drizzle-challenge-risk-bootstrap.js";
import { InternalChallengeCompletionController } from "../../apps/api/dist/modules/challenges/presentation/internal-challenge-completion.controller.js";
import { DrizzleActiveChallengeRuleResolver } from "../../apps/api/dist/modules/commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommerceReadPersistence } from "../../apps/api/dist/modules/commerce/infrastructure/drizzle-commerce-read-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../apps/engine/dist/modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { PostgresPositionClosePersistence } from "../../apps/engine/dist/modules/orders/infrastructure/postgres-position-close-persistence.js";
import { ChallengeCompletionWorker } from "../../apps/worker/dist/challenge-completion-worker.js";
import { HttpChallengeCompletionApiClient } from "../../apps/worker/dist/challenge-completion-api.client.js";
import { WeeklyBillingService } from "../../apps/api/dist/modules/billing/weekly-billing-service.js";
import { InitiateBillingPayment } from "../../apps/api/dist/modules/billing/initiate-billing-payment.js";
import { CreateChallengeOrderUseCase } from "../../apps/api/dist/modules/commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../../apps/api/dist/modules/commerce/application/fulfill-paid-challenge-order.js";
import { PaymentSettlementService } from "../../apps/api/dist/modules/commerce/application/payment-settlement.js";
import { DrizzleCommercePersistence } from "../../apps/api/dist/modules/commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "../../apps/api/dist/modules/commerce/infrastructure/drizzle-payment-persistence.js";

const authSecret = "qualification-integration-auth-secret";
vi.mock("../../packages/config/dist/server.js", () => ({
  loadApiConfig: () => ({ internal: { authSecret: "qualification-integration-auth-secret" } }),
}));
const createdAt = new Date("2026-10-06T08:00:00Z");
const executedAt = new Date("2026-10-07T12:00:00Z");
const now = new Date("2026-10-20T12:00:00Z");
const migrationsFolder = fileURLToPath(
  new URL("../../packages/database/src/migrations", import.meta.url),
);

interface Rule extends Record<string, unknown> {
  id: string;
  model_id: string;
  model_code: string;
  challenge_type: "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
  rule_version: number;
  duration_days: number | null;
  consistency_percent: string | null;
  daily_loss_percent: string;
  overall_loss_percent: string;
  phases: JsonObject[];
}

describe("P0-004B settlement, authenticated command, lifecycle, and migration against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let server: Server;
  let client: HttpChallengeCompletionApiClient;
  let completion: RequestChallengeCompletionReviewUseCase;
  let worker: ChallengeCompletionWorker;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    completion = new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(database.client),
      { now: () => now },
    );
    const controller = new InternalChallengeCompletionController(completion);
    server = createServer((request, response) => {
      void (async () => {
        const match =
          /^\/api\/v1\/internal\/challenges\/attempts\/([^/]+)\/evaluate-completion$/.exec(
            request.url ?? "",
          );
        if (request.method !== "POST" || match?.[1] === undefined) {
          response.writeHead(404).end();
          return;
        }
        try {
          const result = await controller.evaluate(
            match[1],
            request.headers.authorization,
            request.headers.origin,
          );
          response
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify(result));
        } catch {
          response.writeHead(500).end();
        }
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("HTTP address missing");
    client = new HttpChallengeCompletionApiClient(
      `http://127.0.0.1:${address.port.toString()}/api/v1`,
      authSecret,
      5_000,
    );
    worker = new ChallengeCompletionWorker(database.client, client);
  }, 30_000);
  afterAll(async () => {
    if (server !== undefined)
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  async function ruleFor(
    db: DatabaseClient,
    type: Rule["challenge_type"] = "ONE_STEP",
    version = 2,
  ): Promise<Rule> {
    const result = await db.query<Rule>(
      `SELECT rv.id,rv.model_id,m.model_code,m.challenge_type,rv.rule_version,
              rv.duration_days,rv.consistency_percent::text,rv.daily_loss_percent::text,rv.overall_loss_percent::text,
              jsonb_agg(jsonb_build_object('phaseNumber',pr.phase_number,'profitTargetPercent',pr.profit_target_percent::text,
                'minimumTradingDays',pr.minimum_trading_days,'requiredProfitableDays',pr.required_profitable_days,
                'requiredGreenDays',pr.required_green_days,'requiredProfitableWeeks',pr.required_profitable_weeks)
                ORDER BY pr.phase_number) AS phases
         FROM challenge_model_rule_versions rv JOIN challenge_models m ON m.id=rv.model_id
         JOIN challenge_model_phase_rules pr ON pr.rule_version_id=rv.id
        WHERE m.challenge_type=$1 AND rv.rule_version=$2
          AND ($1<>'ONE_STEP' OR m.model_code LIKE '%\\_ONE\\_STEP')
          AND rv.special_rule_type='NONE' AND rv.consistency_percent IS NOT NULL
        GROUP BY rv.id,m.id ORDER BY m.model_code LIMIT 1`,
      [type, version],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("Purchased rule missing");
    return row;
  }

  async function create(
    label: string,
    rule?: Rule,
    owningDatabase = database,
  ): Promise<ChallengeLifecycleResult & { userId: string }> {
    if (owningDatabase === database) await setDatabaseRiskClock(database, createdAt);
    const db = owningDatabase.client;
    await db.query(
      `INSERT INTO display_id_counters (namespace,next_value,updated_at) VALUES ('CHALLENGE_1S',1,$1),('CHALLENGE_2S',1,$1),('CHALLENGE_3S',1,$1) ON CONFLICT (namespace) DO NOTHING`,
      [createdAt],
    );
    const purchased = rule ?? (await ruleFor(db));
    const userId = randomUUID();
    let productId: string = randomUUID();
    const orderId = randomUUID();
    const snapshot: JsonObject = {
      schemaVersion: 2,
      challengeType: purchased.challenge_type,
      modelId: purchased.model_code,
      challengeModelId: purchased.model_id,
      modelRuleVersionId: purchased.id,
      ruleVersion: purchased.rule_version,
      durationDays: purchased.duration_days,
      dailyLossPercent: purchased.daily_loss_percent,
      overallLossPercent: purchased.overall_loss_percent,
      consistencyPercent: purchased.consistency_percent,
      dailyReferenceMode: "EOD_CLOSED_BALANCE",
      maxDrawdownLock: false,
      ...(purchased.challenge_type === "ONE_STEP" ? { businessModel: "ONE_STEP_2026_10" } : {}),
      phases: purchased.phases,
    };
    await db.query(
      `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at)
      VALUES ($1,(SELECT COALESCE(MAX(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
      [userId, `${label}@qualification.test`, createdAt],
    );
    const existingProduct = await db.query<{ id: string; product_version: number }>(
      `SELECT id,product_version FROM challenge_products WHERE model_id=$1 AND model_rule_version_id=$2 AND account_size=100000 ORDER BY product_version LIMIT 1`,
      [purchased.model_id, purchased.id],
    );
    let productVersion = existingProduct.rows[0]?.product_version;
    if (existingProduct.rows[0] !== undefined) productId = existingProduct.rows[0].id;
    if (productVersion === undefined) {
      const product = await db.query<{ product_version: number }>(
        `INSERT INTO challenge_products
      (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
      VALUES ($1,$2,$3,(SELECT COALESCE(MAX(product_version),0)+1 FROM challenge_products WHERE model_id=$2 AND account_size=100000),$4,100000,200,'USD','RETIRED',$5,$5) RETURNING product_version`,
        [productId, purchased.model_id, purchased.id, purchased.challenge_type, createdAt],
      );
      productVersion = product.rows[0]!.product_version;
    }
    const checkoutId = await insertChallengeCheckoutFixture(owningDatabase, {
      userId,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "200.00000000",
      unitFinalAmount: "200.00000000",
      status: "COMPLETED",
      createdAt,
    });
    await db.query(
      `INSERT INTO challenge_orders
      (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,200,200,'USD','NONE','COMPLETED',$7,$7,$7)`,
      [orderId, label, checkoutId, userId, productId, JSON.stringify(snapshot), createdAt],
    );
    const created = await new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db),
      new DrizzleChallengeRiskBootstrap(),
      { forInstant: () => Promise.resolve("2026-10-06") },
      { now: () => createdAt },
      { generate: randomUUID },
    ).execute({
      orderId: orderId as ChallengeOrderId,
      orderStatus: "COMPLETED",
      userId: userId as UserId,
      challengeType: purchased.challenge_type,
      accountSize: "100000.00000000",
      productVersion,
      ruleSnapshot: snapshot,
      ruleSnapshotVersion: purchased.rule_version,
      challengeModelId: purchased.model_id,
      modelRuleVersionId: purchased.id,
    });
    return { ...created, userId };
  }

  async function evidence(
    account: ChallengeLifecycleResult,
    equity: string,
    highest = "3500",
    consistency: string | null = "35",
    total = "10000",
    at = executedAt,
  ) {
    await advanceQualificationClock(database, account.tradingAccountId, at);
    await queryBalanceFixture(
      database,
      account.tradingAccountId,
      `UPDATE trading_accounts SET balance=$2,equity_snapshot=$2,realized_pnl_snapshot=$3 WHERE id=$1`,
      [account.tradingAccountId, equity, total],
    );
    await database.client.query(
      `UPDATE challenge_phase_attempts SET started_at=$2,deadline_at=$2::timestamptz+interval '30 days' WHERE id=$1`,
      [account.attemptId, at],
    );
    await database.client.query(
      `UPDATE challenge_profit_aggregates SET total_net_profit=$2,highest_profitable_day=$3,consistency_pct=$4 WHERE challenge_phase_attempt_id=$1`,
      [account.attemptId, total, highest, consistency],
    );
    await database.client.query(
      `UPDATE challenge_scalping_aggregates SET total_net_profit=$2,scalping_pct=0 WHERE challenge_phase_attempt_id=$1`,
      [account.attemptId, total],
    );
    await database.client.query(
      `INSERT INTO trade_executions (id,trading_account_id,execution_type,symbol,side,volume,execution_price,net_realized_pnl,executed_at,created_at)
      VALUES ($1,$2,'CLOSE','EURUSD','SELL',1,1.1,$3,$4,$4)`,
      [randomUUID(), account.tradingAccountId, total, at],
    );
  }

  async function state(account: ChallengeLifecycleResult, db = database.client) {
    const result = await db.query<{
      account: string;
      attempt: string;
      phase: string;
      challenge: string;
      requests: string;
      events: string;
      lock_reason: string | null;
    }>(
      `SELECT t.status AS account,a.status AS attempt,p.status AS phase,c.status AS challenge,t.lock_reason,
        (SELECT COUNT(*)::text FROM challenge_review_requests r WHERE r.challenge_phase_attempt_id=a.id) AS requests,
        (SELECT COUNT(*)::text FROM outbox_messages o WHERE o.aggregate_id=c.id AND o.event_type='ChallengePhaseReviewRequested') AS events
       FROM challenge_phase_attempts a JOIN trading_accounts t ON t.id=a.trading_account_id
       JOIN challenge_phases p ON p.id=a.challenge_phase_id JOIN challenges c ON c.id=p.challenge_id WHERE a.id=$1`,
      [account.attemptId],
    );
    return result.rows[0];
  }
  const active = {
    account: "ACTIVE",
    attempt: "ACTIVE",
    phase: "ACTIVE",
    challenge: "ACTIVE",
    requests: "0",
    events: "0",
    lock_reason: null,
  };

  it("BR003 does not label an unstarted finite version-2 evaluation unlimited", async () => {
    const account = await create(
      "BR003-finite-unstarted",
      await ruleFor(database.client, "ONE_STEP", 2),
    );
    const progress = await new DrizzleChallengeReadPersistence(database.client).progress(
      account.userId,
      account.phaseId,
    );
    expect(progress).toMatchObject({ deadlineAt: null, evaluationDurationUnlimited: false });
  });

  it("BR003 qualifies through real first-close, renewals and settled profits after day 30", async () => {
    const account = await create("BR003-day31", await ruleFor(database.client, "ONE_STEP", 3));
    const purchased = (
      await database.client.query(
        `SELECT c.model_rule_version_id,v.rule_version,v.duration_days,t.rule_snapshot,
        a.started_at,a.deadline_at FROM challenges c JOIN challenge_phases p ON p.challenge_id=c.id
        JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id JOIN trading_accounts t ON t.id=a.trading_account_id
        JOIN challenge_model_rule_versions v ON v.id=c.model_rule_version_id WHERE c.id=$1`,
        [account.challengeId],
      )
    ).rows[0]!;
    expect(purchased).toMatchObject({
      rule_version: 3,
      duration_days: null,
      started_at: null,
      deadline_at: null,
      rule_snapshot: { ruleVersion: 3, durationDays: null },
    });
    const subscriptionId = await seedWeeklyTradingFixture(
      database,
      account.tradingAccountId,
      createdAt,
    );
    let instant = createdAt;
    const clock = { now: () => instant };
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(database.client),
      new DrizzleChallengeRiskBootstrap(),
      { forInstant: async (at) => at.toISOString().slice(0, 10) },
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(database.client);
    const orders = new CreateChallengeOrderUseCase(
      commerce,
      creation,
      new DrizzleActiveChallengeRuleResolver(database.client),
      clock,
      { generate: randomUUID },
    );
    const billing = new WeeklyBillingService(
      database.client,
      new WeeklyBillingCalendar(clock),
      orders,
    );
    const payments = new DrizzlePaymentPersistence(database.client, billing);
    const provider = new MockPaymentProvider({ clock });
    const initiation = new InitiateBillingPayment(billing, payments, provider);
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    const settlement = new PaymentSettlementService(
      payments,
      fulfillment,
      { sourceCurrency: "USD", reconciliationStaleSeconds: 60 },
      clock,
      billing,
    );
    async function close(pnl: string, at: Date) {
      instant = at;
      await advanceQualificationClock(database, account.tradingAccountId, at);
      // Supporting schedules stay within the production maximum coverage window.
      const monday = billing.calendar.weekStart(at);
      const end = new Date(monday.getTime() + 7 * 86400000);
      await database.client.query(
        "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
        [
          randomUUID(),
          JSON.stringify({
            symbol: "EURUSD",
            timeZone: "UTC",
            authority: "ISOLATED TEST FIXTURE",
            reference: "Synthetic dated weekday session",
            approvedBy: "TEST_ONLY",
            verifiedAt: at.toISOString(),
            validFrom: monday.toISOString(),
            validUntil: end.toISOString(),
            suspended: false,
            sessions: [
              {
                opensAt: monday.toISOString(),
                closesAt: new Date(monday.getTime() + 5 * 86400000 - 3600000).toISOString(),
                fridayClose: true,
              },
            ],
          }),
          at,
        ],
      );
      expect(await billing.eligibility(account.userId, subscriptionId)).toMatchObject({
        billingEntitled: true,
        billingAndRiskStatusAllow: true,
      });
      await withTransaction(database.client.pool, (tx) =>
        assertExposureEntitlement(tx, account.tradingAccountId, "EURUSD", account.userId),
      );
      const trade = await settle(account, pnl, at);
      await trade.persistence.close(trade.input);
    }
    await close("4200", executedAt);
    const readClock = async () =>
      (
        await database.client.query(
          "SELECT started_at,deadline_at FROM challenge_phase_attempts WHERE id=$1",
          [account.attemptId],
        )
      ).rows[0];
    expect(await readClock()).toEqual({ started_at: executedAt, deadline_at: null });
    const earlyRisk = (
      await database.client.query(
        "SELECT to_jsonb(s) AS row FROM daily_risk_states s WHERE trading_account_id=$1 ORDER BY broker_trading_day",
        [account.tradingAccountId],
      )
    ).rows;
    for (
      let day = Date.parse("2026-10-10T12:00:00Z");
      day <= Date.parse("2026-11-07T12:00:00Z");
      day += 7 * 86400000
    ) {
      instant = new Date(day);
      await advanceQualificationClock(database, account.tradingAccountId, instant);
      const obligation = await billing.createPaymentObligation({
        userId: account.userId,
        subscriptionId,
        purpose: "SUBSCRIPTION_RENEWAL",
        idempotencyKey: randomUUID(),
      });
      const issued = await initiation.execute({
        userId: account.userId,
        obligationId: obligation.obligationId,
        idempotencyKey: randomUUID(),
      });
      const payment = await payments.getPaymentByPublicId(issued.paymentId);
      const invoice = await provider.getInvoice(payment.providerReference!);
      await settlement.apply({
        invoice: { ...invoice, status: "completed", receivedAmount: "0.001" },
        trigger: "SCHEDULED",
      });
    }
    await close("3900", new Date("2026-11-09T12:00:00Z"));
    await close("3900", new Date("2026-11-10T12:00:00Z"));
    expect((instant.getTime() - executedAt.getTime()) / 86400000).toBe(34);
    expect(
      (
        await database.client.query(
          `SELECT count(*)::int AS periods,min(period_start) AS first_period,max(period_end) AS paid_until,
        bool_and(previous_end IS NULL OR previous_end=period_start) AS contiguous
       FROM (SELECT period_start,period_end,lag(period_end) OVER(ORDER BY period_start) AS previous_end
         FROM billing_periods WHERE subscription_id=$1) periods`,
          [subscriptionId],
        )
      ).rows,
    ).toEqual([
      {
        periods: 6,
        first_period: new Date("2026-10-05T00:00:00Z"),
        paid_until: new Date("2026-11-16T00:00:00Z"),
        contiguous: true,
      },
    ]);
    expect(
      (
        await database.client.query("SELECT rule_snapshot FROM trading_accounts WHERE id=$1", [
          account.tradingAccountId,
        ])
      ).rows[0]!["rule_snapshot"],
    ).toEqual(purchased["rule_snapshot"]);
    expect(await readClock()).toEqual({ started_at: executedAt, deadline_at: null });
    expect(
      (
        await database.client.query(
          "SELECT to_jsonb(s) AS row FROM daily_risk_states s WHERE trading_account_id=$1 AND broker_trading_day<='2026-10-07' ORDER BY broker_trading_day",
          [account.tradingAccountId],
        )
      ).rows,
    ).toEqual(earlyRisk);
    expect(
      (
        await database.client.query(
          "SELECT public.account_day_history_issue($1,'2026-11-10') AS issue",
          [account.tradingAccountId],
        )
      ).rows,
    ).toEqual([{ issue: null }]);
    const progress = await new DrizzleChallengeReadPersistence(database.client).progress(
      account.userId,
      account.phaseId,
    );
    expect(progress).toMatchObject({
      evaluationDurationUnlimited: true,
      consistency: { currentPercent: "35.00000000" },
    });
    const evaluation = new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(database.client),
      clock,
    );
    const result = await new InternalChallengeCompletionController(evaluation).evaluate(
      account.attemptId,
      `Bearer ${authSecret}`,
      undefined,
    );
    expect(result.data.type).toBe("REQUESTED");
    expect(await state(account)).toMatchObject({ attempt: "PENDING_ADMIN_REVIEW", requests: "1" });
    const captured = (
      await database.client.query(
        "SELECT eligibility_snapshot FROM challenge_review_requests WHERE challenge_phase_attempt_id=$1",
        [account.attemptId],
      )
    ).rows[0]!;
    expect(captured["eligibility_snapshot"]).toMatchObject({
      purchasedRule: {
        ruleVersionId: purchased["model_rule_version_id"],
        ruleVersion: 3,
        durationDays: null,
      },
      startedAt: executedAt.toISOString(),
      deadlineAt: null,
      totalNetProfit: "12000.00000000",
      consistencyPct: "35",
    });
    expect(
      (
        await database.client.query("SELECT model_rule_version_id FROM challenges WHERE id=$1", [
          account.challengeId,
        ])
      ).rows[0]!["model_rule_version_id"],
    ).toBe(purchased["model_rule_version_id"]);
  }, 30000);

  it.each([
    ["below", "111999.99999999", "3500", "35", "NOT_ELIGIBLE"],
    ["exact", "112000.00000000", "3500", "35", "REQUESTED"],
    ["above", "112000.00000001", "3500", "35", "REQUESTED"],
    ["34_99999999", "112500", "3499.999999", "34.99999999", "REQUESTED"],
    ["35_00000001", "112500", "3500.000001", "35.00000001", "NOT_ELIGIBLE"],
    ["50", "112500", "5000", "50", "NOT_ELIGIBLE"],
    ["rounded_above_35", "112500", "3500.0000001", "35.00000000", "NOT_ELIGIBLE"],
  ])(
    "keeps exact equity/consistency boundary %s authoritative",
    async (label, equity, highest, consistency, expected) => {
      const account = await create(`boundary-${label}`);
      await evidence(account, equity, highest, consistency);
      expect(await client.evaluate(account.attemptId)).toBe(expected);
      if (expected === "NOT_ELIGIBLE") expect(await state(account)).toEqual(active);
      else
        expect(await state(account)).toMatchObject({
          account: "LOCKED",
          attempt: "PENDING_ADMIN_REVIEW",
          requests: "1",
          events: "1",
        });
      const progress = await new DrizzleChallengeReadPersistence(database.client).progress(
        account.userId,
        account.phaseId,
      );
      expect(progress.target).toMatchObject({
        currentEquity: equity.includes(".") ? equity : `${equity}.00000000`,
        targetEquity: "112000",
      });
      expect(progress.target.reached).toBe(label !== "below");
      expect(progress.completion.targetReached).toBe(label !== "below");
    },
  );

  it("preserves the exact server target when the percentage adds decimal places", async () => {
    const account = await create("fractional-starting-equity");
    await evidence(account, "112000.00000001");
    await database.client.query(`UPDATE trading_accounts SET starting_balance=$2 WHERE id=$1`, [
      account.tradingAccountId,
      "100000.00000001",
    ]);
    const reads = new DrizzleChallengeReadPersistence(database.client);
    const below = await reads.progress(account.userId, account.phaseId);
    expect(below.target.targetEquity).toBe("112000.0000000112");
    expect(below.target.reached).toBe(false);
    expect(below.completion.targetReached).toBe(false);
    expect(await client.evaluate(account.attemptId)).toBe("NOT_ELIGIBLE");
    expect(await state(account)).toEqual(active);
    await queryBalanceFixture(
      database,
      account.tradingAccountId,
      `UPDATE trading_accounts SET balance=$2,equity_snapshot=$2 WHERE id=$1`,
      [account.tradingAccountId, "112000.00000002"],
    );
    const above = await reads.progress(account.userId, account.phaseId);
    expect(above.target.targetEquity).toBe("112000.0000000112");
    expect(above.target.reached).toBe(true);
    expect(above.completion.targetReached).toBe(true);
    expect(await client.evaluate(account.attemptId)).toBe("REQUESTED");
  });

  it.each([
    "position",
    "pending",
    "accepted",
    "triggered",
    "breach",
    "null_consistency",
    "unsettled_equity",
  ])("keeps %s safety failures active without review or lock", async (gate) => {
    const account = await create(`safety-${gate}`);
    await evidence(account, "112500", "3500", "35");
    if (gate === "position")
      await database.client.query(
        `INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
        [randomUUID(), account.tradingAccountId, executedAt],
      );
    if (gate === "pending" || gate === "accepted" || gate === "triggered")
      await database.client.query(
        `INSERT INTO orders (id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version) VALUES ($1,$2,$3,'LIMIT','BUY','EURUSD',1,1.1,$5,$4,0)`,
        [
          randomUUID(),
          account.tradingAccountId,
          randomUUID(),
          executedAt,
          gate === "accepted" ? "ACCEPTED" : gate === "triggered" ? "TRIGGERED" : "PENDING",
        ],
      );
    if (gate === "breach")
      await database.client.query(
        `INSERT INTO risk_breaches (id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at) VALUES ($1,$2,1,$3,'CHALLENGE','NEWS-010',112500,112500,'{}','FINALIZED',$4,$4)`,
        [randomUUID(), account.tradingAccountId, randomUUID(), executedAt],
      );
    if (gate === "null_consistency")
      await database.client.query(
        `UPDATE challenge_profit_aggregates SET total_net_profit=0,highest_profitable_day=0,consistency_pct=NULL WHERE challenge_phase_attempt_id=$1`,
        [account.attemptId],
      );
    if (gate === "unsettled_equity")
      await queryBalanceFixture(
        database,
        account.tradingAccountId,
        `UPDATE trading_accounts SET balance=100000 WHERE id=$1`,
        [account.tradingAccountId],
      );
    expect(await client.evaluate(account.attemptId)).toBe("NOT_ELIGIBLE");
    expect(await state(account)).toEqual(active);
    const result = await completion.execute(account.attemptId);
    const reasons = {
      position: "OPEN_POSITIONS_REMAIN",
      pending: "PENDING_ORDERS_REMAIN",
      accepted: "PENDING_ORDERS_REMAIN",
      triggered: "PENDING_ORDERS_REMAIN",
      breach: "TERMINAL_BREACH_EXISTS",
      null_consistency: "CONSISTENCY_NOT_COMPLIANT",
      unsettled_equity: "SETTLED_EQUITY_UNAVAILABLE",
    };
    expect(result.type).toBe("NOT_ELIGIBLE");
    if (result.type !== "NOT_ELIGIBLE") throw new Error("Safety gate was not enforced");
    expect(result.reasons).toContain(reasons[gate as keyof typeof reasons]);
  });

  async function settle(account: ChallengeLifecycleResult, pnl: string, at: Date) {
    await advanceQualificationClock(database, account.tradingAccountId, at);
    const positionId = randomUUID();
    const executionId = randomUUID();
    await database.client.query(
      `INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
      [positionId, account.tradingAccountId, new Date(at.getTime() - 300_000)],
    );
    await database.client.query(
      `INSERT INTO trade_executions (id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,commission,required_margin,executed_at,created_at) VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,0,100,$4,$4)`,
      [randomUUID(), account.tradingAccountId, positionId, new Date(at.getTime() - 300_000)],
    );
    const persistence = new PostgresPositionClosePersistence(
      database.client,
      new DrizzleChallengeSettledExecutionMetrics(database.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
    const input = {
      accountId: account.tradingAccountId,
      positionId,
      clientCommandId: randomUUID(),
      executionId,
      volume: "1",
      grossRealizedPnl: pnl,
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.2",
      rawProviderAsk: "1.2001",
      effectiveBid: "1.2",
      effectiveAsk: "1.2001",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.2",
      executionPrice: "1.2",
      closingCommission: "0",
      provider: "TEST",
      providerTimestamp: at,
      executedAt: at,
    };
    return { persistence, input };
  }

  it("continues trading at 48%, then automatically reviews after distributed settled profits", async () => {
    const account = await create("consistency-recovery");
    for (const [pnl, at] of [
      ["6000", "2026-10-07T12:00:00Z"],
      ["3500", "2026-10-08T12:00:00Z"],
      ["3000", "2026-10-09T12:00:00Z"],
    ]) {
      const settlement = await settle(account, pnl!, new Date(at!));
      await settlement.persistence.close(settlement.input);
    }
    await worker.runOnce(now);
    expect(await state(account)).toEqual(active);
    const readings = new DrizzleChallengeReadPersistence(database.client);
    expect(await readings.progress(account.userId, account.phaseId)).toMatchObject({
      consistency: {
        currentPercent: "48.00000000",
        requiredMaximumPercent: "35.00000000",
        compliant: false,
      },
      completion: { eligibleForAdminReview: false },
    });
    for (const [pnl, at] of [
      ["1500", "2026-10-10T12:00:00Z"],
      ["3500", "2026-10-11T12:00:00Z"],
    ]) {
      const settlement = await settle(account, pnl!, new Date(at!));
      await settlement.persistence.close(settlement.input);
    }
    await Promise.all([
      new ChallengeCompletionWorker(database.client, client).runOnce(now),
      new ChallengeCompletionWorker(database.client, client).runOnce(now),
    ]);
    expect(await state(account)).toMatchObject({
      account: "LOCKED",
      attempt: "PENDING_ADMIN_REVIEW",
      phase: "PENDING_ADMIN_REVIEW",
      challenge: "PENDING_ADMIN_REVIEW",
      requests: "1",
      events: "1",
    });
    const frozen = await completion.execute(account.attemptId);
    expect(frozen).toMatchObject({
      type: "REPLAYED",
      eligibilitySnapshot: {
        startingBalance: "100000.00000000",
        equity: "117500.00000000",
        requiredProfit: "12000",
        totalNetProfit: "17500.00000000",
        highestProfitableDay: "6000.00000000",
        openPositionCount: "0",
        pendingOrderCount: "0",
      },
    });
    await queryBalanceFixture(
      database,
      account.tradingAccountId,
      `UPDATE trading_accounts SET balance=999999,equity_snapshot=999999 WHERE id=$1`,
      [account.tradingAccountId],
    );
    expect(await completion.execute(account.attemptId)).toEqual(frozen);
  });

  it("serializes concurrent automatic commands and replays immutable evidence", async () => {
    const account = await create("concurrent-commands");
    await evidence(account, "112000");
    expect(
      (
        await Promise.all([client.evaluate(account.attemptId), client.evaluate(account.attemptId)])
      ).sort(),
    ).toEqual(["REPLAYED", "REQUESTED"]);
    expect(await client.evaluate(account.attemptId)).toBe("REPLAYED");
    expect(await state(account)).toMatchObject({ requests: "1", events: "1" });
  });

  it("recovers expired leases and a lost response without duplicate lifecycle effects", async () => {
    const account = await create("worker-recovery");
    await evidence(account, "112000");
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO outbox_messages (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count,locked_by,locked_at) VALUES ($1,'ChallengeSettlementEvaluated','ChallengePhaseAttempt',$2,$3::jsonb,$4,$4,1,'crashed-worker',$5)`,
      [
        id,
        account.attemptId,
        JSON.stringify({ attemptId: account.attemptId }),
        executedAt,
        new Date(now.getTime() - 180_000),
      ],
    );
    const lostResponse = {
      evaluate: async (attemptId: string) => {
        await client.evaluate(attemptId);
        throw new Error("lost response");
      },
    };
    await new ChallengeCompletionWorker(database.client, lostResponse).runOnce(now);
    expect(await state(account)).toMatchObject({ requests: "1", events: "1" });
    await worker.runOnce(new Date(now.getTime() + 60_000));
    const delivered = await database.client.query<{
      published_at: Date | null;
      attempt_count: number;
    }>("SELECT published_at,attempt_count FROM outbox_messages WHERE id=$1", [id]);
    expect(delivered.rows[0]?.published_at).not.toBeNull();
    expect(delivered.rows[0]?.attempt_count).toBe(3);
    expect(await state(account)).toMatchObject({ requests: "1", events: "1" });
  });

  it("rolls settlement and metrics back if the durable evaluation signal cannot be inserted", async () => {
    const account = await create("outbox-atomicity");
    const settlement = await settle(account, "1000", executedAt);
    await database.client.query(
      `CREATE FUNCTION reject_qualification_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_type='ChallengeSettlementEvaluated' THEN RAISE EXCEPTION 'forced outbox failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_qualification_fixture BEFORE INSERT ON outbox_messages FOR EACH ROW EXECUTE FUNCTION reject_qualification_fixture()`,
      [],
    );
    try {
      await expect(settlement.persistence.close(settlement.input)).rejects.toThrow();
    } finally {
      await database.client.query(
        "DROP TRIGGER reject_qualification_fixture ON outbox_messages; DROP FUNCTION reject_qualification_fixture()",
        [],
      );
    }
    const rolledBack = await database.client.query<{
      balance: string;
      status: string;
      total_net_profit: string;
      signals: string;
      executions: string;
    }>(
      `SELECT t.balance,pos.status,pa.total_net_profit,
      (SELECT COUNT(*)::text FROM outbox_messages WHERE aggregate_id=$3 AND event_type='ChallengeSettlementEvaluated') AS signals,
      (SELECT COUNT(*)::text FROM trade_executions WHERE id=$4) AS executions
      FROM trading_accounts t JOIN positions pos ON pos.trading_account_id=t.id JOIN challenge_profit_aggregates pa ON pa.challenge_phase_attempt_id=$3 WHERE t.id=$1 AND pos.id=$2`,
      [
        account.tradingAccountId,
        settlement.input.positionId,
        account.attemptId,
        settlement.input.executionId,
      ],
    );
    expect(rolledBack.rows[0]).toEqual({
      balance: "100000.00000000",
      status: "OPEN",
      total_net_profit: "0.00000000",
      signals: "0",
      executions: "0",
    });
    await settlement.persistence.close(settlement.input);
    await settlement.persistence.close({ ...settlement.input, executionId: randomUUID() });
    const committed = await database.client.query<{
      count: string;
      payload: Record<string, unknown>;
    }>(
      `SELECT COUNT(*) OVER()::text AS count,payload FROM outbox_messages WHERE aggregate_id=$1 AND event_type='ChallengeSettlementEvaluated'`,
      [account.attemptId],
    );
    expect(committed.rows[0]?.count).toBe("1");
    expect(committed.rows[0]?.payload).toEqual({
      attemptId: account.attemptId,
      tradingAccountId: account.tradingAccountId,
      executionId: settlement.input.executionId,
      occurredAt: executedAt.toISOString(),
    });
  });

  it("applies 35% to existing One-Step v1 development rules", async () => {
    const account = await create("one-step-v1", await ruleFor(database.client, "ONE_STEP", 1));
    await evidence(account, "112500", "4800", "48");
    const progress = await new DrizzleChallengeReadPersistence(database.client).progress(
      account.userId,
      account.phaseId,
    );
    expect(progress.consistency.requiredMaximumPercent).toBe("35.00000000");
    expect(await client.evaluate(account.attemptId)).toBe("NOT_ELIGIBLE");
    expect(await state(account)).toEqual(active);
  });

  it("publishes five weekly products with unlimited v3 purchased rules at 35%", async () => {
    const rows = await database.client.query<{ id: string }>(
      `SELECT id FROM challenge_products WHERE status='ACTIVE' AND model_id=(SELECT id FROM challenge_models WHERE model_code='PROP_VENTURAS_ONE_STEP') ORDER BY account_size`,
      [],
    );
    expect(rows.rows).toHaveLength(5);
    for (const product of rows.rows) {
      expect(
        await new DrizzleActiveChallengeRuleResolver(database.client).current(product.id),
      ).toMatchObject({
        ruleSnapshotVersion: 3,
        ruleSnapshot: { consistencyPercent: "35.00000000", ruleVersion: 3, durationDays: null },
      });
      expect(
        await new DrizzleCommerceReadPersistence(database.client).getProduct(product.id),
      ).toMatchObject({
        productVersion: 3,
        modelRuleVersionId: (await ruleFor(database.client, "ONE_STEP", 3)).id,
      });
    }
  });

  it("upgrades populated development One-Step accounts through the migration runner", async () => {
    const directory = await mkdtemp(join(tmpdir(), "p0-004b-migrations-"));
    const historicalTarget = await mkdtemp(join(tmpdir(), "p0-004b-through-0044-"));
    await mkdir(join(historicalTarget, "meta"));
    await mkdir(join(directory, "meta"));
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number }[] };
    // Preserve the original populated upgrade proof through 0044. Migration 0045's
    // retired-reference refusal and fresh initialization are tested separately.
    await writeFile(
      join(historicalTarget, "meta/_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx <= 44) }),
    );
    journal.entries = journal.entries.filter((entry) => entry.idx <= 31);
    await writeFile(join(directory, "meta/_journal.json"), JSON.stringify(journal));
    for (const file of await readdir(migrationsFolder))
      if (file.endsWith(".sql") && !file.startsWith("0032"))
        await symlink(join(migrationsFolder, file), join(directory, file));
    for (const file of await readdir(migrationsFolder))
      if (file.endsWith(".sql"))
        await symlink(join(migrationsFolder, file), join(historicalTarget, file));
    let historical: IsolatedTestDatabase | undefined;
    try {
      historical = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: directory,
      });
      const bought = [];
      for (const type of ["ONE_STEP", "TWO_STEP", "THREE_STEP"] as const)
        bought.push(
          await create(`upgrade-${type}`, await ruleFor(historical.client, type, 1), historical),
        );
      // This database stops at 0044 (before the 0057 brand rename), so the retired seed model is
      // looked up by its stable suffix and keeps whatever code the applied migrations gave it.
      const pulse = await historical.client.query<{
        id: string;
        model_id: string;
        consistency_percent: string;
        model_code: string;
      }>(
        `SELECT v.id,v.model_id,v.consistency_percent::text,m.model_code FROM challenge_model_rule_versions v
         JOIN challenge_models m ON m.id=v.model_id WHERE m.model_code LIKE '%\\_PULSE' AND v.rule_version=1`,
        [],
      );
      const retired = await create(
        "upgrade-retired-pulse",
        {
          ...(await ruleFor(historical.client, "ONE_STEP", 1)),
          ...pulse.rows[0]!,
        },
        historical,
      );
      bought.push(retired);
      await historical.client.query(
        "UPDATE challenge_phases SET profit_target_pct=15 WHERE id=$1",
        [retired.phaseId],
      );
      const capture = async () =>
        (
          await historical!.client.query<{
            id: string;
            challenge_type: string;
            model_rule_version_id: string;
            profit_target_pct: string;
            phase: JsonObject;
            account: JsonObject;
            balance: string;
            starting_balance: string;
          }>(
            `SELECT c.id,c.challenge_type,c.model_rule_version_id,p.profit_target_pct::text,p.rule_snapshot AS phase,t.rule_snapshot AS account,t.balance::text,t.starting_balance::text FROM challenges c JOIN challenge_phases p ON p.challenge_id=c.id JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id JOIN trading_accounts t ON t.id=a.trading_account_id ORDER BY c.id`,
            [],
          )
        ).rows;
      const before = await capture();
      await applyMigrations({ database: historical.client.db, migrationsFolder: historicalTarget });
      const after = await capture();
      expect(after.filter((row) => row["challenge_type"] !== "ONE_STEP")).toEqual(
        before.filter((row) => row["challenge_type"] !== "ONE_STEP"),
      );
      expect(after.map((row) => row["balance"])).toEqual(before.map((row) => row["balance"]));
      expect(after.map((row) => row["starting_balance"])).toEqual(
        before.map((row) => row["starting_balance"]),
      );
      for (const row of after.filter((row) => row["challenge_type"] === "ONE_STEP")) {
        expect(row).toMatchObject({
          model_rule_version_id: (await ruleFor(historical.client)).id,
          profit_target_pct: "12.00000000",
          phase: {
            consistencyPercent: "35.00000000",
            brokerTimeZone: "UTC",
            maxDrawdownLock: false,
          },
          account: { consistencyPercent: "35.00000000", businessModel: "ONE_STEP_2026_10" },
        });
      }
      for (const account of bought) {
        const progress = await new DrizzleChallengeReadPersistence(historical.client).progress(
          account.userId,
          account.phaseId,
        );
        const captured =
          account.ruleSnapshot["challengeType"] === "ONE_STEP"
            ? "35.00000000"
            : account.ruleSnapshot["consistencyPercent"];
        expect(progress.consistency.requiredMaximumPercent).toBe(captured);
      }
      await applyMigrations({ database: historical.client.db, migrationsFolder: historicalTarget });
      expect(await capture()).toEqual(after);
      const fresh = await create("upgrade-new-v2", await ruleFor(historical.client), historical);
      const linked = await historical.client.query(
        `SELECT c.model_rule_version_id,pr.minimum_trading_days,pr.profit_target_percent,rv.daily_loss_percent,rv.overall_loss_percent,p.rule_snapshot AS phase,t.rule_snapshot AS account
        FROM challenges c JOIN challenge_phases p ON p.challenge_id=c.id JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id JOIN trading_accounts t ON t.id=a.trading_account_id
        JOIN challenge_model_rule_versions rv ON rv.id=c.model_rule_version_id JOIN challenge_model_phase_rules pr ON pr.rule_version_id=rv.id AND pr.phase_number=p.phase_number WHERE c.id=$1`,
        [fresh.challengeId],
      );
      expect(linked.rows[0]).toMatchObject({
        model_rule_version_id: fresh.ruleSnapshot["modelRuleVersionId"],
        minimum_trading_days: 0,
        profit_target_percent: "12.00000000",
        daily_loss_percent: "2.00000000",
        overall_loss_percent: "4.00000000",
        phase: { ruleVersion: 2, consistencyPercent: "35.00000000" },
        account: { ruleVersion: 2, consistencyPercent: "35.00000000" },
      });
    } finally {
      if (historical !== undefined) {
        await historical.close();
        await historical.destroy();
      }
      await rm(directory, { recursive: true, force: true });
      await rm(historicalTarget, { recursive: true, force: true });
    }
  }, 30_000);
});
