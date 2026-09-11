import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ApplyChallengeSettledExecutionMetrics,
  RecordChallengeNewsViolation,
} from "../application/index.js";
import type { NewsInstrumentRelevancePort } from "../domain/index.js";
import type { ChallengeNewsBreachEvidence } from "../../risk/application/index.js";
import { claimChallengeTerminalBreachInTransaction } from "../../risk/infrastructure/index.js";
import { DrizzleChallengeNewsViolationPersistence } from "./drizzle-news-violation-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "./drizzle-settled-execution-metrics.js";

const USER_ID = "60000000-0000-4000-8000-000000000001";
const STARTED_AT = new Date("2026-08-30T10:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

interface Lifecycle {
  readonly challengeId: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
}

describe("Day 16 Challenge-rule persistence against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 160001, 'day16@example.test', 'Day16@example.test', 'ACTIVE', $2, $2)`,
      [USER_ID, STARTED_AT],
    );
  });

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedLifecycle(
    label: string,
    challengeType: "ONE_STEP" | "TWO_STEP" = "ONE_STEP",
  ): Promise<Lifecycle> {
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    const tradingAccountId = randomUUID();
    const snapshot = { dailyLossPercent: "2", maxDrawdownPercent: "4" };
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status,
          created_at, updated_at)
       VALUES ($1, 1, $2, '100000', '100', 'USD', 'ACTIVE', $3, $3)`,
      [productId, challengeType, STARTED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: STARTED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
          final_amount, currency, code_application_type, status, created_at, updated_at, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, '100', '100', 'USD', 'NONE', 'COMPLETED',
               $7, $7, $7)`,
      [
        orderId,
        `PF-D16-${label}`,
        checkoutId,
        USER_ID,
        productId,
        JSON.stringify(snapshot),
        STARTED_AT,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id, user_id, challenge_order_id, challenge_type, original_account_size,
          product_version, current_phase_number, status, created_at, version)
       VALUES ($1, $2, $3, $4, '100000', 1, 1, 'ACTIVE', $5, 1)`,
      [challengeId, USER_ID, orderId, challengeType, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at)
       VALUES ($1, $2, 1, $3::jsonb, '15', 'ACTIVE', $4)`,
      [phaseId, challengeId, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES ($1, $2, $3, 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0', '0',
               'ACTIVE', $4::jsonb, 1, $5, $5, $5, 1)`,
      [tradingAccountId, USER_ID, `D16-${label}`, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
          base_public_number, started_at, deadline_at, status, created_at, version)
       VALUES ($1, $2, 1, $3, $4, 160001, $5, $6, 'ACTIVE', $5, 1)`,
      [
        attemptId,
        phaseId,
        tradingAccountId,
        `D16-${label}`,
        STARTED_AT,
        new Date("2026-09-29T10:00:00Z"),
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_profit_aggregates
         (challenge_phase_attempt_id, total_net_profit, highest_profitable_day,
          consistency_pct, updated_at, version)
       VALUES ($1, 0, 0, NULL, $2, 0)`,
      [attemptId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_scalping_aggregates
         (challenge_phase_attempt_id, scalping_realized_net_profit, total_net_profit,
          scalping_pct, completion_hold, updated_at, version)
       VALUES ($1, 0, 0, NULL, false, $2, 0)`,
      [attemptId, STARTED_AT],
    );
    return { challengeId, phaseId, attemptId, tradingAccountId };
  }

  async function seedExecution(
    lifecycle: Lifecycle,
    netPnl: string,
    executedAt: Date,
    holdingMs: number,
  ): Promise<string> {
    const positionId = randomUUID();
    const executionId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO positions
         (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
          opened_at, status, version)
       VALUES ($1, $2, 'EURUSD', 'BUY', '1', '1', '1.1', $3, 'OPEN', 0)`,
      [positionId, lifecycle.tradingAccountId, new Date(executedAt.getTime() - holdingMs)],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id, trading_account_id, position_id, execution_type, symbol, side, volume,
          spread_markup_points, slippage_points, execution_price, commission, swap,
          gross_realized_pnl, net_realized_pnl, executed_at, created_at)
       VALUES ($1, $2, $3, 'PARTIAL_CLOSE', 'EURUSD', 'SELL', '0.1', 0, 0, '1.2', 0, 0,
               $4, $4, $5, $5)`,
      [executionId, lifecycle.tradingAccountId, positionId, netPnl, executedAt],
    );
    return executionId;
  }

  function metrics() {
    return new ApplyChallengeSettledExecutionMetrics(
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
  }

  async function projectionState(attemptId: string) {
    const result = await testDatabase.client.query<
      {
        daily_realized_net_pnl: string;
        trade_count: string;
        daily_version: string;
        total_net_profit: string;
        highest_profitable_day: string;
        consistency_pct: string | null;
        profit_version: string;
        scalping_realized_net_profit: string;
        scalping_pct: string | null;
        completion_hold: boolean;
        scalping_version: string;
        idempotency_count: string;
      } & Record<string, unknown>
    >(
      `SELECT dp.realized_net_pnl AS daily_realized_net_pnl,
              dp.trade_count::text, dp.version::text AS daily_version,
              pa.total_net_profit, pa.highest_profitable_day, pa.consistency_pct,
              pa.version::text AS profit_version,
              sa.scalping_realized_net_profit, sa.scalping_pct, sa.completion_hold,
              sa.version::text AS scalping_version,
              (SELECT COUNT(*)::text FROM idempotency_records
                WHERE scope = 'CHALLENGE_SETTLED_EXECUTION_METRICS') AS idempotency_count
         FROM challenge_daily_profit dp
         JOIN challenge_profit_aggregates pa USING (challenge_phase_attempt_id)
         JOIN challenge_scalping_aggregates sa USING (challenge_phase_attempt_id)
        WHERE dp.challenge_phase_attempt_id = $1`,
      [attemptId],
    );
    return result.rows[0];
  }

  it("applies an execution once and rejects changed authoritative evidence", async () => {
    const lifecycle = await seedLifecycle("IDEMPOTENCY");
    const executionId = await seedExecution(
      lifecycle,
      "1000",
      new Date("2026-08-30T12:00:00Z"),
      299_999,
    );
    const apply = metrics();
    expect((await apply.execute(executionId)).classification).toBe("SCALPING");
    const beforeLock = await projectionState(lifecycle.attemptId);
    await testDatabase.client.query(
      `UPDATE trading_accounts
          SET status = 'LOCKED', lock_reason = 'CHALLENGE_ADMIN_REVIEW', version = version + 1
        WHERE id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect((await apply.execute(executionId)).replayed).toBe(true);
    expect(await projectionState(lifecycle.attemptId)).toEqual(beforeLock);
    const daily = await testDatabase.client.query<
      { realized_net_pnl: string; trade_count: string } & Record<string, unknown>
    >(
      "SELECT realized_net_pnl, trade_count FROM challenge_daily_profit WHERE challenge_phase_attempt_id = $1",
      [lifecycle.attemptId],
    );
    expect(daily.rows[0]).toEqual({ realized_net_pnl: "1000.00000000", trade_count: "1" });

    await testDatabase.client.query(
      "UPDATE trade_executions SET net_realized_pnl = '999' WHERE id = $1",
      [executionId],
    );
    await expect(apply.execute(executionId)).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("replays completed metrics during breach processing but rejects a new execution", async () => {
    const lifecycle = await seedLifecycle("BREACH-REPLAY");
    const appliedExecution = await seedExecution(
      lifecycle,
      "1000",
      new Date("2026-08-30T12:00:00Z"),
      299_999,
    );
    const unseenExecution = await seedExecution(
      lifecycle,
      "250",
      new Date("2026-08-30T12:01:00Z"),
      300_000,
    );
    const apply = metrics();
    await apply.execute(appliedExecution);
    const beforeBreach = await projectionState(lifecycle.attemptId);
    await testDatabase.client.query(
      `UPDATE trading_accounts
          SET status = 'BREACH_PROCESSING', lock_reason = 'CHALLENGE_TERMINAL_RISK',
              version = version + 1
        WHERE id = $1`,
      [lifecycle.tradingAccountId],
    );

    expect(await apply.execute(appliedExecution)).toMatchObject({ replayed: true });
    expect(await projectionState(lifecycle.attemptId)).toEqual(beforeBreach);
    await expect(apply.execute(unseenExecution)).rejects.toMatchObject({
      code: "SETTLED_EXECUTION_NOT_ELIGIBLE",
    });
    expect(await projectionState(lifecycle.attemptId)).toEqual(beforeBreach);
  });

  it("recomputes the highest profitable day after a late same-day loss", async () => {
    const lifecycle = await seedLifecycle("LATE-LOSS");
    const apply = metrics();
    const executions = [
      await seedExecution(lifecycle, "1000", new Date("2026-08-30T12:00:00Z"), 300_000),
      await seedExecution(lifecycle, "-700", new Date("2026-08-30T13:00:00Z"), 300_001),
      await seedExecution(lifecycle, "500", new Date("2026-08-31T12:00:00Z"), 299_999),
    ];
    for (const executionId of executions) await apply.execute(executionId);
    const result = await testDatabase.client.query<
      {
        total_net_profit: string;
        highest_profitable_day: string;
        consistency_pct: string;
      } & Record<string, unknown>
    >(
      "SELECT total_net_profit, highest_profitable_day, consistency_pct FROM challenge_profit_aggregates WHERE challenge_phase_attempt_id = $1",
      [lifecycle.attemptId],
    );
    expect(result.rows[0]).toEqual({
      total_net_profit: "800.00000000",
      highest_profitable_day: "500.00000000",
      consistency_pct: "62.50000000",
    });
  });

  it("serializes concurrent settled executions without lost updates", async () => {
    const lifecycle = await seedLifecycle("CONCURRENT");
    const first = await seedExecution(lifecycle, "300", new Date("2026-08-30T12:00:00Z"), 1_000);
    const second = await seedExecution(lifecycle, "200", new Date("2026-08-30T12:01:00Z"), 400_000);
    const apply = metrics();
    await Promise.all([apply.execute(first), apply.execute(second)]);
    expect(await projectionState(lifecycle.attemptId)).toEqual({
      daily_realized_net_pnl: "500.00000000",
      trade_count: "2",
      daily_version: "1",
      total_net_profit: "500.00000000",
      highest_profitable_day: "500.00000000",
      consistency_pct: "100.00000000",
      profit_version: "2",
      scalping_realized_net_profit: "300.00000000",
      scalping_pct: "60.00000000",
      completion_hold: false,
      scalping_version: "2",
      idempotency_count: "2",
    });
  });

  function newsRecorder() {
    const mapping: NewsInstrumentRelevancePort = { isRelevant: () => false };
    return new RecordChallengeNewsViolation(
      new DrizzleChallengeNewsViolationPersistence(testDatabase.client, mapping),
    );
  }

  async function seedNewsEvent(): Promise<string> {
    const eventId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO economic_events
         (id, provider, provider_event_id, title, currency, impact, scheduled_at, status,
          source_payload_hash, created_at, updated_at)
       VALUES ($1, 'TEST', $2, 'US payrolls', 'USD', 'HIGH', $3, 'SCHEDULED', 'hash', $3, $3)`,
      [eventId, `provider-${eventId}`, new Date("2026-08-30T14:30:00Z")],
    );
    return eventId;
  }

  async function seedActiveAttempt(input: {
    readonly phaseId: string;
    readonly attemptNumber: number;
    readonly label: string;
  }): Promise<{ readonly attemptId: string; readonly tradingAccountId: string }> {
    const attemptId = randomUUID();
    const tradingAccountId = randomUUID();
    const snapshot = { dailyLossPercent: "2", maxDrawdownPercent: "4" };
    const publicAccountId = `D16-${input.label}`;
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES ($1, $2, $3, 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0', '0',
               'ACTIVE', $4::jsonb, 1, $5, $5, $5, 1)`,
      [tradingAccountId, USER_ID, publicAccountId, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
          base_public_number, started_at, deadline_at, status, created_at, version)
       VALUES ($1, $2, $3, $4, $5, 160001, $6, $7, 'ACTIVE', $6, 1)`,
      [
        attemptId,
        input.phaseId,
        input.attemptNumber,
        tradingAccountId,
        publicAccountId,
        STARTED_AT,
        new Date("2026-09-29T10:00:00Z"),
      ],
    );
    return { attemptId, tradingAccountId };
  }

  it("persists one warning and atomically claims NEWS-010 on the second action", async () => {
    const lifecycle = await seedLifecycle("NEWS");
    const economicEventId = await seedNewsEvent();
    const recorder = newsRecorder();
    const base = {
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "OPEN_TRADE" as const,
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX" as const,
        symbol: "EURUSD",
        baseCurrency: "EUR",
        quoteCurrency: "USD",
      },
    };
    expect((await recorder.execute({ ...base, logicalActionId: "command-1" })).type).toBe(
      "RECORDED",
    );
    expect(await recorder.execute({ ...base, logicalActionId: "command-1" })).toMatchObject({
      type: "RECORDED",
      replayed: true,
    });
    const second = await recorder.execute({ ...base, logicalActionId: "command-2" });
    expect(second).toMatchObject({ violationNumber: 2, disposition: "BREACH" });

    const result = await testDatabase.client.query<
      {
        status: string;
        warning_count: string;
        event_count: string;
        breach_count: string;
        events: string[];
      } & Record<string, unknown>
    >(
      `SELECT t.status,
              (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = t.id) AS warning_count,
              (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = t.id) AS event_count,
              (SELECT COUNT(*)::text FROM risk_breaches WHERE trading_account_id = t.id AND rule_type = 'NEWS-010') AS breach_count,
              ARRAY(SELECT event_type FROM outbox_messages ORDER BY event_type) AS events
         FROM trading_accounts t WHERE t.id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect(result.rows[0]).toEqual({
      status: "BREACH_PROCESSING",
      warning_count: "1",
      event_count: "2",
      breach_count: "1",
      events: ["ChallengeNewsWarningIssued", "RiskBreachClaimed"],
    });
  });

  it("orders two concurrent logical actions as warning then breach", async () => {
    const lifecycle = await seedLifecycle("NEWS-RACE");
    const economicEventId = await seedNewsEvent();
    const recorder = newsRecorder();
    const base = {
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "MANUAL_CLOSE" as const,
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX" as const,
        symbol: "USDJPY",
        baseCurrency: "USD",
        quoteCurrency: "JPY",
      },
    };
    const results = await Promise.all([
      recorder.execute({ ...base, logicalActionId: "close-1" }),
      recorder.execute({ ...base, logicalActionId: "close-2" }),
    ]);
    expect(
      results.map((result) => (result.type === "RECORDED" ? result.violationNumber : 0)).sort(),
    ).toEqual([1, 2]);

    const state = await testDatabase.client.query<
      {
        account_status: string;
        attempt_status: string;
        phase_status: string;
        challenge_status: string;
        event_count: string;
        warning_event_count: string;
        breach_event_count: string;
        warning_count: string;
        breach_count: string;
        warning_outbox_count: string;
        breach_outbox_count: string;
      } & Record<string, unknown>
    >(
      `SELECT t.status AS account_status, a.status AS attempt_status,
              p.status AS phase_status, c.status AS challenge_status,
              (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = t.id) AS event_count,
              (SELECT COUNT(*)::text FROM news_rule_events
                WHERE trading_account_id = t.id AND violation_number = 1
                  AND disposition = 'WARNING') AS warning_event_count,
              (SELECT COUNT(*)::text FROM news_rule_events
                WHERE trading_account_id = t.id AND violation_number = 2
                  AND disposition = 'BREACH') AS breach_event_count,
              (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = t.id) AS warning_count,
              (SELECT COUNT(*)::text FROM risk_breaches WHERE trading_account_id = t.id) AS breach_count,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE event_type = 'ChallengeNewsWarningIssued') AS warning_outbox_count,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE event_type = 'RiskBreachClaimed') AS breach_outbox_count
         FROM trading_accounts t
         JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
         JOIN challenge_phases p ON p.id = a.challenge_phase_id
         JOIN challenges c ON c.id = p.challenge_id
        WHERE t.id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect(state.rows[0]).toEqual({
      account_status: "BREACH_PROCESSING",
      attempt_status: "ACTIVE",
      phase_status: "ACTIVE",
      challenge_status: "ACTIVE",
      event_count: "2",
      warning_event_count: "1",
      breach_event_count: "1",
      warning_count: "1",
      breach_count: "1",
      warning_outbox_count: "1",
      breach_outbox_count: "1",
    });
  });

  it("rolls back the second news violation when the terminal claim fails", async () => {
    const lifecycle = await seedLifecycle("NEWS-ROLLBACK");
    const economicEventId = await seedNewsEvent();
    const recorder = newsRecorder();
    const base = {
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "OPEN_TRADE" as const,
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX" as const,
        symbol: "EURUSD",
        baseCurrency: "EUR",
        quoteCurrency: "USD",
      },
    };
    await recorder.execute({ ...base, logicalActionId: "warning" });
    await testDatabase.client.query(
      `CREATE FUNCTION reject_test_risk_breach() RETURNS trigger
         LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced risk breach failure'; END $$`,
      [],
    );
    await testDatabase.client.query(
      `CREATE TRIGGER reject_test_risk_breach
         BEFORE INSERT ON risk_breaches
         FOR EACH ROW EXECUTE FUNCTION reject_test_risk_breach()`,
      [],
    );
    try {
      await expect(recorder.execute({ ...base, logicalActionId: "breach" })).rejects.toThrow(
        "forced risk breach failure",
      );
    } finally {
      await testDatabase.client.query("DROP TRIGGER reject_test_risk_breach ON risk_breaches", []);
      await testDatabase.client.query("DROP FUNCTION reject_test_risk_breach()", []);
    }

    const state = await testDatabase.client.query<
      {
        account_status: string;
        event_count: string;
        breach_count: string;
        breach_outbox_count: string;
      } & Record<string, unknown>
    >(
      `SELECT status AS account_status,
              (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = $1) AS event_count,
              (SELECT COUNT(*)::text FROM risk_breaches WHERE trading_account_id = $1) AS breach_count,
              (SELECT COUNT(*)::text FROM outbox_messages
                WHERE event_type = 'RiskBreachClaimed') AS breach_outbox_count
         FROM trading_accounts WHERE id = $1`,
      [lifecycle.tradingAccountId],
    );
    expect(state.rows[0]).toEqual({
      account_status: "ACTIVE",
      event_count: "1",
      breach_count: "0",
      breach_outbox_count: "0",
    });
  });

  it("rejects non-canonical NEWS-010 evidence at the shared terminal primitive", async () => {
    const lifecycle = await seedLifecycle("NEWS-EVIDENCE");
    const invalidEvidence: ChallengeNewsBreachEvidence = {
      causeType: "NEWS_RULE",
      triggeredRuleIds: ["NEWS-010"],
      economicEventId: randomUUID(),
      impact: "HIGH",
      scheduledAt: "2026-08-30T14:30:00.000Z",
      windowStart: "2026-08-30T14:25:00.000Z",
      windowEnd: "2026-08-30T14:35:00.000Z",
      actionType: "MODIFY_PENDING" as ChallengeNewsBreachEvidence["actionType"],
      logicalActionId: "invalid-action",
      eventKey: "invalid-event-key",
      occurredAt: "2026-08-30T14:30:00.000Z",
      violationNumber: 2,
      ruleSnapshotVersion: 1,
    };
    await expect(
      withTransaction(testDatabase.client.pool, (transaction) =>
        claimChallengeTerminalBreachInTransaction(transaction, {
          kind: "NEWS_RULE",
          riskBreachId: randomUUID(),
          tradingAccountId: lifecycle.tradingAccountId,
          lifecycleVersion: 1n,
          evidence: invalidEvidence,
          observedBalance: "100000",
          observedEquity: "100000",
          detectedAt: new Date("2026-08-30T14:30:00.000Z"),
        }),
      ),
    ).rejects.toMatchObject({ code: "CHALLENGE_BREACH_EVIDENCE_INVALID" });
    const breaches = await testDatabase.client.query<{ count: string } & Record<string, unknown>>(
      "SELECT COUNT(*)::text AS count FROM risk_breaches WHERE trading_account_id = $1",
      [lifecycle.tradingAccountId],
    );
    expect(breaches.rows[0]?.count).toBe("0");
  });

  it("starts a reset account with no active news warnings while retaining failed history", async () => {
    const lifecycle = await seedLifecycle("NEWS-RESET");
    const economicEventId = await seedNewsEvent();
    await newsRecorder().execute({
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "OPEN_TRADE",
      logicalActionId: "old-warning",
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX",
        symbol: "EURUSD",
        baseCurrency: "EUR",
        quoteCurrency: "USD",
      },
    });
    await testDatabase.client.query(
      "UPDATE challenge_phase_attempts SET status = 'FAILED' WHERE id = $1",
      [lifecycle.attemptId],
    );
    await testDatabase.client.query("UPDATE trading_accounts SET status = 'FAILED' WHERE id = $1", [
      lifecycle.tradingAccountId,
    ]);
    const reset = await seedActiveAttempt({
      phaseId: lifecycle.phaseId,
      attemptNumber: 2,
      label: "NEWS-RESET-R1",
    });
    const counts = await testDatabase.client.query<
      { active_warnings: string; historical_events: string; historical_warnings: string } & Record<
        string,
        unknown
      >
    >(
      `SELECT
         (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = $1) AS active_warnings,
         (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = $2) AS historical_events,
         (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = $2) AS historical_warnings`,
      [reset.tradingAccountId, lifecycle.tradingAccountId],
    );
    expect(counts.rows[0]).toEqual({
      active_warnings: "0",
      historical_events: "1",
      historical_warnings: "1",
    });
  });

  it("starts a next-phase account with no active news warnings while retaining prior evidence", async () => {
    const lifecycle = await seedLifecycle("NEWS-NEXT-PHASE", "TWO_STEP");
    const economicEventId = await seedNewsEvent();
    await newsRecorder().execute({
      tradingAccountId: lifecycle.tradingAccountId,
      economicEventId,
      actionType: "MANUAL_CLOSE",
      logicalActionId: "phase-one-warning",
      occurredAt: new Date("2026-08-30T14:30:00Z"),
      instrument: {
        kind: "FOREX",
        symbol: "USDJPY",
        baseCurrency: "USD",
        quoteCurrency: "JPY",
      },
    });
    await testDatabase.client.query(
      "UPDATE challenge_phase_attempts SET status = 'PASSED' WHERE id = $1",
      [lifecycle.attemptId],
    );
    await testDatabase.client.query("UPDATE trading_accounts SET status = 'LOCKED' WHERE id = $1", [
      lifecycle.tradingAccountId,
    ]);
    await testDatabase.client.query("UPDATE challenge_phases SET status = 'PASSED' WHERE id = $1", [
      lifecycle.phaseId,
    ]);
    const nextPhaseId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at)
       VALUES ($1, $2, 2, $3::jsonb, '7.5', 'ACTIVE', $4)`,
      [
        nextPhaseId,
        lifecycle.challengeId,
        JSON.stringify({ dailyLossPercent: "2", maxDrawdownPercent: "4" }),
        STARTED_AT,
      ],
    );
    await testDatabase.client.query(
      "UPDATE challenges SET current_phase_number = 2 WHERE id = $1",
      [lifecycle.challengeId],
    );
    const next = await seedActiveAttempt({
      phaseId: nextPhaseId,
      attemptNumber: 1,
      label: "NEWS-NEXT-PHASE-P2",
    });
    const counts = await testDatabase.client.query<
      { active_warnings: string; historical_events: string; historical_warnings: string } & Record<
        string,
        unknown
      >
    >(
      `SELECT
         (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = $1) AS active_warnings,
         (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id = $2) AS historical_events,
         (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id = $2) AS historical_warnings`,
      [next.tradingAccountId, lifecycle.tradingAccountId],
    );
    expect(counts.rows[0]).toEqual({
      active_warnings: "0",
      historical_events: "1",
      historical_warnings: "1",
    });
  });
});
