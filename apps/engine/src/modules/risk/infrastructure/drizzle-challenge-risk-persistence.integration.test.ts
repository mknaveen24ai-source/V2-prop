import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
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
  // PV-ROLLING-MODEL-002 Phase 4 (U4): live RISK_BREACH lifecycle termination (RB-*).
  const LIFECYCLE_TABLES = [
    "account_lifecycles",
    "account_lifecycle_accounts",
    "account_lifecycle_holds",
    "account_activity_events",
    "account_liquidation_intents",
  ] as const;

  async function lifecycleCounts(): Promise<Record<string, string>> {
    const counts: Record<string, string> = {};
    for (const table of LIFECYCLE_TABLES) {
      const result = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM ${table}`,
        [],
      );
      counts[table] = result.rows[0]?.count ?? "?";
    }
    const outbox = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM outbox_messages
        WHERE event_type IN ('AccountPermanentlyClosed','AccountLiquidationRequired')`,
      [],
    );
    counts["lifecycle_outbox"] = outbox.rows[0]?.count ?? "?";
    return counts;
  }

  const NO_LIFECYCLE_ROWS = {
    account_lifecycles: "0",
    account_lifecycle_accounts: "0",
    account_lifecycle_holds: "0",
    account_activity_events: "0",
    account_liquidation_intents: "0",
    lifecycle_outbox: "0",
  };

  /** Maps the account (ordinal 1) to an OPEN lifecycle of the given scope. */
  async function mapOpenLifecycle(
    scope: { kind: "EVALUATION"; challengeId: string } | { kind: "FUNDED"; fundedId: string },
    tradingAccountId: string,
  ): Promise<string> {
    const lifecycleId = randomUUID();
    await testDatabase.client.query(
      scope.kind === "EVALUATION"
        ? `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
           VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)`
        : `INSERT INTO account_lifecycles (id, scope, funded_account_id, state, version)
           VALUES ($1, 'FUNDED', $2, 'PENDING_ACTIVATION', 0)`,
      [lifecycleId, scope.kind === "EVALUATION" ? scope.challengeId : scope.fundedId],
    );
    await testDatabase.client.query(
      `INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal)
       VALUES ($1, $2, 1)`,
      [tradingAccountId, lifecycleId],
    );
    await testDatabase.client.query(
      `UPDATE account_lifecycles
          SET state = 'OPEN', activated_at = $2::timestamptz,
              inactivity_deadline_at = $2::timestamptz + interval '240 hours', version = version + 1
        WHERE id = $1`,
      [lifecycleId, STARTED_AT],
    );
    return lifecycleId;
  }

  async function lifecycleState(lifecycleId: string) {
    return (
      await testDatabase.client.query<{
        state: string;
        terminal_reasons: string[] | null;
        version: string;
        xmin: string;
      }>(
        `SELECT state, terminal_reasons, version::text AS version, xmin::text AS xmin
           FROM account_lifecycles WHERE id=$1`,
        [lifecycleId],
      )
    ).rows[0]!;
  }

  async function intentRows(lifecycleId: string) {
    return (
      await testDatabase.client.query<{ cause: string; state: string; xmin: string }>(
        `SELECT cause, state, xmin::text AS xmin FROM account_liquidation_intents
          WHERE lifecycle_id=$1`,
        [lifecycleId],
      )
    ).rows;
  }

  async function breachXmin(accountId: string): Promise<string> {
    return (
      await testDatabase.client.query<{ xmin: string }>(
        "SELECT xmin::text AS xmin FROM risk_breaches WHERE trading_account_id=$1",
        [accountId],
      )
    ).rows[0]!.xmin;
  }

  /**
   * The lifecycle write runs in a savepoint, i.e. in subtransactions of the claim transaction, so its
   * rows carry subtransaction ids allocated right after the claim's own id. A separate transaction
   * would have to commit before or after the claim, so it could not fall in this narrow window.
   */
  function expectSameClaimTransaction(claimTx: string, ...others: string[]) {
    const parent = BigInt(claimTx);
    for (const other of others) {
      expect(BigInt(other) > parent).toBe(true);
      expect(BigInt(other) - parent <= 8n).toBe(true);
    }
  }

  async function claimChallenge(seeded: SeededLifecycle) {
    const evaluation = breachEvaluation("MULTIPLE");
    return new ClaimChallengeTerminalBreach(persistence).execute({
      riskBreachId: randomUUID(),
      tradingAccountId: seeded.tradingAccountId,
      lifecycleVersion: seeded.lifecycleVersion,
      evaluation,
      evidence: evidence(evaluation),
      detectedAt: DETECTED_AT,
    });
  }

  function flatProof(seeded: SeededLifecycle, riskBreachId: string) {
    return {
      kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" as const,
      riskBreachId,
      tradingAccountId: seeded.tradingAccountId,
      liquidationOperationId: `terminal:${riskBreachId}`,
      finalBalance: "94900",
      finalEquity: "94900",
      finalizedAt: FINALIZED_AT,
    };
  }

  describe("RB lifecycle termination on the live challenge claim", () => {
    it("RB-INERT: an unmapped account claims and finalizes exactly as before, with no lifecycle rows", async () => {
      const seeded = await seedLifecycle("RB-INERT");
      const claimed = await claimChallenge(seeded);
      expect(claimed.claimed).toBe(true);
      expect(await lifecycleCounts()).toEqual(NO_LIFECYCLE_ROWS);
      const finalizer = new FinalizeChallengeTerminalBreach(persistence);
      expect(
        (await finalizer.execute(flatProof(seeded, claimed.breach.riskBreachId))).finalized,
      ).toBe(true);
      expect(await lifecycleCounts()).toEqual(NO_LIFECYCLE_ROWS);
    });

    it("RB-CHAL: a mapped OPEN lifecycle is terminated with the intent and outbox in the claim transaction; a replay adds nothing", async () => {
      const seeded = await seedLifecycle("RB-CHAL");
      const lifecycleId = await mapOpenLifecycle(
        { kind: "EVALUATION", challengeId: seeded.challengeId },
        seeded.tradingAccountId,
      );
      const claimed = await claimChallenge(seeded);
      expect(claimed.claimed).toBe(true);

      const lifecycle = await lifecycleState(lifecycleId);
      expect(lifecycle).toMatchObject({
        state: "PERMANENTLY_CLOSED",
        terminal_reasons: ["RISK_BREACH"],
      });
      const intents = await intentRows(lifecycleId);
      expect(intents).toHaveLength(1);
      expect(intents[0]).toMatchObject({ cause: "ACCOUNT_TERMINATION", state: "REQUIRED" });
      // One transaction: the breach row, the lifecycle update and the intent share a transaction id.
      const claimTx = await breachXmin(seeded.tradingAccountId);
      expectSameClaimTransaction(claimTx, lifecycle.xmin, intents[0]!.xmin);
      const outbox = await testDatabase.client.query<{ event_type: string; xmin: string }>(
        `SELECT event_type, xmin::text AS xmin FROM outbox_messages
          WHERE event_type IN ('AccountPermanentlyClosed','AccountLiquidationRequired')
          ORDER BY event_type`,
        [],
      );
      expect(outbox.rows.map((row) => row.event_type)).toEqual([
        "AccountLiquidationRequired",
        "AccountPermanentlyClosed",
      ]);
      expectSameClaimTransaction(claimTx, ...outbox.rows.map((row) => row.xmin));

      const before = await lifecycleCounts();
      const replay = await claimChallenge(seeded);
      expect(replay.claimed).toBe(false);
      expect(await lifecycleCounts()).toEqual(before);
      expect(await lifecycleState(lifecycleId)).toEqual(lifecycle);
    });

    it("RB-FAILSOFT: a failing lifecycle write leaves the claim committed and the lifecycle OPEN (DEFERRED); finalize then terminates it (Hook B)", async () => {
      const seeded = await seedLifecycle("RB-FAILSOFT");
      const lifecycleId = await mapOpenLifecycle(
        { kind: "EVALUATION", challengeId: seeded.challengeId },
        seeded.tradingAccountId,
      );
      await testDatabase.client.query(
        `CREATE FUNCTION rb_test_refuse_intent() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'RB_TEST_INTENT_REFUSED'; END $$`,
        [],
      );
      await testDatabase.client.query(
        `CREATE TRIGGER rb_test_refuse_intent BEFORE INSERT ON account_liquidation_intents
           FOR EACH ROW EXECUTE FUNCTION rb_test_refuse_intent()`,
        [],
      );
      let claimed;
      try {
        claimed = await claimChallenge(seeded);
        expect(claimed.claimed).toBe(true);
        // The savepoint rolled the lifecycle update back; the claim itself is durable.
        expect(await lifecycleState(lifecycleId)).toMatchObject({
          state: "OPEN",
          terminal_reasons: null,
        });
        expect(await intentRows(lifecycleId)).toEqual([]);
        expect((await lifecycleCounts())["lifecycle_outbox"]).toBe("0");
        expect(
          (
            await testDatabase.client.query<{ status: string }>(
              "SELECT status FROM trading_accounts WHERE id=$1",
              [seeded.tradingAccountId],
            )
          ).rows[0]?.status,
        ).toBe("BREACH_PROCESSING");
      } finally {
        await testDatabase.client.query(
          "DROP TRIGGER rb_test_refuse_intent ON account_liquidation_intents",
          [],
        );
        await testDatabase.client.query("DROP FUNCTION rb_test_refuse_intent()", []);
      }

      const finalizer = new FinalizeChallengeTerminalBreach(persistence);
      expect(
        (await finalizer.execute(flatProof(seeded, claimed.breach.riskBreachId))).finalized,
      ).toBe(true);
      expect(await lifecycleState(lifecycleId)).toMatchObject({
        state: "PERMANENTLY_CLOSED",
        terminal_reasons: ["RISK_BREACH"],
      });
      expect(await intentRows(lifecycleId)).toHaveLength(1);
      // Replayed finalize adds nothing.
      const after = await lifecycleCounts();
      expect(
        (await finalizer.execute(flatProof(seeded, claimed.breach.riskBreachId))).finalized,
      ).toBe(false);
      expect(await lifecycleCounts()).toEqual(after);
    });

    it("RB-ALREADY-HOOKB: finalize after a successful Hook A is idempotent (ALREADY_TERMINAL)", async () => {
      const seeded = await seedLifecycle("RB-ALREADY-HOOKB");
      const lifecycleId = await mapOpenLifecycle(
        { kind: "EVALUATION", challengeId: seeded.challengeId },
        seeded.tradingAccountId,
      );
      const claimed = await claimChallenge(seeded);
      const terminal = await lifecycleState(lifecycleId);
      const before = await lifecycleCounts();
      await new FinalizeChallengeTerminalBreach(persistence).execute(
        flatProof(seeded, claimed.breach.riskBreachId),
      );
      expect(await lifecycleState(lifecycleId)).toEqual(terminal);
      expect(await lifecycleCounts()).toEqual(before);
    });

    it("RB-ALREADY: a lifecycle already PERMANENTLY_CLOSED keeps its reasons and the claim still succeeds", async () => {
      const seeded = await seedLifecycle("RB-ALREADY");
      const lifecycleId = await mapOpenLifecycle(
        { kind: "EVALUATION", challengeId: seeded.challengeId },
        seeded.tradingAccountId,
      );
      await testDatabase.client.query(
        `UPDATE account_lifecycles
            SET state='PERMANENTLY_CLOSED', terminal_effective_at=$2::timestamptz,
                terminal_reasons=ARRAY['UNPAID_EXPIRY']::text[], version=version+1
          WHERE id=$1`,
        [lifecycleId, STARTED_AT],
      );
      const before = await lifecycleState(lifecycleId);
      const intentsBefore = await lifecycleCounts();
      const claimed = await claimChallenge(seeded);
      expect(claimed.claimed).toBe(true);
      expect(await lifecycleState(lifecycleId)).toEqual(before);
      expect(before).toMatchObject({ terminal_reasons: ["UNPAID_EXPIRY"] });
      expect(await lifecycleCounts()).toEqual(intentsBefore);
    });

    it("RB-COMP: the competition risk path never reaches the lifecycle helper", () => {
      const source = readFileSync(
        fileURLToPath(new URL("./drizzle-competition-risk-persistence.ts", import.meta.url)),
        "utf8",
      );
      expect(source).not.toMatch(/lifecycle-risk-termination|terminateLifecycleForRiskBreach/u);
      expect(source).not.toMatch(/account_lifecycle|account_liquidation/u);
    });
  });
  describe("one-step funded risk persistence", () => {
    async function seedFunded(size = 100000) {
      await seedVerifiedCalendarFixture(testDatabase);
      const challenge = await seedLifecycle("FUNDED-SOURCE");
      const accountId = randomUUID(),
        fundedId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO funded_accounts (id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,current_funded_size,status,created_at,updated_at) VALUES ($1,$2,$3,$4,910001,'UNIVERSAL',${size},${size},'ACTIVE',$5,$5)`,
        [fundedId, USER_ID, challenge.challengeId, `FUNDED-${fundedId}`, STARTED_AT],
      );
      await testDatabase.client.query(
        `INSERT INTO trading_accounts (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version) VALUES ($1,$2,$3,'FUNDED','USD',${size},${size},${size},0,0,0,'ACTIVE',$4::jsonb,1,$5,$5,0)`,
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
        `INSERT INTO drawdown_states (trading_account_id,drawdown_type,reference_balance,current_floor,rule_percent,updated_at,version) VALUES ($1,'STATIC',${size},${(size * 98) / 100},2,$2,0)`,
        [accountId, STARTED_AT],
      );
      return {
        accountId,
        fundedId,
        persistence: new DrizzleFundedStaticRiskPersistence(testDatabase.client),
      };
    }
    function fundedClaim(accountId: string) {
      return {
        riskBreachId: randomUUID(),
        tradingAccountId: accountId,
        lifecycleVersion: 0n,
        ruleSnapshotVersion: 1,
        observedEquity: "98000",
        staticFloor: "98000",
        previousEquity: "110000",
        evaluationTimestamp: DETECTED_AT,
        quoteTimestamp: DETECTED_AT,
      };
    }
    it("retains historical daily snapshots without creating new funded daily state", async () => {
      const seeded = await seedFunded();
      const before = await testDatabase.client.query(
        "SELECT rule_snapshot FROM trading_accounts WHERE id=$1",
        [seeded.accountId],
      );
      await seeded.persistence.claim(fundedClaim(seeded.accountId));
      expect(
        (
          await testDatabase.client.query(
            "SELECT id FROM daily_risk_states WHERE trading_account_id=$1",
            [seeded.accountId],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await testDatabase.client.query(
            "SELECT rule_snapshot FROM trading_accounts WHERE id=$1",
            [seeded.accountId],
          )
        ).rows,
      ).toEqual(before.rows);
    });
    it.each([
      { staticFloor: "107800" },
      { ruleSnapshotVersion: 2 },
      { observedEquity: "98000.00000001" },
    ])("rejects conflicting static evidence %j without changing durable state", async (changed) => {
      const seeded = await seedFunded();
      await expect(
        seeded.persistence.claim({ ...fundedClaim(seeded.accountId), ...changed }),
      ).rejects.toThrow("FUNDED_BREACH_EVIDENCE_INVALID");
      expect(
        (
          await testDatabase.client.query(
            "SELECT id FROM risk_breaches WHERE trading_account_id=$1",
            [seeded.accountId],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await testDatabase.client.query("SELECT status FROM trading_accounts WHERE id=$1", [
            seeded.accountId,
          ])
        ).rows,
      ).toEqual([{ status: "ACTIVE" }]);
    });
    it.each([
      "reference_balance=110000",
      "current_floor=107800",
      "rule_percent=3",
      "drawdown_type='TRAILING_BALANCE',highest_balance=100000,reference_balance=NULL",
    ])("rejects mutable static state that contradicts original principal: %s", async (changed) => {
      const seeded = await seedFunded();
      await expect(
        testDatabase.client.query(
          `UPDATE drawdown_states SET ${changed} WHERE trading_account_id=$1`,
          [seeded.accountId],
        ),
      ).rejects.toThrow("Funded maximum loss floor is permanently original principal * 0.98");
      expect(
        (
          await testDatabase.client.query(
            "SELECT reference_balance::text,current_floor::text,rule_percent::text,drawdown_type FROM drawdown_states WHERE trading_account_id=$1",
            [seeded.accountId],
          )
        ).rows,
      ).toEqual([
        {
          reference_balance: "100000.00000000",
          current_floor: "98000.00000000",
          rule_percent: "2.00000000",
          drawdown_type: "STATIC",
        },
      ]);
    });
    it("rejects a retired funded daily claim even if an untyped caller submits it", async () => {
      const seeded = await seedFunded();
      const input = fundedClaim(seeded.accountId);
      Reflect.set(input, "ruleType", "FUNDED_DAILY_LOSS");
      await expect(seeded.persistence.claim(input)).rejects.toThrow(
        "FUNDED_BREACH_EVIDENCE_INVALID",
      );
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
        "FUNDED_LIQUIDATION_STATE_CONFLICT",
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
    it.each(["98000", "97999.99999999"] as const)(
      "claims static equity %s concurrently once and finalizes after flat-state verification",
      async (floor) => {
        const seeded = await seedFunded();
        const ruleType = "FUNDED_STATIC_MAX_LOSS" as const;
        const input = {
          riskBreachId: randomUUID(),
          tradingAccountId: seeded.accountId,
          lifecycleVersion: 0n,
          ruleSnapshotVersion: 1,
          ruleType,
          observedEquity: floor,
          staticFloor: "98000",
          previousEquity: "110000",
          evaluationTimestamp: DETECTED_AT,
          quoteTimestamp: DETECTED_AT,
        };
        await expect(
          seeded.persistence.claim({
            ...input,
            observedEquity: "98000.00000001",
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
        await expect(seeded.persistence.finalize(proof)).rejects.toThrow(
          "FUNDED_LIQUIDATION_STATE_CONFLICT",
        );
        // Simulate the durable flat mark-to-market update after recovery has verified
        // zero positions/orders; no cashflow or historical evidence is rewritten.
        await testDatabase.client.query(
          "UPDATE trading_accounts SET equity_snapshot=balance WHERE id=$1",
          [seeded.accountId],
        );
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

    // PV-ROLLING-MODEL-002 Phase 4 (U4): funded static claim, lifecycle wiring and V23.
    function fundedProof(riskBreachId: string, accountId: string) {
      return {
        kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" as const,
        riskBreachId,
        tradingAccountId: accountId,
        liquidationOperationId: `breach-liquidation:${riskBreachId}`,
        finalBalance: "100000",
        finalEquity: "100000",
        finalizedAt: FINALIZED_AT,
      };
    }

    it("RB-FUND-INERT: an unmapped funded account claims and finalizes with no lifecycle rows", async () => {
      const seeded = await seedFunded();
      const breach = await seeded.persistence.claim(fundedClaim(seeded.accountId));
      expect(await lifecycleCounts()).toEqual(NO_LIFECYCLE_ROWS);
      await testDatabase.client.query(
        "UPDATE trading_accounts SET equity_snapshot=balance WHERE id=$1",
        [seeded.accountId],
      );
      await seeded.persistence.finalize(fundedProof(breach.riskBreachId, seeded.accountId));
      expect(await lifecycleCounts()).toEqual(NO_LIFECYCLE_ROWS);
    });

    it("RB-FUND: a mapped funded lifecycle is terminated in the claim transaction; replay and finalize add nothing", async () => {
      const seeded = await seedFunded();
      const lifecycleId = await mapOpenLifecycle(
        { kind: "FUNDED", fundedId: seeded.fundedId },
        seeded.accountId,
      );
      const input = fundedClaim(seeded.accountId);
      const breach = await seeded.persistence.claim(input);
      const lifecycle = await lifecycleState(lifecycleId);
      expect(lifecycle).toMatchObject({
        state: "PERMANENTLY_CLOSED",
        terminal_reasons: ["RISK_BREACH"],
      });
      const intents = await intentRows(lifecycleId);
      expect(intents).toHaveLength(1);
      expect(intents[0]).toMatchObject({ cause: "ACCOUNT_TERMINATION", state: "REQUIRED" });
      const claimTx = await breachXmin(seeded.accountId);
      expectSameClaimTransaction(claimTx, lifecycle.xmin, intents[0]!.xmin);

      const before = await lifecycleCounts();
      expect(await seeded.persistence.claim({ ...input, riskBreachId: randomUUID() })).toEqual(
        breach,
      );
      expect(await lifecycleCounts()).toEqual(before);

      await testDatabase.client.query(
        "UPDATE trading_accounts SET equity_snapshot=balance WHERE id=$1",
        [seeded.accountId],
      );
      await seeded.persistence.finalize(fundedProof(breach.riskBreachId, seeded.accountId));
      expect(await lifecycleState(lifecycleId)).toEqual(lifecycle);
      expect(await lifecycleCounts()).toEqual(before);
    });

    it("RB-FUND-FAILSOFT: a failing lifecycle write leaves the funded claim committed; finalize terminates it", async () => {
      const seeded = await seedFunded();
      const lifecycleId = await mapOpenLifecycle(
        { kind: "FUNDED", fundedId: seeded.fundedId },
        seeded.accountId,
      );
      await testDatabase.client.query(
        `CREATE FUNCTION rb_test_refuse_intent() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'RB_TEST_INTENT_REFUSED'; END $$`,
        [],
      );
      await testDatabase.client.query(
        `CREATE TRIGGER rb_test_refuse_intent BEFORE INSERT ON account_liquidation_intents
           FOR EACH ROW EXECUTE FUNCTION rb_test_refuse_intent()`,
        [],
      );
      let breach;
      try {
        breach = await seeded.persistence.claim(fundedClaim(seeded.accountId));
        expect(breach).toMatchObject({ status: "PROCESSING" });
        expect(await lifecycleState(lifecycleId)).toMatchObject({
          state: "OPEN",
          terminal_reasons: null,
        });
        expect(await intentRows(lifecycleId)).toEqual([]);
      } finally {
        await testDatabase.client.query(
          "DROP TRIGGER rb_test_refuse_intent ON account_liquidation_intents",
          [],
        );
        await testDatabase.client.query("DROP FUNCTION rb_test_refuse_intent()", []);
      }
      await testDatabase.client.query(
        "UPDATE trading_accounts SET equity_snapshot=balance WHERE id=$1",
        [seeded.accountId],
      );
      await seeded.persistence.finalize(fundedProof(breach.riskBreachId, seeded.accountId));
      expect(await lifecycleState(lifecycleId)).toMatchObject({
        state: "PERMANENTLY_CLOSED",
        terminal_reasons: ["RISK_BREACH"],
      });
      expect(await intentRows(lifecycleId)).toHaveLength(1);
    });

    it("V23-a: funded $100,000 claims at equity exactly 98,000 and not above it; the floor never moves", async () => {
      const seeded = await seedFunded();
      await expect(
        seeded.persistence.claim({
          ...fundedClaim(seeded.accountId),
          observedEquity: "98000.00000001",
        }),
      ).rejects.toThrow("FUNDED_BREACH_EVIDENCE_INVALID");
      expect(await lifecycleCounts()).toEqual(NO_LIFECYCLE_ROWS);
      const claimed = await seeded.persistence.claim(fundedClaim(seeded.accountId));
      expect(claimed).toMatchObject({ status: "PROCESSING", ruleType: "FUNDED_STATIC_MAX_LOSS" });
      const floor = await testDatabase.client.query<{ current_floor: string }>(
        "SELECT current_floor::text FROM drawdown_states WHERE trading_account_id=$1",
        [seeded.accountId],
      );
      expect(floor.rows[0]?.current_floor).toBe("98000.00000000");
    });

    it.each([
      [5000, "4900"],
      [10000, "9800"],
      [25000, "24500"],
      [50000, "49000"],
      [100000, "98000"],
      [200000, "196000"],
    ] as const)(
      "V23-b: funded $%i static floor is %s; equality claims and 1e-8 above does not",
      async (size, floor) => {
        const seeded = await seedFunded(size);
        const claim = { ...fundedClaim(seeded.accountId), staticFloor: floor };
        await expect(
          seeded.persistence.claim({
            ...claim,
            observedEquity: `${floor}.00000001`,
          }),
        ).rejects.toThrow("FUNDED_BREACH_EVIDENCE_INVALID");
        expect(await seeded.persistence.claim({ ...claim, observedEquity: floor })).toMatchObject({
          status: "PROCESSING",
        });
      },
    );

    it("V23-c: a settled loss to exactly the floor yields one funded claim and one ACCOUNT_TERMINATION intent, concurrent claims included", async () => {
      const seeded = await seedFunded();
      const lifecycleId = await mapOpenLifecycle(
        { kind: "FUNDED", fundedId: seeded.fundedId },
        seeded.accountId,
      );
      const positionId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
        [positionId, seeded.accountId, STARTED_AT],
      );
      await testDatabase.client.query(
        `INSERT INTO trade_executions (id,trading_account_id,position_id,execution_type,symbol,side,volume,spread_markup_points,slippage_points,execution_price,commission,swap,executed_at,created_at,required_margin) VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,0,0,1.1,2,0,$4,$4,1000)`,
        [randomUUID(), seeded.accountId, positionId, STARTED_AT],
      );
      const closes = new PostgresPositionClosePersistence(
        testDatabase.client,
        new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
          brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
        }),
      );
      // 100000 - 1997 gross - 2 open commission - 1 close commission = 98000 exactly.
      const settled = await closes.close({
        accountId: seeded.accountId,
        positionId,
        clientCommandId: `v23c:${positionId}`,
        executionId: randomUUID(),
        volume: "1",
        grossRealizedPnl: "-1997",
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
        providerTimestamp: DETECTED_AT,
        executedAt: DETECTED_AT,
        reason: "MANUAL",
      });
      expect(settled.balance).toBe("98000.00000000");
      const input = {
        ...fundedClaim(seeded.accountId),
        lifecycleVersion: BigInt(
          (
            await testDatabase.client.query<{ version: string }>(
              "SELECT version::text FROM trading_accounts WHERE id=$1",
              [seeded.accountId],
            )
          ).rows[0]!.version,
        ),
      };
      const [first, second] = await Promise.all([
        seeded.persistence.claim(input),
        seeded.persistence.claim({ ...input, riskBreachId: randomUUID() }),
      ]);
      expect(first).toEqual(second);
      expect(
        (
          await testDatabase.client.query<{ n: number }>(
            "SELECT COUNT(*)::int AS n FROM risk_breaches WHERE trading_account_id=$1",
            [seeded.accountId],
          )
        ).rows[0]?.n,
      ).toBe(1);
      const intents = await intentRows(lifecycleId);
      expect(intents).toHaveLength(1);
      expect(intents[0]).toMatchObject({ cause: "ACCOUNT_TERMINATION" });
      expect(await lifecycleState(lifecycleId)).toMatchObject({
        state: "PERMANENTLY_CLOSED",
        terminal_reasons: ["RISK_BREACH"],
      });
    });
  });
});
