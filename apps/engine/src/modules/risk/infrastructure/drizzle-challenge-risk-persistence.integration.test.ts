import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
  FinalizeChallengeTerminalBreach,
  FindRecoverableChallengeBreaches,
  type ChallengeRiskBreachEvidence,
} from "../application/index.js";
import {
  CHALLENGE_DAILY_LOSS_RULE_ID,
  CHALLENGE_MAX_DRAWDOWN_RULE_ID,
  evaluateChallengeRisk,
  type ChallengeBreachEvaluation,
} from "../domain/index.js";
import { PostgresPositionClosePersistence } from "../../orders/infrastructure/postgres-position-close-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { DrizzleFundedStaticRiskPersistence } from "./drizzle-funded-static-risk-persistence.js";
import { DrizzleChallengeRiskPersistence } from "./drizzle-challenge-risk-persistence.js";
import { PostgresUtcRiskBoundary } from "./postgres-utc-risk-boundary.js";

const USER_ID = "50000000-0000-4000-8000-000000000001";
const STARTED_AT = new Date("2026-08-30T10:00:00.000Z");
const DETECTED_AT = new Date("2026-08-30T12:00:00.000Z");
const FINALIZED_AT = new Date("2026-08-30T12:01:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

interface SeededLifecycle {
  readonly challengeId: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
  readonly lifecycleVersion: bigint;
}

function breachEvaluation(
  type: "DAILY_LOSS" | "MAX_DRAWDOWN" | "MULTIPLE",
): ChallengeBreachEvaluation {
  const equity = type === "MULTIPLE" ? "95000" : type === "DAILY_LOSS" ? "97000" : "95500";
  const result = evaluateChallengeRisk({
    accountStatus: "ACTIVE",
    liveEquity: equity,
    dailyFloor: type === "MAX_DRAWDOWN" ? "95000" : "98000",
    trailingFloor: type === "DAILY_LOSS" ? "96000" : "96000",
    eligibility: "ELIGIBLE",
  });
  if (
    result.type !== "DAILY_LOSS" &&
    result.type !== "MAX_DRAWDOWN" &&
    result.type !== "MULTIPLE"
  ) {
    throw new Error("Expected a breach evaluation");
  }
  return result;
}

function evidence(evaluation: ChallengeBreachEvaluation): ChallengeRiskBreachEvidence {
  return {
    triggeredRuleIds: evaluation.triggeredRuleIds,
    ruleSnapshotVersion: 1,
    brokerTradingDay: "2026-08-30",
    observedBalance: "100000",
    observedEquity:
      evaluation.type === "MULTIPLE"
        ? "95000"
        : evaluation.type === "DAILY_LOSS"
          ? "97000"
          : "95500",
    ...(evaluation.type === "MAX_DRAWDOWN"
      ? {}
      : { daily: { dailyReference: "100000", dailyFloor: "98000" } }),
    ...(evaluation.type === "DAILY_LOSS"
      ? {}
      : { drawdown: { highestBalance: "100000", trailingFloor: "96000" } }),
    previousEquity: "99000",
    evaluationTimestamp: DETECTED_AT.toISOString(),
    quoteTimestamp: DETECTED_AT.toISOString(),
    correlationId: "day15-integration",
  };
}

describe("Drizzle Challenge risk persistence against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let persistence: DrizzleChallengeRiskPersistence;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    persistence = new DrizzleChallengeRiskPersistence(testDatabase.client);
  }, 30_000);

  beforeEach(async () => {
    await setDatabaseRiskClock(testDatabase, DETECTED_AT);
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 150001, 'day15-risk@example.test', 'Day15-Risk@example.test',
               'ACTIVE', $2, $2)`,
      [USER_ID, STARTED_AT],
    );
  });

  afterEach(async () => {
    await resetDatabaseTables(testDatabase);
    await setDatabaseRiskClock(testDatabase, DETECTED_AT);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedLifecycle(label: string): Promise<SeededLifecycle> {
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    const tradingAccountId = randomUUID();
    const snapshot = {
      dailyLossPercent: "2.00000000",
      maxDrawdownPercent: "4.00000000",
      ruleSnapshotVersion: 1,
    };
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status,
          created_at, updated_at)
       VALUES ($1, 1, 'ONE_STEP', '100000', '100', 'USD', 'ACTIVE', $2, $2)`,
      [productId, STARTED_AT],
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
          final_amount, currency, code_application_type, status, created_at, updated_at,
          completed_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, '100', '100', 'USD', 'NONE', 'COMPLETED',
               $7, $7, $7)`,
      [
        orderId,
        `PF-D15-${label}`,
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
       VALUES ($1, $2, $3, 'ONE_STEP', '100000', 1, 1, 'ACTIVE', $4, 1)`,
      [challengeId, USER_ID, orderId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at)
       VALUES ($1, $2, 1, $3::jsonb, '10', 'ACTIVE', $4)`,
      [phaseId, challengeId, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at,
          version)
       VALUES ($1, $2, $3, 'CHALLENGE', 'USD', '100000', '100000', '100000', '0', '0',
               '0', 'ACTIVE', $4::jsonb, 1, $5, $5, $5, 1)`,
      [tradingAccountId, USER_ID, `D15-${label}`, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
          base_public_number, started_at, deadline_at, status, created_at, version)
       VALUES ($1, $2, 1, $3, $4, 150001, $5, $6, 'ACTIVE', $5, 1)`,
      [
        attemptId,
        phaseId,
        tradingAccountId,
        `D15-${label}`,
        STARTED_AT,
        new Date("2026-09-29T10:00:00.000Z"),
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       VALUES ($1, $2, '2026-08-30', '100000', '100000', '100000', '98000',
               'STARTING_BALANCE', $3, 1)`,
      [randomUUID(), tradingAccountId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id, drawdown_type, highest_balance, reference_balance, current_floor,
          rule_percent, updated_at, version)
       VALUES ($1, 'TRAILING_BALANCE', '100000', NULL, '96000', '4', $2, 0)`,
      [tradingAccountId, STARTED_AT],
    );
    return { challengeId, phaseId, attemptId, tradingAccountId, lifecycleVersion: 1n };
  }

  it.each([
    ["104000", "103000", "104000.00000000", "101920.00000000"],
    ["104000", "105000", "104000.00000000", "101920.00000000"],
  ] as const)(
    "appends canonical EOD max rollover for Balance %s and Equity %s",
    async (eodBalance, eodEquity, expectedReference, expectedFloor) => {
      const seeded = await seedLifecycle(`ROLLOVER-${eodBalance}-${eodEquity}`);
      const rollover = new ApplyChallengeDailyRollover(persistence);
      const result = await rollover.execute({
        tradingAccountId: seeded.tradingAccountId,
        newBrokerTradingDay: "2026-08-31",
        dailyLossPercent: "2",
        ruleSnapshotVersion: 1,
        boundarySnapshot: {
          eodBalance,
          eodEquity,
          boundaryTimestamp: new Date("2026-08-31T00:00:00.000Z"),
        },
      });

      expect(result.replayed).toBe(false);
      expect(result.state).toEqual(
        expect.objectContaining({
          referenceBalance: `${eodBalance}.00000000`,
          referenceEquity: `${eodEquity}.00000000`,
          dailyReference: expectedReference,
          dailyFloor: expectedFloor,
          referenceSource: "EOD_MAX",
        }),
      );
    },
  );

  it("replays identical rollover but rejects changed canonical evidence without overwrite", async () => {
    const seeded = await seedLifecycle("ROLLOVER-REPLAY");
    const rollover = new ApplyChallengeDailyRollover(persistence);
    const command = {
      tradingAccountId: seeded.tradingAccountId,
      newBrokerTradingDay: "2026-08-31",
      dailyLossPercent: "2",
      ruleSnapshotVersion: 1,
      boundarySnapshot: {
        eodBalance: "104000",
        eodEquity: "103000",
        boundaryTimestamp: new Date("2026-08-31T00:00:00.000Z"),
      },
    };
    await rollover.execute(command);
    expect((await rollover.execute(command)).replayed).toBe(true);
    await expect(
      rollover.execute({
        ...command,
        boundarySnapshot: { ...command.boundarySnapshot, eodEquity: "105000" },
      }),
    ).rejects.toMatchObject({ code: "DAILY_RISK_STATE_CONFLICT" });
    const row = await testDatabase.client.query<
      { count: number; reference_equity: string } & Record<string, unknown>
    >(
      `SELECT COUNT(*) OVER ()::int AS count, reference_equity
         FROM daily_risk_states
        WHERE trading_account_id = $1 AND broker_trading_day = '2026-08-31'`,
      [seeded.tradingAccountId],
    );
    expect(row.rows).toEqual([{ count: 1, reference_equity: "103000.00000000" }]);
  });

  it("fails closed when missed-boundary evidence is unavailable", async () => {
    const seeded = await seedLifecycle("MISSING-BOUNDARY");
    await expect(
      new ApplyChallengeDailyRollover(persistence).execute({
        tradingAccountId: seeded.tradingAccountId,
        newBrokerTradingDay: "2026-08-31",
        dailyLossPercent: "2",
        ruleSnapshotVersion: 1,
        boundarySnapshot: null,
      }),
    ).rejects.toMatchObject({ code: "MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE" });
  });

  it("raises overall drawdown only from EOD closed balance and never moves it down", async () => {
    const seeded = await seedLifecycle("TRAILING");
    const rollover = new ApplyChallengeDailyRollover(persistence);
    const raised = await rollover.execute({
      tradingAccountId: seeded.tradingAccountId,
      newBrokerTradingDay: "2026-08-31",
      dailyLossPercent: "2",
      ruleSnapshotVersion: 1,
      boundarySnapshot: {
        eodBalance: "110000",
        eodEquity: "120000",
        boundaryTimestamp: new Date("2026-08-31T00:00:00.000Z"),
      },
    });
    const lower = await rollover.execute({
      tradingAccountId: seeded.tradingAccountId,
      newBrokerTradingDay: "2026-09-01",
      dailyLossPercent: "2",
      ruleSnapshotVersion: 1,
      boundarySnapshot: {
        eodBalance: "105000",
        eodEquity: "125000",
        boundaryTimestamp: new Date("2026-09-01T00:00:00.000Z"),
      },
    });

    expect(raised.drawdown).toEqual(
      expect.objectContaining({
        highestBalance: "110000.00000000",
        currentFloor: "105600.00000000",
        version: 1n,
      }),
    );
    expect(lower.drawdown).toEqual(raised.drawdown);
    const higher = await rollover.execute({
      tradingAccountId: seeded.tradingAccountId,
      newBrokerTradingDay: "2026-09-02",
      dailyLossPercent: "2",
      ruleSnapshotVersion: 1,
      boundarySnapshot: {
        eodBalance: "120000",
        eodEquity: "130000",
        boundaryTimestamp: new Date("2026-09-02T00:00:00.000Z"),
      },
    });
    expect(higher.drawdown).toMatchObject({
      highestBalance: "120000.00000000",
      currentFloor: "115200.00000000",
    });
    const declined = await rollover.execute({
      tradingAccountId: seeded.tradingAccountId,
      newBrokerTradingDay: "2026-09-03",
      dailyLossPercent: "2",
      ruleSnapshotVersion: 1,
      boundarySnapshot: {
        eodBalance: "118000",
        eodEquity: "118000",
        boundaryTimestamp: new Date("2026-09-03T00:00:00.000Z"),
      },
    });
    expect(declined.drawdown).toEqual(higher.drawdown);
  });

  it("serializes concurrent EOD boundaries without a lost or downward overall high", async () => {
    const seeded = await seedLifecycle("TRAILING-CONCURRENT");
    const rollover = new ApplyChallengeDailyRollover(persistence);
    await Promise.all([
      rollover.execute({
        tradingAccountId: seeded.tradingAccountId,
        newBrokerTradingDay: "2026-08-31",
        dailyLossPercent: "2",
        ruleSnapshotVersion: 1,
        boundarySnapshot: {
          eodBalance: "110000",
          eodEquity: "110000",
          boundaryTimestamp: new Date("2026-08-31T00:00:00.000Z"),
        },
      }),
      rollover.execute({
        tradingAccountId: seeded.tradingAccountId,
        newBrokerTradingDay: "2026-09-01",
        dailyLossPercent: "2",
        ruleSnapshotVersion: 1,
        boundarySnapshot: {
          eodBalance: "108000",
          eodEquity: "108000",
          boundaryTimestamp: new Date("2026-09-01T00:00:00.000Z"),
        },
      }),
    ]);

    expect(await persistence.loadTrailingState(seeded.tradingAccountId)).toEqual(
      expect.objectContaining({
        highestBalance: "110000.00000000",
        currentFloor: "105600.00000000",
      }),
    );
  });

  it("does not mutate the settled high-water mark when floating Equity rises", async () => {
    const seeded = await seedLifecycle("FLOATING-PROFIT");
    const before = await persistence.loadTrailingState(seeded.tradingAccountId);
    expect(
      evaluateChallengeRisk({
        accountStatus: "ACTIVE",
        liveEquity: "120000",
        dailyFloor: "98000",
        trailingFloor: before.currentFloor,
        eligibility: "ELIGIBLE",
      }).type,
    ).toBe("NO_BREACH");
    expect(await persistence.loadTrailingState(seeded.tradingAccountId)).toEqual(before);
  });

  it.each([
    ["two concurrent Daily claims", "DAILY_LOSS", "DAILY_LOSS"],
    ["Daily and Maximum-DD concurrent claims", "DAILY_LOSS", "MAX_DRAWDOWN"],
    ["two concurrent MULTIPLE claims", "MULTIPLE", "MULTIPLE"],
  ] as const)(
    "claims one lifecycle-wide terminal operation for %s",
    async (_label, firstType, secondType) => {
      const seeded = await seedLifecycle(`CLAIM-${firstType}-${secondType}`);
      const claim = new ClaimChallengeTerminalBreach(persistence);
      const firstEvaluation = breachEvaluation(firstType);
      const secondEvaluation = breachEvaluation(secondType);
      const results = await Promise.all([
        claim.execute({
          riskBreachId: randomUUID(),
          tradingAccountId: seeded.tradingAccountId,
          lifecycleVersion: seeded.lifecycleVersion,
          evaluation: firstEvaluation,
          evidence: evidence(firstEvaluation),
          detectedAt: DETECTED_AT,
        }),
        claim.execute({
          riskBreachId: randomUUID(),
          tradingAccountId: seeded.tradingAccountId,
          lifecycleVersion: seeded.lifecycleVersion,
          evaluation: secondEvaluation,
          evidence: evidence(secondEvaluation),
          detectedAt: DETECTED_AT,
        }),
      ]);
      const durable = await testDatabase.client.query<
        { breaches: number; claimed_events: number; status: string } & Record<string, unknown>
      >(
        `SELECT t.status,
              (SELECT COUNT(*)::int FROM risk_breaches rb
                WHERE rb.trading_account_id = t.id) AS breaches,
              (SELECT COUNT(*)::int FROM outbox_messages o
                WHERE o.event_type = 'RiskBreachClaimed' AND o.aggregate_id IN
                  (SELECT id FROM risk_breaches WHERE trading_account_id = t.id)) AS claimed_events
         FROM trading_accounts t WHERE t.id = $1`,
        [seeded.tradingAccountId],
      );

      expect(new Set(results.map((result) => result.breach.riskBreachId)).size).toBe(1);
      expect(results.filter((result) => result.claimed)).toHaveLength(1);
      expect(durable.rows).toEqual([
        { status: "BREACH_PROCESSING", breaches: 1, claimed_events: 1 },
      ]);
    },
  );

  it("finalizes all Challenge lifecycle rows atomically and replays without duplicate outbox", async () => {
    const seeded = await seedLifecycle("FINALIZE");
    const evaluation = breachEvaluation("MULTIPLE");
    const claimed = await new ClaimChallengeTerminalBreach(persistence).execute({
      riskBreachId: randomUUID(),
      tradingAccountId: seeded.tradingAccountId,
      lifecycleVersion: seeded.lifecycleVersion,
      evaluation,
      evidence: evidence(evaluation),
      detectedAt: DETECTED_AT,
    });
    const finalizer = new FinalizeChallengeTerminalBreach(persistence);
    const proof = {
      kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" as const,
      riskBreachId: claimed.breach.riskBreachId,
      tradingAccountId: seeded.tradingAccountId,
      liquidationOperationId: "internal-liquidation-operation-1",
      finalBalance: "94900",
      finalEquity: "94900",
      finalizedAt: FINALIZED_AT,
    };
    expect((await finalizer.execute(proof)).finalized).toBe(true);
    expect((await finalizer.execute(proof)).finalized).toBe(false);
    expect(
      (
        await testDatabase.client.query(
          `SELECT before_balance::text,delta::text,after_balance::text,source_event_id
         FROM balance_mutations WHERE trading_account_id=$1
          AND source_type='CHALLENGE_BREACH_FINALIZATION'`,
          [proof.tradingAccountId],
        )
      ).rows,
    ).toEqual([
      {
        before_balance: "100000.00000000",
        delta: "-5100.00000000",
        after_balance: "94900.00000000",
        source_event_id: proof.riskBreachId,
      },
    ]);

    const row = await testDatabase.client.query<
      {
        account_status: string;
        attempt_status: string;
        breach_status: string;
        challenge_status: string;
        failed_events: number;
        phase_status: string;
      } & Record<string, unknown>
    >(
      `SELECT t.status AS account_status, a.status AS attempt_status, p.status AS phase_status,
              c.status AS challenge_status, rb.status AS breach_status,
              (SELECT COUNT(*)::int FROM outbox_messages o
                WHERE o.event_type = 'ChallengeFailed' AND o.aggregate_id = c.id) AS failed_events
         FROM trading_accounts t
         JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
         JOIN challenge_phases p ON p.id = a.challenge_phase_id
         JOIN challenges c ON c.id = p.challenge_id
         JOIN risk_breaches rb ON rb.trading_account_id = t.id
        WHERE t.id = $1`,
      [seeded.tradingAccountId],
    );
    expect(row.rows).toEqual([
      {
        account_status: "FAILED",
        attempt_status: "FAILED",
        phase_status: "FAILED",
        challenge_status: "FAILED",
        breach_status: "FINALIZED",
        failed_events: 1,
      },
    ]);
  });

  async function terminalFixture(label: string) {
    const seeded = await seedLifecycle(label),
      evaluation = breachEvaluation("MULTIPLE");
    const claimed = await new ClaimChallengeTerminalBreach(persistence).execute({
      riskBreachId: randomUUID(),
      tradingAccountId: seeded.tradingAccountId,
      lifecycleVersion: seeded.lifecycleVersion,
      evaluation,
      evidence: evidence(evaluation),
      detectedAt: DETECTED_AT,
    });
    return {
      seeded,
      proof: {
        kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" as const,
        riskBreachId: claimed.breach.riskBreachId,
        tradingAccountId: seeded.tradingAccountId,
        liquidationOperationId: `terminal:${claimed.breach.riskBreachId}`,
        finalBalance: "94900",
        finalEquity: "94900",
        finalizedAt: FINALIZED_AT,
      },
    };
  }
  async function waitForAccountWaiters(required: number) {
    for (let i = 0; i < 200; i++) {
      const r = await testDatabase.client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%trading_accounts%FOR UPDATE%'",
        [],
      );
      if (r.rows[0]!.n >= required) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("ACCOUNT_LOCK_BARRIER_NOT_REACHED");
  }
  it("concurrent Challenge finalizers wait on trading authority before children and settle exactly once", async () => {
    const { seeded, proof } = await terminalFixture("CONCURRENT-FINALIZE");
    const blocker = await testDatabase.client.pool.connect(),
      observer = await testDatabase.client.pool.connect();
    let pending: Promise<Awaited<ReturnType<typeof persistence.finalize>>[]> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        seeded.tradingAccountId,
      ]);
      pending = Promise.all([persistence.finalize(proof), persistence.finalize(proof)]);
      await waitForAccountWaiters(2);
      await observer.query("BEGIN");
      await observer.query("SELECT id FROM challenges WHERE id=$1 FOR UPDATE NOWAIT", [
        seeded.challengeId,
      ]);
      await observer.query("SELECT id FROM challenge_phases WHERE id=$1 FOR UPDATE NOWAIT", [
        seeded.phaseId,
      ]);
      await observer.query(
        "SELECT id FROM challenge_phase_attempts WHERE id=$1 FOR UPDATE NOWAIT",
        [seeded.attemptId],
      );
      await observer.query("SELECT id FROM risk_breaches WHERE id=$1 FOR UPDATE NOWAIT", [
        proof.riskBreachId,
      ]);
      await observer.query("ROLLBACK");
      await blocker.query("COMMIT");
      const result = await pending;
      expect(result.filter((r) => r.finalized)).toHaveLength(1);
      expect(
        (
          await testDatabase.client.query(
            `SELECT balance::text,balance_version::text,status,
        (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=$2 AND event_type='ChallengeFailed') AS events,
        (SELECT count(*)::int FROM balance_mutations WHERE trading_account_id=$1 AND source_type='CHALLENGE_BREACH_FINALIZATION') AS mutations
        FROM trading_accounts WHERE id=$1`,
            [seeded.tradingAccountId, seeded.challengeId],
          )
        ).rows[0],
      ).toEqual({
        balance: "94900.00000000",
        balance_version: "1",
        status: "FAILED",
        events: 1,
        mutations: 1,
      });
    } finally {
      await blocker.query("ROLLBACK");
      await observer.query("ROLLBACK");
      await pending?.catch(() => undefined);
      blocker.release();
      observer.release();
    }
  }, 15_000);
  it("Challenge finalization racing a committed freeze rolls back all lifecycle effects and retries in the verified day", async () => {
    const { seeded, proof } = await terminalFixture("FENCE-FINALIZE");
    const freezer = await testDatabase.client.pool.connect();
    const boundary = new PostgresUtcRiskBoundary(testDatabase.client),
      before = new Date("2026-08-30T23:58:01Z"),
      after = new Date("2026-08-31T00:00:05Z");
    let pending: ReturnType<typeof persistence.finalize> | undefined;
    try {
      await setDatabaseRiskClock(testDatabase, before);
      await freezer.query("BEGIN");
      const fence = (
        await freezer.query<{ id: string }>("SELECT public.freeze_account_day($1) AS id", [
          seeded.tradingAccountId,
        ])
      ).rows[0]!.id;
      pending = persistence.finalize({ ...proof, finalizedAt: before });
      const rejected = expect(pending).rejects.toThrow("ACCOUNT_DAY_FENCED");
      await waitForAccountWaiters(1);
      await freezer.query("COMMIT");
      await rejected;
      await testDatabase.client.query("SELECT public.witness_account_day_fence($1,$2)", [
        seeded.tradingAccountId,
        fence,
      ]);
      expect(
        (
          await testDatabase.client.query(
            `SELECT t.balance::text,t.balance_version::text,t.status AS account_status,rb.status AS breach_status,
        (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=$2 AND event_type='ChallengeFailed') AS events
        FROM trading_accounts t JOIN risk_breaches rb ON rb.trading_account_id=t.id WHERE t.id=$1`,
            [seeded.tradingAccountId, seeded.challengeId],
          )
        ).rows[0],
      ).toEqual({
        balance: "100000.00000000",
        balance_version: "0",
        account_status: "BREACH_PROCESSING",
        breach_status: "CLAIMED",
        events: 0,
      });
      await setDatabaseRiskClock(testDatabase, after);
      await boundary.recoverAccount(seeded.tradingAccountId);
      expect(
        (
          await testDatabase.client.query(
            "SELECT reference_balance::text,provenance FROM daily_risk_states WHERE trading_account_id=$1 AND broker_trading_day='2026-08-31'",
            [seeded.tradingAccountId],
          )
        ).rows[0],
      ).toEqual({ reference_balance: "100000.00000000", provenance: "UTC_FENCE_VERIFIED" });
      expect((await persistence.finalize({ ...proof, finalizedAt: after })).finalized).toBe(true);
      expect((await persistence.finalize({ ...proof, finalizedAt: after })).finalized).toBe(false);
    } finally {
      await freezer.query("ROLLBACK");
      await pending?.catch(() => undefined);
      freezer.release();
    }
  }, 15_000);

  it("returns BREACH_PROCESSING work for recovery without restoring ACTIVE or duplicating breach", async () => {
    const seeded = await seedLifecycle("RECOVERY");
    const evaluation = breachEvaluation("DAILY_LOSS");
    const claimed = await new ClaimChallengeTerminalBreach(persistence).execute({
      riskBreachId: randomUUID(),
      tradingAccountId: seeded.tradingAccountId,
      lifecycleVersion: seeded.lifecycleVersion,
      evaluation,
      evidence: evidence(evaluation),
      detectedAt: DETECTED_AT,
    });
    const recovery = new FindRecoverableChallengeBreaches(persistence);

    const work = await recovery.execute();
    expect(work).toHaveLength(1);
    expect(work[0]?.challengeId).toBe(seeded.challengeId);
    expect(work[0]?.phaseId).toBe(seeded.phaseId);
    expect(work[0]?.attemptId).toBe(seeded.attemptId);
    expect(work[0]?.breach.riskBreachId).toBe(claimed.breach.riskBreachId);
    expect(work[0]?.breach.status).toBe("CLAIMED");
    expect(await recovery.execute()).toHaveLength(1);
    const durable = await testDatabase.client.query<
      { breaches: number; status: string } & Record<string, unknown>
    >(
      `SELECT status,
              (SELECT COUNT(*)::int FROM risk_breaches WHERE trading_account_id = $1) AS breaches
         FROM trading_accounts WHERE id = $1`,
      [seeded.tradingAccountId],
    );
    expect(durable.rows).toEqual([{ status: "BREACH_PROCESSING", breaches: 1 }]);
  });

  it("persists both canonical rule IDs for a simultaneous breach", async () => {
    const seeded = await seedLifecycle("MULTIPLE-EVIDENCE");
    const evaluation = breachEvaluation("MULTIPLE");
    const claimed = await new ClaimChallengeTerminalBreach(persistence).execute({
      riskBreachId: randomUUID(),
      tradingAccountId: seeded.tradingAccountId,
      lifecycleVersion: seeded.lifecycleVersion,
      evaluation,
      evidence: evidence(evaluation),
      detectedAt: DETECTED_AT,
    });

    expect(claimed.breach.evidence.triggeredRuleIds).toEqual([
      CHALLENGE_DAILY_LOSS_RULE_ID,
      CHALLENGE_MAX_DRAWDOWN_RULE_ID,
    ]);
    expect(claimed.breach.ruleType).toBe("CHALLENGE_MULTIPLE_TERMINAL_RISK");
  });
  describe("one-step funded risk persistence", () => {
    async function seedFunded() {
      const challenge = await seedLifecycle("FUNDED-SOURCE");
      const accountId = randomUUID(),
        fundedId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO funded_accounts (id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,created_at,updated_at) VALUES ($1,$2,$3,$4,910001,'UNIVERSAL',100000,100000,'ACTIVE',$5,$5)`,
        [fundedId, USER_ID, challenge.challengeId, `FUNDED-${fundedId}`, STARTED_AT],
      );
      await testDatabase.client.query(
        `INSERT INTO trading_accounts (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version) VALUES ($1,$2,$3,'FUNDED','USD',100000,100000,100000,0,0,0,'ACTIVE',$4::jsonb,1,$5,$5,0)`,
        [
          accountId,
          USER_ID,
          `FUNDED-TRADE-${accountId}`,
          JSON.stringify({
            dailyLossPercent: "2.00000000",
            dailyReferenceMode: "EOD_CLOSED_BALANCE",
            brokerTimeZone: "UTC",
          }),
          STARTED_AT,
        ],
      );
      await testDatabase.client.query(
        `INSERT INTO funded_account_instances (id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES ($1,$2,$3,1,'ACTIVE',$4)`,
        [randomUUID(), fundedId, accountId, STARTED_AT],
      );
      await testDatabase.client.query(
        `INSERT INTO drawdown_states (trading_account_id,drawdown_type,reference_balance,current_floor,rule_percent,updated_at,version) VALUES ($1,'STATIC',100000,98000,2,$2,0)`,
        [accountId, STARTED_AT],
      );
      return {
        accountId,
        fundedId,
        persistence: new DrizzleFundedStaticRiskPersistence(testDatabase.client),
      };
    }
    it("captures 2% UTC EOD daily risk once without moving the static floor after profits", async () => {
      const seeded = await seedFunded();
      const input = {
        tradingAccountId: seeded.accountId,
        brokerTradingDay: "2026-08-31",
        referenceBalance: "110000",
        referenceEquity: "120000",
        ruleSnapshotVersion: 1,
        capturedAt: new Date("2026-08-31T00:00:00Z"),
      };
      const [first, replay] = await Promise.all([
        seeded.persistence.rollover(input),
        seeded.persistence.rollover(input),
      ]);
      expect(first).toEqual(replay);
      expect(first).toMatchObject({
        dailyReference: "110000.00000000",
        dailyFloor: "107800.00000000",
      });
      const floor = await testDatabase.client.query<{ current_floor: string }>(
        "SELECT current_floor FROM drawdown_states WHERE trading_account_id=$1",
        [seeded.accountId],
      );
      expect(floor.rows[0]?.current_floor).toBe("98000.00000000");
      await expect(
        seeded.persistence.rollover({
          ...input,
          brokerTradingDay: "2026-09-01",
          capturedAt: new Date("2026-09-01T00:00:01Z"),
        }),
      ).rejects.toThrow("FUNDED_DAILY_BOUNDARY_INVALID");
    });

    it.each([
      { referenceBalance: "110000.00000001" },
      { referenceEquity: "120000.00000001" },
      { ruleSnapshotVersion: 2 },
    ])(
      "rejects a conflicting funded replay %j without changing durable evidence",
      async (changed) => {
        const seeded = await seedFunded();
        const input = {
          tradingAccountId: seeded.accountId,
          brokerTradingDay: "2026-08-31",
          referenceBalance: "110000",
          referenceEquity: "120000",
          ruleSnapshotVersion: 1,
          capturedAt: new Date("2026-08-31T00:00:00Z"),
        };
        const first = await seeded.persistence.rollover(input);
        await expect(seeded.persistence.rollover({ ...input, ...changed })).rejects.toThrow(
          "FUNDED_DAILY_RISK_STATE_CONFLICT",
        );
        expect(
          await seeded.persistence.rollover({ ...input, referenceBalance: "110000.00000000" }),
        ).toEqual(first);
        const state = await testDatabase.client.query(
          "SELECT reference_balance,reference_equity,daily_reference,daily_floor FROM daily_risk_states WHERE trading_account_id=$1",
          [seeded.accountId],
        );
        expect(state.rows).toEqual([
          {
            reference_balance: "110000.00000000",
            reference_equity: "120000.00000000",
            daily_reference: "110000.00000000",
            daily_floor: "107800.00000000",
          },
        ]);
        const drawdown = await testDatabase.client.query(
          "SELECT reference_balance,current_floor,version::text FROM drawdown_states WHERE trading_account_id=$1",
          [seeded.accountId],
        );
        expect(drawdown.rows).toEqual([
          { reference_balance: "100000.00000000", current_floor: "98000.00000000", version: "0" },
        ]);
      },
    );

    it.each([
      "reference_source='STARTING_BALANCE'",
      "captured_at='2026-08-31T00:00:01Z'",
      "daily_reference=110001",
      "daily_floor=107801",
    ])("rejects funded replay against conflicting persisted provenance %s", async (changed) => {
      const seeded = await seedFunded();
      const input = {
        tradingAccountId: seeded.accountId,
        brokerTradingDay: "2026-08-31",
        referenceBalance: "110000",
        referenceEquity: "120000",
        ruleSnapshotVersion: 1,
        capturedAt: new Date("2026-08-31T00:00:00Z"),
      };
      await seeded.persistence.rollover(input);
      await testDatabase.client.query(
        `UPDATE daily_risk_states SET ${changed} WHERE trading_account_id=$1`,
        [seeded.accountId],
      );
      await expect(seeded.persistence.rollover(input)).rejects.toThrow(
        "FUNDED_DAILY_RISK_STATE_CONFLICT",
      );
    });

    it("serializes conflicting concurrent funded evidence so exactly one request succeeds", async () => {
      const seeded = await seedFunded();
      const input = {
        tradingAccountId: seeded.accountId,
        brokerTradingDay: "2026-08-31",
        referenceBalance: "110000",
        referenceEquity: "120000",
        ruleSnapshotVersion: 1,
        capturedAt: new Date("2026-08-31T00:00:00Z"),
      };
      const results = await Promise.allSettled([
        seeded.persistence.rollover(input),
        seeded.persistence.rollover({ ...input, referenceBalance: "111000" }),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      const rows = await testDatabase.client.query(
        "SELECT id FROM daily_risk_states WHERE trading_account_id=$1",
        [seeded.accountId],
      );
      expect(rows.rows).toHaveLength(1);
    });

    it("refuses failure with open funded exposure, settles liquidation once, then finalizes", async () => {
      const seeded = await seedFunded(),
        positionId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
        [positionId, seeded.accountId, STARTED_AT],
      );
      await testDatabase.client.query(
        `INSERT INTO trade_executions (id,trading_account_id,position_id,execution_type,symbol,side,volume,spread_markup_points,slippage_points,execution_price,commission,swap,executed_at,created_at,required_margin) VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,0,0,1.1,2,0,$4,$4,1000)`,
        [randomUUID(), seeded.accountId, positionId, STARTED_AT],
      );
      const breach = await seeded.persistence.claim({
        riskBreachId: randomUUID(),
        tradingAccountId: seeded.accountId,
        lifecycleVersion: 0n,
        ruleSnapshotVersion: 1,
        observedEquity: "98000",
        staticFloor: "98000",
        previousEquity: "100000",
        evaluationTimestamp: DETECTED_AT,
        quoteTimestamp: DETECTED_AT,
      });
      const proof = {
        kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" as const,
        riskBreachId: breach.riskBreachId,
        tradingAccountId: seeded.accountId,
        liquidationOperationId: `breach-liquidation:${breach.riskBreachId}`,
        finalBalance: "100000",
        finalEquity: "100000",
        finalizedAt: FINALIZED_AT,
      };
      await expect(seeded.persistence.finalize(proof)).rejects.toThrow(
        "FUNDED_LIQUIDATION_INCOMPLETE",
      );
      const closes = new PostgresPositionClosePersistence(
        testDatabase.client,
        new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
          brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
        }),
      );
      const input = {
        accountId: seeded.accountId,
        positionId,
        clientCommandId: `breach-liquidation:${breach.riskBreachId}:${positionId}`,
        executionId: randomUUID(),
        volume: "1",
        grossRealizedPnl: "-2000",
        expectedPositionVersion: 0n,
        expectedOpenVolume: "1",
        rawProviderBid: "1.08",
        rawProviderAsk: "1.0801",
        effectiveBid: "1.08",
        effectiveAsk: "1.0801",
        spreadMarkupPoints: "0",
        slippagePoints: "0",
        baseExecutionPrice: "1.08",
        executionPrice: "1.08",
        closingCommission: "1",
        provider: "TEST",
        providerTimestamp: FINALIZED_AT,
        executedAt: FINALIZED_AT,
        reason: "BREACH_LIQUIDATION" as const,
      };
      const settled = await closes.close(input);
      expect(settled).toMatchObject({ balance: "97997.00000000", remainingVolume: "0.00000000" });
      expect(await closes.close({ ...input, executionId: randomUUID() })).toMatchObject({
        executionId: settled.executionId,
        replayed: true,
      });
      await expect(
        seeded.persistence.finalize({
          ...proof,
          finalBalance: settled.balance,
          finalEquity: settled.balance,
        }),
      ).resolves.toMatchObject({ status: "FINALIZED" });
    });
    it.each(["FUNDED_DAILY_LOSS", "FUNDED_STATIC_MAX_LOSS"] as const)(
      "claims %s concurrently once at the inclusive floor and finalizes after settlement",
      async (ruleType) => {
        const seeded = await seedFunded();
        const floor = ruleType === "FUNDED_DAILY_LOSS" ? "107800" : "98000";
        const input = {
          riskBreachId: randomUUID(),
          tradingAccountId: seeded.accountId,
          lifecycleVersion: 0n,
          ruleSnapshotVersion: 1,
          ruleType,
          observedEquity: floor,
          staticFloor: "98000",
          dailyFloor: "107800",
          dailyReference: "110000",
          previousEquity: "110000",
          evaluationTimestamp: DETECTED_AT,
          quoteTimestamp: DETECTED_AT,
        };
        await expect(
          seeded.persistence.claim({
            ...input,
            observedEquity: ruleType === "FUNDED_DAILY_LOSS" ? "107800.00000001" : "98000.00000001",
          }),
        ).rejects.toThrow("FUNDED_BREACH_EVIDENCE_INVALID");
        const [first, replay] = await Promise.all([
          seeded.persistence.claim(input),
          seeded.persistence.claim({ ...input, riskBreachId: randomUUID() }),
        ]);
        expect(first).toEqual(replay);
        expect(first).toMatchObject({ status: "PROCESSING", ruleType, lifecycleVersion: 1n });
        expect(await seeded.persistence.findRecoverable()).toHaveLength(1);
        const proof = {
          kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" as const,
          riskBreachId: first.riskBreachId,
          tradingAccountId: seeded.accountId,
          liquidationOperationId: `breach-liquidation:${first.riskBreachId}`,
          finalBalance: "100000",
          finalEquity: "100000",
          finalizedAt: FINALIZED_AT,
        };
        const finalized = await seeded.persistence.finalize(proof);
        expect(finalized.status).toBe("FINALIZED");
        expect(await seeded.persistence.finalize(proof)).toEqual(finalized);
        expect(await seeded.persistence.findRecoverable()).toEqual([]);
        const failed = await testDatabase.client.query<{ status: string }>(
          "SELECT status FROM funded_accounts WHERE id=$1",
          [seeded.fundedId],
        );
        expect(failed.rows[0]?.status).toBe("FAILED");
        const outbox = await testDatabase.client.query<{ count: number }>(
          "SELECT COUNT(*)::int AS count FROM outbox_messages WHERE event_type='UniversalFundedFailed'",
          [],
        );
        expect(outbox.rows[0]?.count).toBe(1);
      },
    );
  });
});
