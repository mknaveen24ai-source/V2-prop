import { advanceQualificationClock } from "./qualification-fixtures.js";
import { queryBalanceFixture } from "../../packages/database/dist/test-utils/index.js";
import "../../apps/api/node_modules/reflect-metadata/Reflect.js";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
// Compose built applications through the existing authenticated HTTP command.
import { loadDatabaseToolingConfig } from "../../packages/config/dist/database-tooling.js";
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
import { DrizzleChallengeSettledExecutionMetrics } from "../../apps/engine/dist/modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { PostgresOrderPersistence } from "../../apps/engine/dist/modules/orders/infrastructure/postgres-order-persistence.js";
import { PostgresPositionClosePersistence } from "../../apps/engine/dist/modules/orders/infrastructure/postgres-position-close-persistence.js";
import { DrizzleChallengeRiskPersistence } from "../../apps/engine/dist/modules/risk/infrastructure/drizzle-challenge-risk-persistence.js";
import { ChallengeCompletionWorker } from "../../apps/worker/dist/challenge-completion-worker.js";
import { HttpChallengeCompletionApiClient } from "../../apps/worker/dist/challenge-completion-api.client.js";

const authSecret = "order-terminalization-integration-secret";
vi.mock("../../packages/config/dist/server.js", () => ({
  loadApiConfig: () => ({ internal: { authSecret: "order-terminalization-integration-secret" } }),
}));
const createdAt = new Date("2026-10-06T08:00:00Z");
const executedAt = new Date("2026-10-07T12:00:00Z");
let now = new Date("2026-10-07T14:00:00Z");
const migrationsFolder = fileURLToPath(
  new URL("../../packages/database/src/migrations", import.meta.url),
);
const triggerTypes = ["ChallengeSettlementEvaluated", "ChallengeOrderTerminalized"] as const;

interface PurchasedRule extends Record<string, unknown> {
  id: string;
  model_id: string;
  rule_version: number;
  consistency_percent: string;
  daily_loss_percent: string;
  overall_loss_percent: string;
  phases: JsonObject[];
}

describe("P0-004C order terminalization, worker delivery, and qualification against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let server: Server;
  let client: HttpChallengeCompletionApiClient;
  let completion: RequestChallengeCompletionReviewUseCase;
  let worker: ChallengeCompletionWorker;
  const deliveries: {
    attemptId: string;
    authorization: string | undefined;
    origin: string | undefined;
    result: string;
  }[] = [];

  beforeEach(() => {
    now = new Date("2026-10-07T14:00:00Z");
  });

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
          deliveries.push({
            attemptId: match[1],
            authorization: request.headers.authorization,
            origin: request.headers.origin,
            result: result.data.type,
          });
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
    if (server !== undefined) {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  async function create(label: string, version = 2) {
    await setDatabaseRiskClock(database, createdAt);
    const db = database.client;
    const rules = await db.query<PurchasedRule>(
      `SELECT rv.id,rv.model_id,rv.rule_version,rv.consistency_percent::text,
              rv.daily_loss_percent::text,rv.overall_loss_percent::text,
              jsonb_agg(jsonb_build_object('phaseNumber',pr.phase_number,
                'profitTargetPercent',pr.profit_target_percent::text,
                'minimumTradingDays',pr.minimum_trading_days,
                'requiredProfitableDays',pr.required_profitable_days,
                'requiredGreenDays',pr.required_green_days,
                'requiredProfitableWeeks',pr.required_profitable_weeks)
                ORDER BY pr.phase_number) AS phases
         FROM challenge_model_rule_versions rv JOIN challenge_models m ON m.id=rv.model_id
         JOIN challenge_model_phase_rules pr ON pr.rule_version_id=rv.id
        WHERE m.model_code='PROP_VENTURAS_ONE_STEP' AND rv.rule_version=$1
        GROUP BY rv.id`,
      [version],
    );
    const rule = rules.rows[0];
    if (rule === undefined) throw new Error("Purchased rule missing");
    await db.query(
      `INSERT INTO display_id_counters (namespace,next_value,updated_at)
       VALUES ('CHALLENGE_1S',1,$1) ON CONFLICT (namespace) DO NOTHING`,
      [createdAt],
    );
    const snapshot: JsonObject = {
      schemaVersion: 2,
      challengeType: "ONE_STEP",
      modelId: "PROP_VENTURAS_ONE_STEP",
      challengeModelId: rule.model_id,
      modelRuleVersionId: rule.id,
      ruleVersion: rule.rule_version,
      businessModel: "ONE_STEP_2026_10",
      dailyLossPercent: rule.daily_loss_percent,
      overallLossPercent: rule.overall_loss_percent,
      consistencyPercent: rule.consistency_percent,
      dailyReferenceMode: "EOD_CLOSED_BALANCE",
      maxDrawdownLock: false,
      phases: rule.phases,
    };
    const userId = randomUUID();
    const orderId = randomUUID();
    await db.query(
      `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,(SELECT COALESCE(MAX(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
      [userId, `${label}@order-terminalization.test`, createdAt],
    );
    let product = (
      await db.query<{ id: string; product_version: number }>(
        `SELECT id,product_version FROM challenge_products
          WHERE model_id=$1 AND model_rule_version_id=$2 AND account_size=100000
          ORDER BY product_version LIMIT 1`,
        [rule.model_id, rule.id],
      )
    ).rows[0];
    if (product === undefined) {
      product = (
        await db.query<{ id: string; product_version: number }>(
          `INSERT INTO challenge_products
             (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,
              base_price,currency,status,created_at,updated_at)
           VALUES ($1,$2,$3,(SELECT COALESCE(MAX(product_version),0)+1 FROM challenge_products
             WHERE model_id=$2 AND account_size=100000),'ONE_STEP',100000,200,'USD','RETIRED',$4,$4)
           RETURNING id,product_version`,
          [randomUUID(), rule.model_id, rule.id, createdAt],
        )
      ).rows[0];
    }
    if (product === undefined) throw new Error("Fixture product missing");
    const checkoutId = await insertChallengeCheckoutFixture(database, {
      userId,
      challengeProductId: product.id,
      productSnapshot: snapshot,
      unitBaseAmount: "200",
      unitFinalAmount: "200",
      createdAt,
    });
    await db.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,200,200,'USD','NONE','COMPLETED',$7,$7,$7)`,
      [orderId, label, checkoutId, userId, product.id, JSON.stringify(snapshot), createdAt],
    );
    const account = await new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db),
      new DrizzleChallengeRiskBootstrap(),
      { forInstant: () => Promise.resolve("2026-10-06") },
      { now: () => createdAt },
      { generate: randomUUID },
    ).execute({
      orderId: orderId as ChallengeOrderId,
      orderStatus: "COMPLETED",
      userId: userId as UserId,
      challengeType: "ONE_STEP",
      accountSize: "100000.00000000",
      productVersion: product.product_version,
      ruleSnapshot: snapshot,
      ruleSnapshotVersion: rule.rule_version,
      challengeModelId: rule.model_id,
      modelRuleVersionId: rule.id,
    });
    await seedWeeklyTradingFixture(database, account.tradingAccountId, createdAt, ["EURUSD"]);
    return { ...account, userId };
  }

  async function evidence(
    account: ChallengeLifecycleResult,
    equity = "112500",
    highest = "4375",
    consistency = "35",
    total = "12500",
  ) {
    await advanceQualificationClock(database, account.tradingAccountId, executedAt);
    await queryBalanceFixture(
      database,
      account.tradingAccountId,
      `UPDATE trading_accounts SET balance=$2,equity_snapshot=$2,realized_pnl_snapshot=$3 WHERE id=$1`,
      [account.tradingAccountId, equity, total],
    );
    await database.client.query(
      `UPDATE challenge_phase_attempts SET started_at=$2,deadline_at=$2::timestamptz+interval '30 days' WHERE id=$1`,
      [account.attemptId, executedAt],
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
      `INSERT INTO trade_executions
         (id,trading_account_id,execution_type,symbol,side,volume,execution_price,net_realized_pnl,executed_at,created_at)
       VALUES ($1,$2,'CLOSE','EURUSD','SELL',1,1.1,$3,$4,$4)`,
      [randomUUID(), account.tradingAccountId, total, executedAt],
    );
  }

  async function pending(account: ChallengeLifecycleResult) {
    const clock = (
      await database.client.query<{ at: Date }>("SELECT public.prop_venturas_risk_now() AS at", [])
    ).rows[0]!.at;
    const orderAt = clock > executedAt ? clock : executedAt;
    await advanceQualificationClock(database, account.tradingAccountId, orderAt);
    const authority = await database.client.query<{ version: string }>(
      "SELECT version::text FROM trading_accounts WHERE id=$1",
      [account.tradingAccountId],
    );
    const result = await new PostgresOrderPersistence(database.client).createOrReplay({
      id: randomUUID(),
      command: {
        accountId: account.tradingAccountId,
        clientCommandId: randomUUID(),
        orderType: "LIMIT",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
        requestedPrice: "1.05",
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: BigInt(authority.rows[0]!.version),
      status: "PENDING",
      createdAt: orderAt,
    });
    return result.order;
  }

  async function cancel(account: ChallengeLifecycleResult, orderId: string) {
    await advanceQualificationClock(database, account.tradingAccountId, now);
    return new PostgresOrderPersistence(database.client).cancelPending(
      account.tradingAccountId,
      orderId,
      now,
    );
  }

  async function state(account: ChallengeLifecycleResult) {
    return (
      await database.client.query<{
        account: string;
        attempt: string;
        phase: string;
        challenge: string;
        lock_reason: string | null;
        requests: string;
        review_events: string;
        working_orders: string;
      }>(
        `SELECT t.status AS account,a.status AS attempt,p.status AS phase,c.status AS challenge,t.lock_reason,
          (SELECT COUNT(*)::text FROM challenge_review_requests r WHERE r.challenge_phase_attempt_id=a.id) AS requests,
          (SELECT COUNT(*)::text FROM outbox_messages o WHERE o.aggregate_id=c.id AND o.event_type='ChallengePhaseReviewRequested') AS review_events,
          (SELECT COUNT(*)::text FROM orders o WHERE o.trading_account_id=t.id AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS working_orders
         FROM challenge_phase_attempts a JOIN trading_accounts t ON t.id=a.trading_account_id
         JOIN challenge_phases p ON p.id=a.challenge_phase_id JOIN challenges c ON c.id=p.challenge_id
         WHERE a.id=$1`,
        [account.attemptId],
      )
    ).rows[0];
  }

  const active = {
    account: "ACTIVE",
    attempt: "ACTIVE",
    phase: "ACTIVE",
    challenge: "ACTIVE",
    lock_reason: null,
    requests: "0",
    review_events: "0",
    working_orders: "0",
  };
  const reviewed = {
    account: "LOCKED",
    attempt: "PENDING_ADMIN_REVIEW",
    phase: "PENDING_ADMIN_REVIEW",
    challenge: "PENDING_ADMIN_REVIEW",
    lock_reason: "CHALLENGE_ADMIN_REVIEW",
    requests: "1",
    review_events: "1",
    working_orders: "0",
  };

  async function terminalizations(account: ChallengeLifecycleResult) {
    return (
      await database.client.query<{
        id: string;
        payload: Record<string, unknown>;
        published_at: Date | null;
        attempt_count: number;
      }>(
        `SELECT id,payload,published_at,attempt_count FROM outbox_messages
          WHERE aggregate_id=$1 AND event_type='ChallengeOrderTerminalized'`,
        [account.attemptId],
      )
    ).rows;
  }

  async function blockedBy(account: ChallengeLifecycleResult, reason: string) {
    const result = await completion.execute(account.attemptId);
    expect(result.type).toBe("NOT_ELIGIBLE");
    if (result.type !== "NOT_ELIGIBLE") throw new Error("Qualification gate missing");
    expect(result.reasons).toContain(reason);
  }

  it("cancels the final blocker and automatically requests exactly one review through authenticated HTTP", async () => {
    const account = await create("eligible-last-order");
    await evidence(account);
    const order = await pending(account);
    await blockedBy(account, "PENDING_ORDERS_REMAIN");
    expect(await state(account)).toEqual({ ...active, working_orders: "1" });
    expect(await cancel(account, order.id)).toMatchObject({
      outcome: "CANCELLED",
      order: { status: "CANCELLED" },
    });
    const emitted = await terminalizations(account);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      payload: {
        attemptId: account.attemptId,
        tradingAccountId: account.tradingAccountId,
        orderId: order.id,
        terminalStatus: "CANCELLED",
        occurredAt: now.toISOString(),
      },
      published_at: null,
      attempt_count: 0,
    });
    expect(await worker.runOnce(now)).toBe(1);
    expect(await state(account)).toEqual(reviewed);
    expect(deliveries.filter((delivery) => delivery.attemptId === account.attemptId)).toEqual([
      {
        attemptId: account.attemptId,
        authorization: `Bearer ${authSecret}`,
        origin: undefined,
        result: "REQUESTED",
      },
    ]);
    expect((await terminalizations(account))[0]).toMatchObject({
      published_at: now,
      attempt_count: 1,
    });
  });

  it("only the final cancellation of two pending orders triggers qualification", async () => {
    const account = await create("two-working-orders");
    await evidence(account);
    const first = await pending(account);
    const second = await pending(account);
    await cancel(account, first.id);
    expect(await terminalizations(account)).toEqual([]);
    expect(await worker.runOnce(now)).toBe(0);
    expect(await state(account)).toEqual({ ...active, working_orders: "1" });
    await cancel(account, second.id);
    expect(await terminalizations(account)).toHaveLength(1);
    expect(await worker.runOnce(now)).toBe(1);
    expect(await state(account)).toEqual(reviewed);
  });

  it.each([
    ["v2-consistency", "112500", "5625", "45", "CONSISTENCY_NOT_COMPLIANT"],
    ["below-target", "111999.99999999", "4375", "35", "PROFIT_TARGET_NOT_REACHED"],
  ])(
    "emits a trigger but preserves ACTIVE when %s fails qualification",
    async (label, equity, highest, consistency, reason) => {
      const account = await create(label);
      await evidence(account, equity, highest, consistency);
      const order = await pending(account);
      await cancel(account, order.id);
      expect(await terminalizations(account)).toHaveLength(1);
      expect(await worker.runOnce(now)).toBe(1);
      await blockedBy(account, reason);
      expect(await state(account)).toEqual(active);
      // Durable authority still permits trading after a failed qualification evaluation.
      expect(await pending(account)).toMatchObject({ status: "PENDING" });
    },
  );

  it.each([
    [1, "35.00000000", "NOT_ELIGIBLE"],
    [2, "35.00000000", "NOT_ELIGIBLE"],
  ] as const)(
    "uses the current development policy for One-Step v%s at 45%% consistency",
    async (version, limit, result) => {
      const account = await create(`purchased-v${version.toString()}`, version);
      await evidence(account, "112500", "5625", "45");
      const order = await pending(account);
      const reads = new DrizzleChallengeReadPersistence(database.client);
      expect(
        (await reads.progress(account.userId, account.phaseId)).consistency.requiredMaximumPercent,
      ).toBe(limit);
      await cancel(account, order.id);
      expect(await worker.runOnce(now)).toBe(1);
      expect(
        deliveries
          .filter((delivery) => delivery.attemptId === account.attemptId)
          .map((delivery) => delivery.result),
      ).toEqual([result]);
      expect(await state(account)).toEqual(active);
      await blockedBy(account, "CONSISTENCY_NOT_COMPLIANT");
    },
  );

  it("emits with an open position and leaves the authoritative position gate to the API", async () => {
    const account = await create("open-position");
    await evidence(account);
    const order = await pending(account);
    await database.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
      [randomUUID(), account.tradingAccountId, executedAt],
    );
    await cancel(account, order.id);
    expect(await terminalizations(account)).toHaveLength(1);
    expect(await worker.runOnce(now)).toBe(1);
    await blockedBy(account, "OPEN_POSITIONS_REMAIN");
    expect(await state(account)).toEqual(active);
  });

  it("re-reads an authoritative terminal breach that wins before worker delivery", async () => {
    const account = await create("terminal-breach-race");
    await evidence(account);
    const order = await pending(account);
    await cancel(account, order.id);
    expect(await terminalizations(account)).toHaveLength(1);
    const authority = await database.client.query<{ version: string }>(
      "SELECT version::text FROM trading_accounts WHERE id=$1",
      [account.tradingAccountId],
    );
    const risk = new DrizzleChallengeRiskPersistence(database.client);
    const detectedAt = new Date(now.getTime() + 1_000);
    const claimed = await risk.claim({
      riskBreachId: randomUUID(),
      tradingAccountId: account.tradingAccountId,
      lifecycleVersion: BigInt(authority.rows[0]!.version),
      evaluation: { type: "DAILY_LOSS", triggeredRuleIds: ["RISK-CH-DL-005"] },
      evidence: {
        triggeredRuleIds: ["RISK-CH-DL-005"],
        ruleSnapshotVersion: account.ruleSnapshotVersion,
        brokerTradingDay: "2026-10-07",
        observedBalance: "112500",
        observedEquity: "95000",
        daily: { dailyReference: "100000", dailyFloor: "98000" },
        previousEquity: "112500",
        evaluationTimestamp: detectedAt.toISOString(),
        quoteTimestamp: detectedAt.toISOString(),
      },
      detectedAt,
    });
    await risk.finalize({
      kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF",
      riskBreachId: claimed.breach.riskBreachId,
      tradingAccountId: account.tradingAccountId,
      liquidationOperationId: `breach-liquidation:${claimed.breach.riskBreachId}`,
      finalBalance: "112500",
      finalEquity: "112500",
      finalizedAt: detectedAt,
    });
    expect(await worker.runOnce(detectedAt)).toBe(1);
    await blockedBy(account, "TERMINAL_BREACH_EXISTS");
    expect(await state(account)).toMatchObject({
      account: "FAILED",
      attempt: "FAILED",
      phase: "FAILED",
      challenge: "FAILED",
      requests: "0",
      review_events: "0",
    });
  });

  async function settlement(account: ChallengeLifecycleResult, pnl: string, at: Date) {
    await advanceQualificationClock(database, account.tradingAccountId, at);
    const positionId = randomUUID();
    await database.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
      [positionId, account.tradingAccountId, new Date(at.getTime() - 300_000)],
    );
    await database.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,
          commission,required_margin,executed_at,created_at)
       VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,0,100,$4,$4)`,
      [randomUUID(), account.tradingAccountId, positionId, new Date(at.getTime() - 300_000)],
    );
    const persistence = new PostgresPositionClosePersistence(
      database.client,
      new DrizzleChallengeSettledExecutionMetrics(database.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
    return {
      persistence,
      input: {
        accountId: account.tradingAccountId,
        positionId,
        clientCommandId: randomUUID(),
        executionId: randomUUID(),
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
      },
    };
  }

  it("concurrent settlement and cancellation events cause one effective review across two workers", async () => {
    const account = await create("settlement-cancellation-race");
    const order = await pending(account);
    for (const at of ["2026-10-07T12:00:00Z", "2026-10-08T12:00:00Z", "2026-10-09T12:00:00Z"]) {
      const close = await settlement(account, "3000", new Date(at));
      await close.persistence.close(close.input);
    }
    now = new Date("2026-10-09T14:00:00Z");
    expect(await worker.runOnce(now)).toBe(3);
    expect(await state(account)).toEqual({ ...active, working_orders: "1" });
    const close = await settlement(account, "3500", new Date("2026-10-10T12:00:00Z"));
    now = new Date("2026-10-10T14:00:00Z");
    const results = await Promise.all([
      close.persistence.close(close.input),
      cancel(account, order.id),
    ]);
    expect(results[1]).toMatchObject({ outcome: "CANCELLED" });
    const signals = await database.client.query<{ event_type: string }>(
      `SELECT event_type FROM outbox_messages WHERE aggregate_id=$1
        AND event_type IN ('ChallengeSettlementEvaluated','ChallengeOrderTerminalized')
        AND published_at IS NULL ORDER BY event_type`,
      [account.attemptId],
    );
    expect(signals.rows.map((row) => row.event_type)).toEqual([...triggerTypes].sort());
    expect(
      await Promise.all([
        new ChallengeCompletionWorker(database.client, client).runOnce(now, 1),
        new ChallengeCompletionWorker(database.client, client).runOnce(now, 1),
      ]),
    ).toEqual([1, 1]);
    expect(await state(account)).toEqual(reviewed);
    expect(
      deliveries
        .filter((delivery) => delivery.attemptId === account.attemptId)
        .slice(-2)
        .map((delivery) => delivery.result)
        .sort(),
    ).toEqual(["REPLAYED", "REQUESTED"]);
  });

  it("duplicate cancellation and duplicate event delivery replay without another review", async () => {
    const account = await create("duplicate-cancellation-delivery");
    await evidence(account);
    const order = await pending(account);
    expect(await cancel(account, order.id)).toMatchObject({ outcome: "CANCELLED" });
    expect(await cancel(account, order.id)).toMatchObject({ outcome: "ALREADY_CANCELLED" });
    const signals = await terminalizations(account);
    expect(signals).toHaveLength(1);
    expect(await worker.runOnce(now)).toBe(1);
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       SELECT $1,event_type,aggregate_type,aggregate_id,payload,$3,$3,0 FROM outbox_messages WHERE id=$2`,
      [randomUUID(), signals[0]!.id, now],
    );
    expect(await worker.runOnce(now)).toBe(1);
    expect(await state(account)).toEqual(reviewed);
    expect(
      deliveries
        .filter((delivery) => delivery.attemptId === account.attemptId)
        .map((delivery) => delivery.result),
    ).toEqual(["REQUESTED", "REPLAYED"]);
  });

  async function insertTrigger(account: ChallengeLifecycleResult, eventType: string, lease?: Date) {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count,locked_by,locked_at)
       VALUES ($1,$2,'ChallengePhaseAttempt',$3,$4::jsonb,$5,$5,$6,$7,$8)`,
      [
        id,
        eventType,
        account.attemptId,
        JSON.stringify({ attemptId: account.attemptId }),
        now,
        lease === undefined ? 0 : 1,
        lease === undefined ? null : "crashed-worker",
        lease ?? null,
      ],
    );
    return id;
  }

  it.each(triggerTypes)(
    "worker still consumes %s using only attempt identity",
    async (eventType) => {
      const account = await create(`worker-${eventType}`);
      await evidence(account);
      await insertTrigger(account, eventType);
      expect(await worker.runOnce(now)).toBe(1);
      expect(await state(account)).toEqual(reviewed);
    },
  );

  it("worker ignores unrelated outbox events even with an eligible attempt payload", async () => {
    const account = await create("worker-unrelated-event");
    await evidence(account);
    const id = await insertTrigger(account, "UnrelatedCompletionFixture");
    expect(await worker.runOnce(now)).toBe(0);
    expect(await state(account)).toEqual(active);
    expect(
      (
        await database.client.query<{ published_at: Date | null; attempt_count: number }>(
          "SELECT published_at,attempt_count FROM outbox_messages WHERE id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ published_at: null, attempt_count: 0 });
    expect(deliveries.filter((delivery) => delivery.attemptId === account.attemptId)).toEqual([]);
  });

  it.each(triggerTypes)(
    "worker preserves live leases, stale recovery, and lost-response retry for %s",
    async (eventType) => {
      const account = await create(`worker-recovery-${eventType}`);
      await evidence(account);
      const id = await insertTrigger(account, eventType, now);
      expect(await worker.runOnce(now)).toBe(0);
      expect(await state(account)).toEqual(active);
      await database.client.query("UPDATE outbox_messages SET locked_at=$2 WHERE id=$1", [
        id,
        new Date(now.getTime() - 180_000),
      ]);
      const lostResponse = {
        evaluate: async (attemptId: string) => {
          await client.evaluate(attemptId);
          throw new Error("lost response after authoritative commit");
        },
      };
      expect(await new ChallengeCompletionWorker(database.client, lostResponse).runOnce(now)).toBe(
        1,
      );
      expect(await state(account)).toEqual(reviewed);
      const retry = await database.client.query<{
        published_at: Date | null;
        available_at: Date;
        attempt_count: number;
        locked_by: string | null;
        locked_at: Date | null;
        last_error_code: string | null;
      }>(
        "SELECT published_at,available_at,attempt_count,locked_by,locked_at,last_error_code FROM outbox_messages WHERE id=$1",
        [id],
      );
      expect(retry.rows[0]).toEqual({
        published_at: null,
        available_at: new Date(now.getTime() + 10_000),
        attempt_count: 2,
        locked_by: null,
        locked_at: null,
        last_error_code: "CHALLENGE_COMPLETION_RETRY",
      });
      expect(await worker.runOnce(now)).toBe(0);
      expect(await worker.runOnce(new Date(now.getTime() + 10_000))).toBe(1);
      expect(
        (
          await database.client.query<{
            published_at: Date | null;
            attempt_count: number;
            last_error_code: string | null;
          }>("SELECT published_at,attempt_count,last_error_code FROM outbox_messages WHERE id=$1", [
            id,
          ])
        ).rows[0],
      ).toEqual({
        published_at: new Date(now.getTime() + 10_000),
        attempt_count: 3,
        last_error_code: null,
      });
      expect(await state(account)).toEqual(reviewed);
      expect(
        deliveries
          .filter((delivery) => delivery.attemptId === account.attemptId)
          .map((delivery) => delivery.result),
      ).toEqual(["REQUESTED", "REPLAYED"]);
    },
  );
});
