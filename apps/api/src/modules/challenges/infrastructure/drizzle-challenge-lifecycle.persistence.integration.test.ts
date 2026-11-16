import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { flattenAdminEvidence } from "../application/admin-evidence-flatten.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { loadApiConfig } from "@propfirm/config/server";
import type { ChallengeOrderId, UserId } from "@propfirm/contracts/ids";
import { insertAccountRiskHold, withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
} from "@propfirm/database/test-utils";
import type { IsolatedTestDatabase } from "@propfirm/database/test-utils";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ApplyAuthorizedChallengeResetUseCase,
  CreateChallengeUseCase,
  ExpireChallengeAttemptUseCase,
  RequestChallengeCompletionReviewUseCase,
  RequestPhaseReviewUseCase,
  SubmitChallengeReviewUseCase,
} from "../application/index.js";
import type {
  AuthorizedChallengeCreationSpec,
  BrokerTradingDayPort,
  ChallengeActivationTransaction,
  ChallengeRiskBootstrapInput,
  ChallengeRiskBootstrapPort,
  IdGenerator,
} from "../application/index.js";
import type { ChallengeType } from "../domain/index.js";
import {
  databaseTransactionForChallengeActivation,
  DrizzleChallengeLifecyclePersistence,
} from "./drizzle-challenge-lifecycle.persistence.js";
import { DrizzleChallengeReviewQueryPersistence } from "./drizzle-challenge-review-query.persistence.js";
import { ProfileNameCodec } from "../../users/application/profile-name.js";
import { DrizzleChallengeRiskBootstrap } from "./drizzle-challenge-risk-bootstrap.js";

const USER_ID = "40000000-0000-4000-8000-000000000001";
const ADMIN_ID = "40000000-0000-4000-8000-000000000002";
const ACCOUNT_SIZE = "10000.00000000";
const STARTED_AT = new Date("2026-08-30T10:00:00.000Z");
const DEADLINE_AT = new Date("2026-09-29T10:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

interface CountRow extends Record<string, unknown> {
  readonly attempts: number;
  readonly challenges: number;
  readonly phases: number;
  readonly profit_aggregates: number;
  readonly scalping_aggregates: number;
  readonly trading_accounts: number;
}

interface LifecycleDatabaseRow extends Record<string, unknown> {
  readonly account_status: string;
  readonly attempt_id: string;
  readonly attempt_number: number;
  readonly attempt_status: string;
  readonly balance: string;
  readonly base_public_number: string;
  readonly challenge_id: string;
  readonly challenge_status: string;
  readonly currency: string;
  readonly deadline_at: Date | null;
  readonly equity_snapshot: string;
  readonly floating_pnl_snapshot: string;
  readonly phase_id: string;
  readonly phase_number: number;
  readonly phase_status: string;
  readonly public_account_id: string;
  readonly realized_pnl_snapshot: string;
  readonly starting_balance: string;
  readonly started_at: Date | null;
  readonly trading_account_id: string;
  readonly trading_public_account_id: string;
  readonly used_margin_snapshot: string;
  readonly user_id: string;
}

interface BootstrapObservation {
  readonly accountStatus: string;
  readonly attemptStatus: string;
  readonly dailyProfitRows: number;
  readonly profitAggregateRows: number;
  readonly scalpingAggregateRows: number;
}

class MutableClock implements Clock {
  constructor(private instant: Date) {}

  now(): Date {
    return new Date(this.instant);
  }

  set(instant: Date): void {
    this.instant = instant;
  }
}

class RandomIdGenerator implements IdGenerator {
  generate(): string {
    return randomUUID();
  }
}

class StaticBrokerTradingDay implements BrokerTradingDayPort {
  forInstant(): Promise<string> {
    return Promise.resolve("2026-08-30");
  }
}

class TwoPartyBarrier {
  private arrivals = 0;
  private readonly ready: Promise<void>;
  private release!: () => void;

  constructor() {
    this.ready = new Promise<void>((resolve) => {
      this.release = resolve;
    });
  }

  async arrive(): Promise<void> {
    this.arrivals += 1;
    if (this.arrivals === 2) this.release();
    await this.ready;
  }
}

class BarrierBrokerTradingDay implements BrokerTradingDayPort {
  constructor(private readonly barrier: TwoPartyBarrier) {}

  async forInstant(): Promise<string> {
    await this.barrier.arrive();
    return "2026-08-30";
  }
}

class RecordingBootstrap implements ChallengeRiskBootstrapPort {
  readonly inputs: ChallengeRiskBootstrapInput[] = [];
  readonly observations: BootstrapObservation[] = [];

  constructor(private readonly failureMessage?: string) {}

  async bootstrap(
    context: ChallengeActivationTransaction,
    input: ChallengeRiskBootstrapInput,
  ): Promise<void> {
    const transaction = databaseTransactionForChallengeActivation(context);
    const observation = await transaction.query<
      {
        account_status: string;
        attempt_status: string;
        daily_profit_rows: number;
        profit_aggregate_rows: number;
        scalping_aggregate_rows: number;
      } & Record<string, unknown>
    >(
      `SELECT t.status AS account_status,
              a.status AS attempt_status,
              (SELECT COUNT(*)::int FROM challenge_profit_aggregates p
                WHERE p.challenge_phase_attempt_id = a.id) AS profit_aggregate_rows,
              (SELECT COUNT(*)::int FROM challenge_scalping_aggregates s
                WHERE s.challenge_phase_attempt_id = a.id) AS scalping_aggregate_rows,
              (SELECT COUNT(*)::int FROM challenge_daily_profit d
                WHERE d.challenge_phase_attempt_id = a.id) AS daily_profit_rows
         FROM challenge_phase_attempts a
         JOIN trading_accounts t ON t.id = a.trading_account_id
        WHERE a.id = $1`,
      [input.attemptId],
    );
    const row = observation.rows[0];
    if (row === undefined) throw new Error("Bootstrap lifecycle state is missing");

    this.inputs.push(input);
    this.observations.push({
      accountStatus: row.account_status,
      attemptStatus: row.attempt_status,
      dailyProfitRows: row.daily_profit_rows,
      profitAggregateRows: row.profit_aggregate_rows,
      scalpingAggregateRows: row.scalping_aggregate_rows,
    });

    if (this.failureMessage !== undefined) throw new Error(this.failureMessage);
  }
}

function asId<Id extends string>(value: string): Id {
  return value as Id;
}

describe("Drizzle Challenge lifecycle persistence against PostgreSQL", () => {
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
       VALUES ($1, 140001, 'day14-lifecycle@example.test', 'Day14-Lifecycle@example.test',
               'ACTIVE', $2, $2)`,
      [USER_ID, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id, email_normalized, email_original, display_name, role, status, created_at, updated_at)
       VALUES ($1, 'day14-admin@example.test', 'Day14-Admin@example.test', 'Day 14 Admin',
               'SUPER_ADMIN', 'ACTIVE', $2, $2)`,
      [ADMIN_ID, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace, next_value, updated_at)
       VALUES ('CHALLENGE_1S', 421, $1)
       ON CONFLICT (namespace) DO UPDATE
       SET next_value = EXCLUDED.next_value, updated_at = EXCLUDED.updated_at`,
      [STARTED_AT],
    );
  });

  afterEach(async () => {
    // Every committed production provisioning/replacement uses the same anchor policy.
    const incomplete = await testDatabase.client.query(
      `SELECT account.id FROM trading_accounts account
        WHERE NOT public.trading_balance_history_complete(account.id)
           OR NOT EXISTS (SELECT 1 FROM balance_mutations anchor
                           WHERE anchor.trading_account_id=account.id
                             AND anchor.source_type='INITIAL_ACCOUNT'
                             AND anchor.balance_version=0 AND anchor.before_balance=0
                             AND anchor.source_event_id=account.id)`,
      [],
    );
    expect(incomplete.rows).toEqual([]);
    await resetDatabaseTables(testDatabase);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  async function seedCompletedOrder(
    challengeType: ChallengeType,
    label: string,
    // `null` omits the consistency limit from the purchased snapshot (there is no default %).
    consistencyPercent: string | null = "35.00000000",
  ): Promise<AuthorizedChallengeCreationSpec> {
    const productId = randomUUID();
    const orderId = randomUUID();
    const ruleSnapshot = {
      challengeType,
      accountSize: ACCOUNT_SIZE,
      dailyLossPercent: "2.00000000",
      maxDrawdownPercent: "4.00000000",
      ...(consistencyPercent === null ? {} : { consistencyPercent }),
      // There is no built-in default target: the purchased snapshot supplies it (fail closed).
      phases: [{ phaseNumber: 1, profitTargetPercent: "15.00000000" }],
      productVersion: 1,
      ruleSnapshotVersion: 1,
    };
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status,
          created_at, updated_at)
       VALUES ($1, 1, $2, $3, '100.00000000', 'USD', 'ACTIVE', $4, $4)`,
      [productId, challengeType, ACCOUNT_SIZE, STARTED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: productId,
      productSnapshot: ruleSnapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: STARTED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
          final_amount, currency, code_application_type, status, created_at, updated_at,
          completed_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, '100.00000000', '100.00000000', 'USD',
               'NONE', 'COMPLETED', $7, $7, $7)`,
      [
        orderId,
        `PF-D14-${label}`,
        checkoutId,
        USER_ID,
        productId,
        JSON.stringify(ruleSnapshot),
        STARTED_AT,
      ],
    );
    return {
      orderId: asId<ChallengeOrderId>(orderId),
      orderStatus: "COMPLETED",
      userId: asId<UserId>(USER_ID),
      challengeType,
      accountSize: ACCOUNT_SIZE,
      productVersion: 1,
      ruleSnapshot,
      ruleSnapshotVersion: 1,
    };
  }

  function createUseCase(
    bootstrap: ChallengeRiskBootstrapPort,
    brokerTradingDay: BrokerTradingDayPort = new StaticBrokerTradingDay(),
    persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client),
    clock: Clock = new MutableClock(STARTED_AT),
  ): CreateChallengeUseCase {
    return new CreateChallengeUseCase(
      persistence,
      bootstrap,
      brokerTradingDay,
      clock,
      new RandomIdGenerator(),
    );
  }

  async function lineageCounts(orderId: string): Promise<CountRow> {
    const result = await testDatabase.client.query<CountRow>(
      `SELECT
         (SELECT COUNT(*)::int FROM challenges c WHERE c.challenge_order_id = $1) AS challenges,
         (SELECT COUNT(*)::int FROM challenge_phases p JOIN challenges c ON c.id = p.challenge_id
           WHERE c.challenge_order_id = $1) AS phases,
         (SELECT COUNT(*)::int FROM challenge_phase_attempts a
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id = p.challenge_id
           WHERE c.challenge_order_id = $1) AS attempts,
         (SELECT COUNT(*)::int FROM trading_accounts t
           JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id = p.challenge_id
           WHERE c.challenge_order_id = $1) AS trading_accounts,
         (SELECT COUNT(*)::int FROM challenge_profit_aggregates g
           JOIN challenge_phase_attempts a ON a.id = g.challenge_phase_attempt_id
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id = p.challenge_id
           WHERE c.challenge_order_id = $1) AS profit_aggregates,
         (SELECT COUNT(*)::int FROM challenge_scalping_aggregates g
           JOIN challenge_phase_attempts a ON a.id = g.challenge_phase_attempt_id
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id = p.challenge_id
           WHERE c.challenge_order_id = $1) AS scalping_aggregates`,
      [orderId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("Lineage counts are missing");
    return row;
  }

  async function lifecycleRows(challengeId: string): Promise<LifecycleDatabaseRow[]> {
    const result = await testDatabase.client.query<LifecycleDatabaseRow>(
      `SELECT c.id AS challenge_id,
              c.status AS challenge_status,
              p.id AS phase_id,
              p.phase_number,
              p.status AS phase_status,
              a.id AS attempt_id,
              a.attempt_number,
              a.base_public_number,
              a.public_account_id,
              a.started_at,
              a.deadline_at,
              a.status AS attempt_status,
              t.id AS trading_account_id,
              t.user_id,
              t.public_account_id AS trading_public_account_id,
              t.currency,
              t.starting_balance,
              t.balance,
              t.equity_snapshot,
              t.floating_pnl_snapshot,
              t.realized_pnl_snapshot,
              t.used_margin_snapshot,
              t.status AS account_status
         FROM challenges c
         JOIN challenge_phases p ON p.challenge_id = c.id
         JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
         JOIN trading_accounts t ON t.id = a.trading_account_id
        WHERE c.id = $1
        ORDER BY p.phase_number, a.attempt_number`,
      [challengeId],
    );
    return result.rows;
  }

  async function setFirstClosedTradeClock(attemptId: string): Promise<void> {
    await testDatabase.client.query(
      `UPDATE challenge_phase_attempts
          SET started_at = $2, deadline_at = $3, version = version + 1
        WHERE id = $1 AND status = 'ACTIVE' AND started_at IS NULL`,
      [attemptId, STARTED_AT, DEADLINE_AT],
    );
  }

  async function outboxTypes(challengeId: string): Promise<string[]> {
    const result = await testDatabase.client.query<
      { event_type: string } & Record<string, unknown>
    >(
      `SELECT event_type FROM outbox_messages
        WHERE aggregate_type = 'Challenge' AND aggregate_id = $1`,
      [challengeId],
    );
    return result.rows.map((row) => row.event_type).sort();
  }

  async function riskState(tradingAccountId: string) {
    const result = await testDatabase.client.query<
      {
        broker_trading_day: string;
        captured_at: Date;
        current_floor: string;
        daily_floor: string;
        daily_reference: string;
        drawdown_type: string;
        highest_balance: string;
        reference_balance: string;
        reference_equity: string;
        reference_source: string;
        rule_percent: string;
        rule_snapshot_version: number;
        version: string;
      } & Record<string, unknown>
    >(
      `SELECT d.broker_trading_day::text AS broker_trading_day, d.reference_balance,
              d.reference_equity, d.daily_reference, d.daily_floor, d.reference_source,
              d.captured_at, d.rule_snapshot_version, w.drawdown_type, w.highest_balance,
              w.current_floor, w.rule_percent, w.version
         FROM daily_risk_states d
         JOIN drawdown_states w ON w.trading_account_id = d.trading_account_id
        WHERE d.trading_account_id = $1`,
      [tradingAccountId],
    );
    return result.rows;
  }

  function expectInitialRiskState(
    rows: Awaited<ReturnType<typeof riskState>>,
    capturedAt: Date = STARTED_AT,
  ): void {
    expect(rows).toEqual([
      {
        broker_trading_day: "2026-08-30",
        reference_balance: ACCOUNT_SIZE,
        reference_equity: ACCOUNT_SIZE,
        daily_reference: ACCOUNT_SIZE,
        daily_floor: "9800.00000000",
        reference_source: "STARTING_BALANCE",
        captured_at: capturedAt,
        rule_snapshot_version: 1,
        drawdown_type: "TRAILING_BALANCE",
        highest_balance: ACCOUNT_SIZE,
        current_floor: "9600.00000000",
        rule_percent: "4.00000000",
        version: "0",
      },
    ]);
  }

  it("bootstraps exact Day-1 daily and trailing state during initial activation", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "DAY15-BOOTSTRAP");
    const result = await createUseCase(new DrizzleChallengeRiskBootstrap()).execute(spec);

    expectInitialRiskState(await riskState(result.tradingAccountId));
  });

  it("rolls back lifecycle activation when the concrete bootstrap snapshot is invalid", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "DAY15-INVALID-BOOTSTRAP");
    const invalid = {
      ...spec,
      // Complete phase target, missing daily loss: the failure must come from the bootstrap.
      ruleSnapshot: {
        maxDrawdownPercent: "4.00000000",
        phases: [{ phaseNumber: 1, profitTargetPercent: "15.00000000" }],
      },
    };

    await expect(
      createUseCase(new DrizzleChallengeRiskBootstrap()).execute(invalid),
    ).rejects.toThrow("dailyLossPercent is required");
    expect(await lineageCounts(spec.orderId)).toEqual({
      challenges: 0,
      phases: 0,
      attempts: 0,
      trading_accounts: 0,
      profit_aggregates: 0,
      scalping_aggregates: 0,
    });
  });

  it("bootstraps exact fresh risk state during authorized FAILED reset activation", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "DAY15-RESET");
    const bootstrap = new DrizzleChallengeRiskBootstrap();
    const created = await createUseCase(bootstrap).execute(spec);
    const persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    await new RequestPhaseReviewUseCase(persistence, new MutableClock(STARTED_AT)).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: false },
    });
    await new SubmitChallengeReviewUseCase(
      persistence,
      new MutableClock(STARTED_AT),
      new RandomIdGenerator(),
    ).execute({
      attemptId: created.attemptId,
      adminId: ADMIN_ID,
      decision: "REJECT",
      reason: "Day 15 reset setup",
      idempotencyKey: "day15-reset-reject",
    });
    const resetAt = new Date("2026-08-31T10:00:00.000Z");
    const reset = await new ApplyAuthorizedChallengeResetUseCase(
      persistence,
      bootstrap,
      new StaticBrokerTradingDay(),
      new MutableClock(resetAt),
      new RandomIdGenerator(),
    ).execute({
      failedAttemptId: created.attemptId,
      authorizationId: "day15-reset-authorization",
    });

    expectInitialRiskState(await riskState(reset.tradingAccountId), resetAt);
  });

  it("creates and activates exactly one Phase 1 lineage with bootstrap state and outbox", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "CREATE");
    const bootstrap = new RecordingBootstrap();
    const result = await createUseCase(bootstrap).execute(spec);

    expect(await lineageCounts(spec.orderId)).toEqual({
      challenges: 1,
      phases: 1,
      attempts: 1,
      trading_accounts: 1,
      profit_aggregates: 1,
      scalping_aggregates: 1,
    });
    expect(await lifecycleRows(result.challengeId)).toEqual([
      expect.objectContaining({
        challenge_status: "ACTIVE",
        phase_number: 1,
        phase_status: "ACTIVE",
        attempt_number: 1,
        attempt_status: "ACTIVE",
        account_status: "ACTIVE",
        user_id: USER_ID,
        public_account_id: "1S000421",
        trading_public_account_id: "1S000421",
        currency: "USD",
        starting_balance: ACCOUNT_SIZE,
        balance: ACCOUNT_SIZE,
        equity_snapshot: ACCOUNT_SIZE,
        floating_pnl_snapshot: "0.00000000",
        realized_pnl_snapshot: "0.00000000",
        used_margin_snapshot: "0.00000000",
      }),
    ]);
    expect(bootstrap.inputs).toHaveLength(1);
    expect(bootstrap.observations).toEqual([
      {
        accountStatus: "PENDING",
        attemptStatus: "PENDING",
        dailyProfitRows: 0,
        profitAggregateRows: 1,
        scalpingAggregateRows: 1,
      },
    ]);
    expect(await outboxTypes(result.challengeId)).toEqual([
      "ChallengeCreated",
      "ChallengePhaseActivated",
    ]);
  });

  it("rolls back every pending lifecycle row when transaction-bound bootstrap fails", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "ROLLBACK");
    const bootstrap = new RecordingBootstrap("forced bootstrap failure");

    await expect(createUseCase(bootstrap).execute(spec)).rejects.toThrow(
      "forced bootstrap failure",
    );
    expect(bootstrap.observations).toEqual([
      {
        accountStatus: "PENDING",
        attemptStatus: "PENDING",
        dailyProfitRows: 0,
        profitAggregateRows: 1,
        scalpingAggregateRows: 1,
      },
    ]);
    expect(await lineageCounts(spec.orderId)).toEqual({
      challenges: 0,
      phases: 0,
      attempts: 0,
      trading_accounts: 0,
      profit_aggregates: 0,
      scalping_aggregates: 0,
    });
    const outbox = await testDatabase.client.query<{ count: number } & Record<string, unknown>>(
      `SELECT COUNT(*)::int AS count FROM outbox_messages
        WHERE event_type IN ('ChallengeCreated', 'ChallengePhaseActivated')`,
      [],
    );
    const counter = await testDatabase.client.query<
      { next_value: string } & Record<string, unknown>
    >("SELECT next_value FROM display_id_counters WHERE namespace = 'CHALLENGE_1S'", []);
    expect(outbox.rows[0]?.count).toBe(0);
    expect(counter.rows[0]?.next_value).toBe("421");
  });

  it("replays creation without allocating another lineage or lifecycle event", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "REPLAY");
    const bootstrap = new RecordingBootstrap();
    const create = createUseCase(bootstrap);
    const first = await create.execute(spec);
    const replay = await create.execute(spec);

    expect(replay.challengeId).toBe(first.challengeId);
    expect(replay.attemptId).toBe(first.attemptId);
    expect(await lineageCounts(spec.orderId)).toEqual({
      challenges: 1,
      phases: 1,
      attempts: 1,
      trading_accounts: 1,
      profit_aggregates: 1,
      scalping_aggregates: 1,
    });
    expect(bootstrap.inputs).toHaveLength(1);
    expect(await outboxTypes(first.challengeId)).toEqual([
      "ChallengeCreated",
      "ChallengePhaseActivated",
    ]);
    const counter = await testDatabase.client.query<
      { next_value: string } & Record<string, unknown>
    >("SELECT next_value FROM display_id_counters WHERE namespace = 'CHALLENGE_1S'", []);
    expect(counter.rows[0]?.next_value).toBe("422");
  });

  it("serializes concurrent creation through PostgreSQL into one lineage", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "CONCURRENT-CREATE");
    const barrier = new TwoPartyBarrier();
    const firstBootstrap = new RecordingBootstrap();
    const secondBootstrap = new RecordingBootstrap();
    const operations = await Promise.allSettled([
      createUseCase(firstBootstrap, new BarrierBrokerTradingDay(barrier)).execute(spec),
      createUseCase(secondBootstrap, new BarrierBrokerTradingDay(barrier)).execute(spec),
    ]);

    expect(operations.every((operation) => operation.status === "fulfilled")).toBe(true);
    const fulfilled = operations.flatMap((operation) =>
      operation.status === "fulfilled" ? [operation.value] : [],
    );
    expect(new Set(fulfilled.map((result) => result.challengeId)).size).toBe(1);
    expect(await lineageCounts(spec.orderId)).toEqual({
      challenges: 1,
      phases: 1,
      attempts: 1,
      trading_accounts: 1,
      profit_aggregates: 1,
      scalping_aggregates: 1,
    });
    expect(firstBootstrap.inputs.length + secondBootstrap.inputs.length).toBe(1);
    expect(await outboxTypes(fulfilled[0]?.challengeId ?? "")).toEqual([
      "ChallengeCreated",
      "ChallengePhaseActivated",
    ]);
  });

  it("atomically captures review evidence, locks the lifecycle, and preserves replay evidence", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "REQUEST-REVIEW");
    const result = await createUseCase(new RecordingBootstrap()).execute(spec);
    const request = new RequestPhaseReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(STARTED_AT),
    );
    const snapshot = { eligible: true, totalNetProfit: "1500.00000000" };

    await request.execute({ attemptId: result.attemptId, eligibilitySnapshot: snapshot });
    await request.execute({
      attemptId: result.attemptId,
      eligibilitySnapshot: { eligible: false },
    });

    const lifecycle = await lifecycleRows(result.challengeId);
    expect(lifecycle[0]).toEqual(
      expect.objectContaining({
        challenge_status: "PENDING_ADMIN_REVIEW",
        phase_status: "PENDING_ADMIN_REVIEW",
        attempt_status: "PENDING_ADMIN_REVIEW",
        account_status: "LOCKED",
      }),
    );
    const evidence = await testDatabase.client.query<
      { count: number; eligibility_snapshot: Record<string, unknown> } & Record<string, unknown>
    >(
      `SELECT COUNT(*) OVER ()::int AS count, eligibility_snapshot
         FROM challenge_review_requests WHERE challenge_phase_attempt_id = $1`,
      [result.attemptId],
    );
    expect(evidence.rows).toEqual([{ count: 1, eligibility_snapshot: snapshot }]);
    expect(
      (await outboxTypes(result.challengeId)).filter(
        (type) => type === "ChallengePhaseReviewRequested",
      ),
    ).toHaveLength(1);
  });

  it("durably replays identical Admin review and conflicts on changed payload", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "REVIEW-IDEMPOTENCY");
    const bootstrap = new RecordingBootstrap();
    const created = await createUseCase(bootstrap).execute(spec);
    const persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    await new RequestPhaseReviewUseCase(persistence, new MutableClock(STARTED_AT)).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: true, source: "DAY16" },
    });
    const review = new SubmitChallengeReviewUseCase(
      persistence,
      new MutableClock(STARTED_AT),
      new RandomIdGenerator(),
    );
    const command = {
      attemptId: created.attemptId,
      adminId: ADMIN_ID,
      decision: "HOLD" as const,
      reason: "Manual evidence check",
      idempotencyKey: "review-idempotency-key",
    };
    const first = await review.execute(command);
    const replay = await review.execute(command);

    expect(replay.reviewId).toBe(first.reviewId);
    expect(replay.replayed).toBe(true);
    await expect(review.execute({ ...command, reason: "Changed reason" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    const reviews = await testDatabase.client.query<
      {
        count: number;
        decision: string;
        eligibility_snapshot: Record<string, unknown>;
        reason: string;
      } & Record<string, unknown>
    >(
      `SELECT COUNT(*) OVER ()::int AS count, decision, reason, eligibility_snapshot
         FROM challenge_reviews WHERE challenge_phase_attempt_id = $1`,
      [created.attemptId],
    );
    expect(reviews.rows).toEqual([
      {
        count: 1,
        decision: "HOLD",
        reason: "Manual evidence check",
        eligibility_snapshot: { eligible: true, source: "DAY16" },
      },
    ]);
    expect(
      (await outboxTypes(created.challengeId)).filter((type) => type === "ChallengePhaseHeld"),
    ).toHaveLength(1);
  });

  it("fails closed and rolls back an approval for a phase beyond the single One-Step phase", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "BEYOND-FINAL");
    const created = await createUseCase(new RecordingBootstrap()).execute(spec);
    const persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    await new RequestPhaseReviewUseCase(persistence, new MutableClock(STARTED_AT)).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: true },
    });
    await testDatabase.client.query("UPDATE challenge_phases SET phase_number = 2 WHERE id = $1", [
      created.phaseId,
    ]);

    await expect(
      new SubmitChallengeReviewUseCase(
        persistence,
        new MutableClock(STARTED_AT),
        new RandomIdGenerator(),
      ).execute({
        attemptId: created.attemptId,
        adminId: ADMIN_ID,
        decision: "APPROVE",
        reason: "Beyond the final phase",
        idempotencyKey: "approve-beyond-final",
      }),
    ).rejects.toMatchObject({
      code: "STATE_CONFLICT",
      message: "Final phase has no next activation plan",
    });

    const rows = await lifecycleRows(created.challengeId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        challenge_status: "PENDING_ADMIN_REVIEW",
        phase_status: "PENDING_ADMIN_REVIEW",
        attempt_status: "PENDING_ADMIN_REVIEW",
        account_status: "LOCKED",
      }),
    );
    const reviews = await testDatabase.client.query<{ count: number } & Record<string, unknown>>(
      "SELECT COUNT(*)::int AS count FROM challenge_reviews WHERE challenge_phase_attempt_id = $1",
      [created.attemptId],
    );
    expect(reviews.rows[0]?.count).toBe(0);
    const kycCases = await testDatabase.client.query<{ count: number } & Record<string, unknown>>(
      "SELECT COUNT(*)::int AS count FROM kyc_cases WHERE source_challenge_id = $1",
      [created.challengeId],
    );
    expect(kycCases.rows[0]?.count).toBe(0);
    expect(
      (await outboxTypes(created.challengeId)).filter((type) => type === "ChallengePhaseApproved"),
    ).toHaveLength(0);
  });

  it("keeps review-request and expiry races transactionally consistent", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "REVIEW-EXPIRY-RACE");
    const created = await createUseCase(new RecordingBootstrap()).execute(spec);
    await setFirstClosedTradeClock(created.attemptId);
    const barrier = new TwoPartyBarrier();
    const request = new RequestPhaseReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(DEADLINE_AT),
    );
    const expiry = new ExpireChallengeAttemptUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(DEADLINE_AT),
    );
    const operations = await Promise.allSettled([
      (async () => {
        await barrier.arrive();
        return request.execute({
          attemptId: created.attemptId,
          eligibilitySnapshot: { eligible: true },
        });
      })(),
      (async () => {
        await barrier.arrive();
        return expiry.execute(created.attemptId);
      })(),
    ]);

    expect(operations.filter((operation) => operation.status === "fulfilled")).toHaveLength(1);
    expect(operations.filter((operation) => operation.status === "rejected")).toHaveLength(1);
    expect(operations.find((operation) => operation.status === "rejected")).toMatchObject({
      reason: { code: "CHALLENGE_ATTEMPT_NOT_ACTIVE" },
    });
    const row = (await lifecycleRows(created.challengeId))[0];
    expect(row).toBeDefined();
    expect(new Set([row?.challenge_status, row?.phase_status, row?.attempt_status])).toHaveLength(
      1,
    );
    expect(["PENDING_ADMIN_REVIEW", "EXPIRED"]).toContain(row?.attempt_status);
    expect(row?.account_status).toBe("LOCKED");
    const evidence = await testDatabase.client.query<{ count: number } & Record<string, unknown>>(
      "SELECT COUNT(*)::int AS count FROM challenge_review_requests",
      [],
    );
    const expiredEvents = (await outboxTypes(created.challengeId)).filter(
      (type) => type === "ChallengeExpired",
    );
    if (row?.attempt_status === "PENDING_ADMIN_REVIEW") {
      expect(evidence.rows[0]?.count).toBe(1);
      expect(expiredEvents).toHaveLength(0);
    } else {
      expect(evidence.rows[0]?.count).toBe(0);
      expect(expiredEvents).toHaveLength(1);
    }
  });

  it("expires and replays one real lifecycle without breach, failure, reset, or duplicate outbox", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "EXPIRY");
    const created = await createUseCase(new RecordingBootstrap()).execute(spec);
    await setFirstClosedTradeClock(created.attemptId);
    const expire = new ExpireChallengeAttemptUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(DEADLINE_AT),
    );
    await expire.execute(created.attemptId);
    await expire.execute(created.attemptId);

    expect((await lifecycleRows(created.challengeId))[0]).toEqual(
      expect.objectContaining({
        challenge_status: "EXPIRED",
        phase_status: "EXPIRED",
        attempt_status: "EXPIRED",
        account_status: "LOCKED",
      }),
    );
    expect(
      (await outboxTypes(created.challengeId)).filter((type) => type === "ChallengeExpired"),
    ).toHaveLength(1);
    const forbidden = await testDatabase.client.query<
      { breaches: number; failed_attempts: number; later_attempts: number } & Record<
        string,
        unknown
      >
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM risk_breaches WHERE trading_account_id = $1) AS breaches,
         (SELECT COUNT(*)::int FROM challenge_phase_attempts
           WHERE challenge_phase_id = $2 AND status = 'FAILED') AS failed_attempts,
         (SELECT COUNT(*)::int FROM challenge_phase_attempts
           WHERE challenge_phase_id = $2 AND attempt_number > 1) AS later_attempts`,
      [created.tradingAccountId, created.phaseId],
    );
    expect(forbidden.rows[0]).toEqual({ breaches: 0, failed_attempts: 0, later_attempts: 0 });
  });

  it("applies a real FAILED reset with fresh state while preserving failed history", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "FAILED-RESET");
    const bootstrap = new RecordingBootstrap();
    const created = await createUseCase(bootstrap).execute(spec);
    const persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    await new RequestPhaseReviewUseCase(persistence, new MutableClock(STARTED_AT)).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: false },
    });
    await new SubmitChallengeReviewUseCase(
      persistence,
      new MutableClock(STARTED_AT),
      new RandomIdGenerator(),
    ).execute({
      attemptId: created.attemptId,
      adminId: ADMIN_ID,
      decision: "REJECT",
      reason: "Review rejected",
      idempotencyKey: "reject-before-reset",
    });
    const resetClock = new MutableClock(new Date("2026-08-31T10:00:00.000Z"));
    const reset = await new ApplyAuthorizedChallengeResetUseCase(
      persistence,
      bootstrap,
      new StaticBrokerTradingDay(),
      resetClock,
      new RandomIdGenerator(),
    ).execute({
      failedAttemptId: created.attemptId,
      authorizationId: "authorized-reset-1",
    });

    expect(reset.challengeId).toBe(created.challengeId);
    expect(reset.phaseId).toBe(created.phaseId);
    const rows = await lifecycleRows(created.challengeId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(
      expect.objectContaining({
        phase_number: 1,
        attempt_number: 1,
        attempt_status: "FAILED",
        account_status: "LOCKED",
        base_public_number: "421",
        public_account_id: "1S000421",
      }),
    );
    expect(rows[1]).toEqual(
      expect.objectContaining({
        challenge_status: "ACTIVE",
        phase_number: 1,
        phase_status: "ACTIVE",
        attempt_number: 2,
        attempt_status: "ACTIVE",
        account_status: "ACTIVE",
        base_public_number: "421",
        public_account_id: "1S000421-R1",
        trading_public_account_id: "1S000421-R1",
        starting_balance: ACCOUNT_SIZE,
        balance: ACCOUNT_SIZE,
        equity_snapshot: ACCOUNT_SIZE,
        floating_pnl_snapshot: "0.00000000",
        realized_pnl_snapshot: "0.00000000",
        used_margin_snapshot: "0.00000000",
        started_at: null,
        deadline_at: null,
      }),
    );
    expect(rows[1]?.trading_account_id).not.toBe(rows[0]?.trading_account_id);
    expect(await lineageCounts(spec.orderId)).toEqual({
      challenges: 1,
      phases: 1,
      attempts: 2,
      trading_accounts: 2,
      profit_aggregates: 2,
      scalping_aggregates: 2,
    });
    expect(bootstrap.inputs).toHaveLength(2);
    expect(bootstrap.observations[1]).toEqual({
      accountStatus: "PENDING",
      attemptStatus: "PENDING",
      dailyProfitRows: 0,
      profitAggregateRows: 1,
      scalpingAggregateRows: 1,
    });
    expect(
      (await outboxTypes(created.challengeId)).filter((type) => type === "ChallengeResetApplied"),
    ).toHaveLength(1);
  });

  it("rejects a real EXPIRED attempt as a reset source", async () => {
    const spec = await seedCompletedOrder("ONE_STEP", "EXPIRED-RESET");
    const bootstrap = new RecordingBootstrap();
    const created = await createUseCase(bootstrap).execute(spec);
    await setFirstClosedTradeClock(created.attemptId);
    const persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    await new ExpireChallengeAttemptUseCase(persistence, new MutableClock(DEADLINE_AT)).execute(
      created.attemptId,
    );

    await expect(
      new ApplyAuthorizedChallengeResetUseCase(
        persistence,
        bootstrap,
        new StaticBrokerTradingDay(),
        new MutableClock(DEADLINE_AT),
        new RandomIdGenerator(),
      ).execute({
        failedAttemptId: created.attemptId,
        authorizationId: "expired-reset-not-authorized",
      }),
    ).rejects.toMatchObject({ code: "CHALLENGE_RESET_NOT_ALLOWED" });
    expect(await lineageCounts(spec.orderId)).toEqual({
      challenges: 1,
      phases: 1,
      attempts: 1,
      trading_accounts: 1,
      profit_aggregates: 1,
      scalping_aggregates: 1,
    });
    expect(
      (await outboxTypes(created.challengeId)).filter((type) => type === "ChallengeResetApplied"),
    ).toHaveLength(0);
  });

  /**
   * `floors` positions the stored drawdown floors relative to the seeded 11500 equity (target
   * reached). The completion check reads the CURRENT UTC day's daily row, so a row for the
   * deadline day (09-29) is added next to the bootstrap row for the start day (08-30).
   */
  async function seedEligibleCompletion(
    label: string,
    executedAt: Date,
    floors: {
      readonly dailyFloor?: string;
      readonly trailingFloor?: string;
      readonly consistencyPercent?: string | null;
    } = {},
  ) {
    const spec = await seedCompletedOrder("ONE_STEP", label, floors.consistencyPercent);
    const created = await createUseCase(new DrizzleChallengeRiskBootstrap()).execute(spec);
    await setFirstClosedTradeClock(created.attemptId);
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       VALUES ($1, $2, $3, $4, $4, $4, $5, 'STARTING_BALANCE', $6, 1)`,
      [
        randomUUID(),
        created.tradingAccountId,
        DEADLINE_AT.toISOString().slice(0, 10),
        ACCOUNT_SIZE,
        floors.dailyFloor ?? "9800.00000000",
        DEADLINE_AT,
      ],
    );
    if (floors.trailingFloor !== undefined) {
      await testDatabase.client.query(
        `UPDATE drawdown_states SET current_floor = $2
          WHERE trading_account_id = $1 AND drawdown_type = 'TRAILING_BALANCE'`,
        [created.tradingAccountId, floors.trailingFloor],
      );
    }
    await testDatabase.client.query(
      `UPDATE challenge_profit_aggregates
          SET total_net_profit = '1500', highest_profitable_day = '300',
              consistency_pct = '20', updated_at = $2, version = version + 1
        WHERE challenge_phase_attempt_id = $1`,
      [created.attemptId, executedAt],
    );
    await testDatabase.client.query(
      `UPDATE challenge_scalping_aggregates
          SET scalping_realized_net_profit = '300', total_net_profit = '1500',
              scalping_pct = '20', completion_hold = false, updated_at = $2,
              version = version + 1
        WHERE challenge_phase_attempt_id = $1`,
      [created.attemptId, executedAt],
    );
    const positionId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO positions
         (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
          opened_at, closed_at, status, version)
       VALUES ($1, $2, 'EURUSD', 'BUY', '1', '0', '1.1', $3, $3, 'CLOSED', 0)`,
      [positionId, created.tradingAccountId, new Date(executedAt.getTime() - 300_000)],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id, trading_account_id, position_id, execution_type, symbol, side, volume,
          spread_markup_points, slippage_points, execution_price, commission, swap,
          gross_realized_pnl, net_realized_pnl, executed_at, created_at)
       VALUES ($1, $2, $3, 'CLOSE', 'EURUSD', 'SELL', '0.5', 0, 0, '1.2', 0, 0,
               '1500', '1500', $4, $4)`,
      [randomUUID(), created.tradingAccountId, positionId, executedAt],
    );
    await testDatabase.client.query(
      `INSERT INTO orders
         (id, trading_account_id, client_command_id, order_type, side, symbol,
          requested_volume, requested_price, status, created_at, version)
       VALUES ($1, $2, $3, 'LIMIT', 'BUY', 'EURUSD', '0.1', '1.0', 'CANCELLED', $4, 0)`,
      [randomUUID(), created.tradingAccountId, `pending-${label}`, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO risk_warnings
         (id, trading_account_id, warning_type, warning_key, evidence, occurred_at)
       VALUES ($1, $2, 'NEWS_RESTRICTION_WARNING', $3, '{}'::jsonb, $4)`,
      [randomUUID(), created.tradingAccountId, `warning-${label}`, STARTED_AT],
    );
    await queryBalanceFixture(
      testDatabase,
      created.tradingAccountId,
      `UPDATE trading_accounts SET balance='11500',equity_snapshot='11500',
          realized_pnl_snapshot='1500' WHERE id=$1`,
      [created.tradingAccountId],
    );
    return created;
  }

  async function claimTerminalBreachForRace(
    tradingAccountId: string,
    detectedAt: Date,
  ): Promise<void> {
    await withTransaction(testDatabase.client.pool, async (transaction) => {
      const lifecycle = await transaction.query<
        {
          account_version: string;
          account_status: string;
          attempt_status: string;
          phase_status: string;
          challenge_status: string;
          balance: string;
          equity: string;
        } & Record<string, unknown>
      >(
        `SELECT t.version::text AS account_version, t.status AS account_status,
                a.status AS attempt_status, p.status AS phase_status,
                c.status AS challenge_status, t.balance, t.equity_snapshot AS equity
           FROM trading_accounts t
           JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id = p.challenge_id
          WHERE t.id = $1
          FOR UPDATE OF t, a, p, c`,
        [tradingAccountId],
      );
      const row = lifecycle.rows[0];
      if (
        row === undefined ||
        row.account_status !== "ACTIVE" ||
        row.attempt_status !== "ACTIVE" ||
        row.phase_status !== "ACTIVE" ||
        row.challenge_status !== "ACTIVE"
      ) {
        throw new Error("Terminal breach lifecycle is no longer eligible");
      }
      const riskBreachId = randomUUID();
      await transaction.query(
        `UPDATE trading_accounts
            SET status = 'BREACH_PROCESSING', lock_reason = 'CHALLENGE_TERMINAL_RISK',
                updated_at = $2, version = version + 1
          WHERE id = $1 AND status = 'ACTIVE' AND version = $3`,
        [tradingAccountId, detectedAt, row.account_version],
      );
      await transaction.query(
        `INSERT INTO risk_breaches
           (id, trading_account_id, lifecycle_version, breach_key, profile_type, rule_type,
            threshold, reference_value, observed_balance, observed_equity, previous_equity,
            evidence, status, detected_at, finalized_at, created_at)
         VALUES ($1, $2, $3, $4, 'CHALLENGE', 'NEWS-010', NULL, NULL, $5, $6, NULL,
                 $7::jsonb, 'CLAIMED', $8, NULL, $8)`,
        [
          riskBreachId,
          tradingAccountId,
          row.account_version,
          `${tradingAccountId}:${row.account_version}:CHALLENGE_TERMINAL_RISK`,
          row.balance,
          row.equity,
          JSON.stringify({ causeType: "NEWS_RULE", triggeredRuleIds: ["NEWS-010"] }),
          detectedAt,
        ],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
            published_at, attempt_count)
         VALUES ($1, 'RiskBreachClaimed', 'RiskBreach', $2, $3::jsonb, $4, $4, NULL, 0)`,
        [
          randomUUID(),
          riskBreachId,
          JSON.stringify({ riskBreachId, tradingAccountId }),
          detectedAt,
        ],
      );
    });
  }

  it("requests completion review atomically with immutable evidence and with flat-account safety", async () => {
    const executedAt = new Date(DEADLINE_AT.getTime() - 1);
    const created = await seedEligibleCompletion("COMPLETION", executedAt);
    const persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    const useCase = new RequestChallengeCompletionReviewUseCase(
      persistence,
      new MutableClock(new Date(DEADLINE_AT.getTime() + 60_000)),
    );
    const first = await useCase.execute(created.attemptId);
    expect(first.type).toBe("REQUESTED");
    if (first.type !== "REQUESTED") throw new Error("Expected completion review request");
    expect(first.lifecycle).toMatchObject({
      challengeStatus: "PENDING_ADMIN_REVIEW",
      phaseStatus: "PENDING_ADMIN_REVIEW",
      attemptStatus: "PENDING_ADMIN_REVIEW",
      tradingAccountStatus: "LOCKED",
    });
    expect(first.eligibilitySnapshot).toMatchObject({
      totalNetProfit: "1500.00000000",
      requiredProfit: "1500",
      consistencyPct: "20",
      scalpingPct: "20.00000000",
      newsWarningCount: "1",
      newsViolationCount: "0",
      openPositionCount: "0",
      pendingOrderCount: "0",
      qualifyingExecutionAt: executedAt.toISOString(),
    });
    const replay = await useCase.execute(created.attemptId);
    expect(replay).toMatchObject({
      type: "REPLAYED",
      eligibilitySnapshot: first.eligibilitySnapshot,
    });
    expect(
      (await outboxTypes(created.challengeId)).filter(
        (event) => event === "ChallengePhaseReviewRequested",
      ),
    ).toHaveLength(1);
  });

  async function reviewableFixture(label: string, requestedAt: Date) {
    const created = await seedEligibleCompletion(label, new Date(DEADLINE_AT.getTime() - 1));
    const result = await new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(requestedAt),
    ).execute(created.attemptId);
    if (result.type !== "REQUESTED") throw new Error("Review fixture was not qualified");
    return { created, snapshot: result.eligibilitySnapshot };
  }

  function adminReviewUseCase(reviewedAt = DEADLINE_AT) {
    return new SubmitChallengeReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(reviewedAt),
      new RandomIdGenerator(),
    );
  }

  it("DB-02: the review queue and detail build the trader name from the decrypted profile names", async () => {
    const fixture = await reviewableFixture("NAME-READ", DEADLINE_AT);
    const names = new ProfileNameCodec(loadApiConfig().dataProtection);
    const encoded = names.encode("Rhea", "Reviewer");
    await testDatabase.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at,
          first_name_encrypted,last_name_encrypted,first_name_search_hmac,last_name_search_hmac)
       VALUES ($1,'Stale','Copy','IN',false,$2,$2,$2,$2,$2,$3,$4,$5,$6)`,
      [
        USER_ID,
        STARTED_AT,
        encoded.firstNameEncrypted,
        encoded.lastNameEncrypted,
        encoded.firstNameSearchHmac,
        encoded.lastNameSearchHmac,
      ],
    );
    const reads = new DrizzleChallengeReviewQueryPersistence(testDatabase.client);
    const page = await reads.listAdminChallengeReviews({ limit: 10, offset: 0 });
    expect(page.items.map((item) => item.traderName)).toEqual(["Rhea Reviewer"]);
    const detail = await reads.getAdminChallengeReviewDetail(fixture.created.attemptId);
    expect(detail.traderName).toBe("Rhea Reviewer");
    expect(detail.trader.name).toBe("Rhea Reviewer");
    expect(JSON.stringify([page, detail])).not.toMatch(/v1:|Stale/);

    // Before the backfill the plaintext copy is still shown, joined as before.
    await testDatabase.client.query(
      `UPDATE trader_profiles SET first_name_encrypted=NULL,last_name_encrypted=NULL WHERE user_id=$1`,
      [USER_ID],
    );
    expect((await reads.getAdminChallengeReviewDetail(fixture.created.attemptId)).trader.name).toBe(
      "Stale Copy",
    );
  });

  it("projects Pending/Held FIFO evidence, literal searches, filters and pagination", async () => {
    const first = await reviewableFixture("QUEUE-FIRST", DEADLINE_AT);
    const second = await reviewableFixture("QUEUE-SECOND", new Date(DEADLINE_AT.getTime() + 1));
    const active = await createUseCase(new DrizzleChallengeRiskBootstrap()).execute(
      await seedCompletedOrder("ONE_STEP", "QUEUE-ACTIVE"),
    );
    await adminReviewUseCase().execute({
      attemptId: first.created.attemptId,
      adminId: ADMIN_ID,
      decision: "HOLD",
      reason: "Verify documentation",
      idempotencyKey: randomUUID(),
    });
    const reads = new DrizzleChallengeReviewQueryPersistence(testDatabase.client);
    const page = await reads.listAdminChallengeReviews({ limit: 1, offset: 0 });
    expect(page.pagination).toEqual({ limit: 1, offset: 0, hasMore: true });
    expect(page.items[0]).toMatchObject({
      attemptId: first.created.attemptId,
      status: "HELD",
      accountSize: ACCOUNT_SIZE,
      totalNetProfit: first.snapshot["totalNetProfit"],
      profitTargetPct: first.snapshot["profitTargetPct"],
      consistencyPct: first.snapshot["consistencyPct"],
      settledBalance: first.snapshot["settledBalance"],
    });
    expect(
      (await reads.listAdminChallengeReviews({ limit: 1, offset: 1 })).items[0]?.attemptId,
    ).toBe(second.created.attemptId);
    expect(
      (
        await reads.listAdminChallengeReviews({
          limit: 25,
          offset: 0,
          status: "PENDING_ADMIN_REVIEW",
        })
      ).items.map((x) => x.attemptId),
    ).toEqual([second.created.attemptId]);
    expect(
      (await reads.listAdminChallengeReviews({ limit: 25, offset: 0, status: "HELD" })).items.map(
        (x) => x.attemptId,
      ),
    ).toEqual([first.created.attemptId]);
    expect(
      (
        await reads.listAdminChallengeReviews({
          limit: 25,
          offset: 0,
          search: "DAY14-LIFECYCLE@EXAMPLE.TEST",
        })
      ).items,
    ).toHaveLength(2);
    expect(
      (
        await reads.listAdminChallengeReviews({
          limit: 25,
          offset: 0,
          search: second.created.publicAccountId,
        })
      ).items.map((x) => x.attemptId),
    ).toEqual([second.created.attemptId]);
    expect(
      (await reads.listAdminChallengeReviews({ limit: 25, offset: 0, search: "%" })).items,
    ).toEqual([]);
    expect(
      (await reads.listAdminChallengeReviews({ limit: 25, offset: 100 })).pagination.hasMore,
    ).toBe(false);
    await expect(reads.getAdminChallengeReviewDetail(active.attemptId)).rejects.toMatchObject({
      code: "CHALLENGE_REVIEW_NOT_FOUND",
    });
    const detail = await reads.getAdminChallengeReviewDetail(first.created.attemptId);
    // Phase 8: the Admin contract is scalar-only, so nested evidence is projected to dotted keys.
    expect(detail.eligibilitySnapshot).toEqual(flattenAdminEvidence(first.snapshot));
    expect(detail.reviewHistory).toEqual([
      expect.objectContaining({
        decision: "HOLD",
        adminId: ADMIN_ID,
        reason: "Verify documentation",
        notes: null,
      }),
    ]);
    expect(detail.version).toEqual(expect.any(String));
    expect(detail.trader).toMatchObject({
      userId: USER_ID,
      email: "Day14-Lifecycle@example.test",
      name: null,
    });
  });

  it("approves held final One-Step, keeps accounts locked and creates one KYC case across replay", async () => {
    const fixture = await reviewableFixture("ADMIN-FINAL", DEADLINE_AT);
    const reviews = adminReviewUseCase();
    await reviews.execute({
      attemptId: fixture.created.attemptId,
      adminId: ADMIN_ID,
      decision: "HOLD",
      reason: "Check evidence",
      idempotencyKey: randomUUID(),
    });
    const request = {
      attemptId: fixture.created.attemptId,
      adminId: ADMIN_ID,
      decision: "APPROVE" as const,
      reason: "Verified",
      notes: "Internal",
      idempotencyKey: randomUUID(),
    };
    const approved = await adminReviewUseCase(new Date(DEADLINE_AT.getTime() + 1000)).execute(
      request,
    );
    expect(approved.lifecycle).toMatchObject({
      attemptStatus: "PASSED",
      phaseStatus: "PASSED",
      challengeStatus: "PASSED",
      tradingAccountStatus: "LOCKED",
    });
    expect((await reviews.execute(request)).replayed).toBe(true);
    const count = await testDatabase.client.query<{ count: string } & Record<string, unknown>>(
      `SELECT COUNT(*)::text AS count FROM kyc_cases WHERE source_challenge_id=$1`,
      [fixture.created.challengeId],
    );
    expect(count.rows[0]?.count).toBe("1");
    const detail = await new DrizzleChallengeReviewQueryPersistence(
      testDatabase.client,
    ).getAdminChallengeReviewDetail(fixture.created.attemptId);
    expect(detail.eligibilitySnapshot).toEqual(flattenAdminEvidence(fixture.snapshot));
    expect(detail.reviewHistory).toHaveLength(2);
    expect(detail.reviewHistory[0]).toMatchObject({ decision: "APPROVE", notes: "Internal" });
    expect(
      (await outboxTypes(fixture.created.challengeId)).filter(
        (x) => x === "ChallengePhaseApproved",
      ),
    ).toHaveLength(1);
    await expect(
      reviews.execute({ ...request, idempotencyKey: randomUUID(), decision: "REJECT" }),
    ).rejects.toMatchObject({ code: "CHALLENGE_ATTEMPT_NOT_REVIEWABLE" });
    await expect(reviews.execute({ ...request, reason: "Changed" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("rejects qualified review with ADMIN_REVIEW_REJECTED and prevents later approval", async () => {
    const fixture = await reviewableFixture("ADMIN-REJECT", DEADLINE_AT);
    const reviews = adminReviewUseCase();
    const request = {
      attemptId: fixture.created.attemptId,
      adminId: ADMIN_ID,
      decision: "REJECT" as const,
      reason: "Qualification review rejected",
      idempotencyKey: randomUUID(),
    };
    expect((await reviews.execute(request)).lifecycle).toMatchObject({
      attemptStatus: "FAILED",
      phaseStatus: "FAILED",
      challengeStatus: "FAILED",
      tradingAccountStatus: "LOCKED",
    });
    const row = await testDatabase.client.query(
      `SELECT failure_reason FROM challenge_phase_attempts WHERE id=$1`,
      [fixture.created.attemptId],
    );
    expect(row.rows[0]?.["failure_reason"]).toBe("ADMIN_REVIEW_REJECTED");
    await expect(
      reviews.execute({ ...request, decision: "APPROVE", idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: "CHALLENGE_ATTEMPT_NOT_REVIEWABLE" });
  });

  it("serializes conflicting approval/rejection into a single durable decision", async () => {
    const fixture = await reviewableFixture("ADMIN-RACE", DEADLINE_AT);
    const outcomes = await Promise.allSettled(
      (["APPROVE", "REJECT"] as const).map((decision) =>
        adminReviewUseCase().execute({
          attemptId: fixture.created.attemptId,
          adminId: ADMIN_ID,
          decision,
          reason: "Concurrent review",
          idempotencyKey: randomUUID(),
        }),
      ),
    );
    expect(outcomes.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.filter((x) => x.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toMatchObject({ code: "CHALLENGE_ATTEMPT_NOT_REVIEWABLE" });
    expect(
      (
        await new DrizzleChallengeReviewQueryPersistence(
          testDatabase.client,
        ).getAdminChallengeReviewDetail(fixture.created.attemptId)
      ).reviewHistory,
    ).toHaveLength(1);
  });

  it("returns the exact deadline qualification tie without transitioning", async () => {
    const created = await seedEligibleCompletion("DEADLINE-TIE", DEADLINE_AT);
    const result = await new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(DEADLINE_AT),
    ).execute(created.attemptId);
    expect(result).toEqual({ type: "UNRESOLVED_DEADLINE_TIE" });
    expect((await lifecycleRows(created.challengeId))[0]).toMatchObject({
      challenge_status: "ACTIVE",
      phase_status: "ACTIVE",
      attempt_status: "ACTIVE",
      account_status: "ACTIVE",
    });
  });

  async function reviewWrites(attemptId: string, challengeId: string) {
    const writes = await testDatabase.client.query<
      { review_requests: string; review_outbox: string } & Record<string, unknown>
    >(
      `SELECT
         (SELECT COUNT(*)::text FROM challenge_review_requests
           WHERE challenge_phase_attempt_id = $1) AS review_requests,
         (SELECT COUNT(*)::text FROM outbox_messages
           WHERE aggregate_id = $2 AND event_type = 'ChallengePhaseReviewRequested') AS review_outbox`,
      [attemptId, challengeId],
    );
    return writes.rows[0];
  }

  // D-04 / D-61 (A): equity 11500 is target-reached (15% of 10000). When it is also at or below a
  // stored floor and the Engine has NOT recorded a breach, the API still refuses: breach wins.
  it.each([
    ["equity == daily floor", { dailyFloor: "11500.00000000" }, "NOT_ELIGIBLE"],
    ["equity below daily floor", { dailyFloor: "11500.00000001" }, "NOT_ELIGIBLE"],
    ["equity == trailing floor", { trailingFloor: "11500.00000000" }, "NOT_ELIGIBLE"],
    ["equity below trailing floor", { trailingFloor: "11500.00000001" }, "NOT_ELIGIBLE"],
    [
      "equity == both floors",
      { dailyFloor: "11500.00000000", trailingFloor: "11500.00000000" },
      "NOT_ELIGIBLE",
    ],
    ["daily floor one minor unit below equity", { dailyFloor: "11499.99999999" }, "REQUESTED"],
    [
      "trailing floor one minor unit below equity",
      { trailingFloor: "11499.99999999" },
      "REQUESTED",
    ],
  ] as const)(
    "same settlement: %s with no recorded breach -> %s",
    async (label, floors, expected) => {
      const boundary = new Date(DEADLINE_AT.getTime() - 1);
      const created = await seedEligibleCompletion(
        `BREACH-TIE-${label.replace(/\W+/g, "-")}`,
        boundary,
        floors,
      );
      const result = await new RequestChallengeCompletionReviewUseCase(
        new DrizzleChallengeLifecyclePersistence(testDatabase.client),
        new MutableClock(boundary),
      ).execute(created.attemptId);
      expect(result.type).toBe(expected);
      const writes = await reviewWrites(created.attemptId, created.challengeId);
      if (expected === "NOT_ELIGIBLE") {
        const reasons = result.type === "NOT_ELIGIBLE" ? result.reasons : [];
        expect(reasons).toContain("BREACH_WINS");
        expect(reasons).not.toContain("TERMINAL_BREACH_EXISTS");
        expect((await lifecycleRows(created.challengeId))[0]).toMatchObject({
          challenge_status: "ACTIVE",
          phase_status: "ACTIVE",
          attempt_status: "ACTIVE",
          account_status: "ACTIVE",
        });
        expect(writes).toEqual({ review_requests: "0", review_outbox: "0" });
      } else {
        expect(writes).toEqual({ review_requests: "1", review_outbox: "1" });
      }
    },
  );

  it("a snapshot without a consistency limit is never qualified (no default %)", async () => {
    const boundary = new Date(DEADLINE_AT.getTime() - 1);
    const created = await seedEligibleCompletion("NO-LIMIT", boundary, {
      consistencyPercent: null,
    });
    const result = await new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(boundary),
    ).execute(created.attemptId);
    expect(result.type).toBe("NOT_ELIGIBLE");
    expect(result.type === "NOT_ELIGIBLE" ? result.reasons : []).toContain(
      "CONSISTENCY_LIMIT_EVIDENCE_INCOMPLETE",
    );
    expect(await reviewWrites(created.attemptId, created.challengeId)).toEqual({
      review_requests: "0",
      review_outbox: "0",
    });
    expect((await lifecycleRows(created.challengeId))[0]?.account_status).toBe("ACTIVE");
  });

  it("no current-day daily risk row: qualification is deferred, never granted", async () => {
    // Latest daily row is the start day (08-30) while the clock is on 09-29: floors unknown.
    const created = await seedEligibleCompletion("STALE-DAY", new Date(DEADLINE_AT.getTime() - 1));
    await testDatabase.client.query(
      "DELETE FROM daily_risk_states WHERE trading_account_id = $1 AND broker_trading_day = $2",
      [created.tradingAccountId, DEADLINE_AT.toISOString().slice(0, 10)],
    );
    await expect(
      new RequestChallengeCompletionReviewUseCase(
        new DrizzleChallengeLifecyclePersistence(testDatabase.client),
        new MutableClock(DEADLINE_AT),
      ).execute(created.attemptId),
    ).rejects.toMatchObject({ code: "CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE" });
    expect(await reviewWrites(created.attemptId, created.challengeId)).toEqual({
      review_requests: "0",
      review_outbox: "0",
    });
  });

  // Same batch: the Worker handles a batch of triggers one by one and each call re-reads durable
  // state under the account lock, so neither the order of the batch nor a duplicate trigger can
  // change the outcome: the breach-condition attempt never qualifies, the clean one qualifies once.
  it.each([
    ["breach-condition attempt first", ["BREACHING", "CLEAN"]],
    ["clean attempt first", ["CLEAN", "BREACHING"]],
    ["duplicate triggers around the clean attempt", ["BREACHING", "CLEAN", "BREACHING", "CLEAN"]],
  ] as const)("same batch: %s", async (_label, order) => {
    const boundary = new Date(DEADLINE_AT.getTime() - 1);
    const breaching = await seedEligibleCompletion("BATCH-BREACHING", boundary, {
      dailyFloor: "11500.00000000",
    });
    const clean = await seedEligibleCompletion("BATCH-CLEAN", boundary);
    const useCase = new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(boundary),
    );
    const results: string[] = [];
    for (const which of order) {
      const target = which === "BREACHING" ? breaching : clean;
      results.push(`${which}:${(await useCase.execute(target.attemptId)).type}`);
    }
    expect(results.filter((entry) => entry.startsWith("BREACHING:"))).toEqual(
      order.filter((entry) => entry === "BREACHING").map(() => "BREACHING:NOT_ELIGIBLE"),
    );
    expect(results.filter((entry) => entry.startsWith("CLEAN:"))[0]).toBe("CLEAN:REQUESTED");
    expect(await reviewWrites(breaching.attemptId, breaching.challengeId)).toEqual({
      review_requests: "0",
      review_outbox: "0",
    });
    expect(await reviewWrites(clean.attemptId, clean.challengeId)).toEqual({
      review_requests: "1",
      review_outbox: "1",
    });
  });

  it.each(["daily risk", "trailing drawdown"] as const)(
    "rejects completion when required %s evidence is missing",
    async (missing) => {
      const created = await seedEligibleCompletion(
        `MISSING-${missing === "daily risk" ? "DAILY" : "DRAWDOWN"}`,
        new Date(DEADLINE_AT.getTime() - 1),
      );
      if (missing === "daily risk") {
        await testDatabase.client.query(
          "DELETE FROM daily_risk_states WHERE trading_account_id = $1",
          [created.tradingAccountId],
        );
      } else {
        await testDatabase.client.query(
          "DELETE FROM drawdown_states WHERE trading_account_id = $1",
          [created.tradingAccountId],
        );
      }
      await expect(
        new RequestChallengeCompletionReviewUseCase(
          new DrizzleChallengeLifecyclePersistence(testDatabase.client),
          new MutableClock(STARTED_AT),
        ).execute(created.attemptId),
      ).rejects.toMatchObject({ code: "CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE" });
      const requests = await testDatabase.client.query<{ count: string } & Record<string, unknown>>(
        "SELECT COUNT(*)::text AS count FROM challenge_review_requests WHERE challenge_phase_attempt_id = $1",
        [created.attemptId],
      );
      expect(requests.rows[0]?.count).toBe("0");
    },
  );

  it("cannot overwrite a terminal breach claim with completion", async () => {
    const qualifyingAt = new Date(DEADLINE_AT.getTime() - 1);
    const created = await seedEligibleCompletion("BREACH-WINS", qualifyingAt);
    await testDatabase.client.query(
      `UPDATE trading_accounts
          SET status = 'BREACH_PROCESSING', lock_reason = 'CHALLENGE_TERMINAL_RISK',
              version = version + 1
        WHERE id = $1`,
      [created.tradingAccountId],
    );
    await testDatabase.client.query(
      `INSERT INTO risk_breaches
         (id, trading_account_id, lifecycle_version, breach_key, profile_type, rule_type,
          observed_balance, observed_equity, evidence, status, detected_at, created_at)
       VALUES ($1, $2, 1, $3, 'CHALLENGE', 'NEWS-010', '10000', '10000', '{}'::jsonb,
               'CLAIMED', $4, $4)`,
      [
        randomUUID(),
        created.tradingAccountId,
        `${created.tradingAccountId}:1:CHALLENGE_TERMINAL_RISK`,
        STARTED_AT,
      ],
    );
    const result = await new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(STARTED_AT),
    ).execute(created.attemptId);
    expect(result.type).toBe("NOT_ELIGIBLE");
    if (result.type === "NOT_ELIGIBLE") {
      expect(result.reasons).toEqual(
        expect.arrayContaining(["ACCOUNT_NOT_ACTIVE", "TERMINAL_BREACH_EXISTS"]),
      );
    }
    expect((await lifecycleRows(created.challengeId))[0]?.account_status).toBe("BREACH_PROCESSING");
  });

  // The breach condition holds (equity 11500 <= stored daily floor 11500) and the Engine claim races
  // the completion request. D-04: breach wins in both interleavings, deterministically.
  it.each([1, 2, 3])(
    "breach wins the breach/completion race when the floor is reached (run %i)",
    async (run) => {
      const executedAt = new Date(DEADLINE_AT.getTime() - 1);
      const created = await seedEligibleCompletion(`BREACH-WINS-RACE-${run}`, executedAt, {
        dailyFloor: "11500.00000000",
      });
      const barrier = new TwoPartyBarrier();
      const completion = new RequestChallengeCompletionReviewUseCase(
        new DrizzleChallengeLifecyclePersistence(testDatabase.client),
        new MutableClock(executedAt),
      );
      const [completionOutcome] = await Promise.allSettled([
        (async () => {
          await barrier.arrive();
          return completion.execute(created.attemptId);
        })(),
        (async () => {
          await barrier.arrive();
          return claimTerminalBreachForRace(created.tradingAccountId, executedAt);
        })(),
      ]);
      // Whichever side takes the account lock first, qualification is never granted.
      expect(completionOutcome.status).toBe("fulfilled");
      if (completionOutcome.status === "fulfilled") {
        expect(completionOutcome.value.type).toBe("NOT_ELIGIBLE");
      }
      const row = (
        await testDatabase.client.query<Record<string, unknown>>(
          `SELECT t.status AS account_status, a.status AS attempt_status,
                  p.status AS phase_status, c.status AS challenge_status,
                  (SELECT COUNT(*)::text FROM challenge_review_requests
                    WHERE challenge_phase_attempt_id = a.id) AS review_count,
                  (SELECT COUNT(*)::text FROM risk_breaches
                    WHERE trading_account_id = t.id) AS breach_count
             FROM trading_accounts t
             JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
             JOIN challenge_phases p ON p.id = a.challenge_phase_id
             JOIN challenges c ON c.id = p.challenge_id
            WHERE t.id = $1`,
          [created.tradingAccountId],
        )
      ).rows[0];
      expect(row).toEqual({
        account_status: "BREACH_PROCESSING",
        attempt_status: "ACTIVE",
        phase_status: "ACTIVE",
        challenge_status: "ACTIVE",
        review_count: "0",
        breach_count: "1",
      });
    },
  );

  // Not a tie: no floor is reached, so a durable breach claim (NEWS-010 here) and qualification are
  // independent events and whichever commits first under the account lock is a coherent state.
  it("keeps a non-floor breach claim racing completion in one coherent terminal state", async () => {
    const executedAt = new Date(DEADLINE_AT.getTime() - 1);
    const created = await seedEligibleCompletion("BREACH-COMPLETION-RACE", executedAt);
    const barrier = new TwoPartyBarrier();
    const completion = new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new MutableClock(executedAt),
    );
    await Promise.allSettled([
      (async () => {
        await barrier.arrive();
        return completion.execute(created.attemptId);
      })(),
      (async () => {
        await barrier.arrive();
        return claimTerminalBreachForRace(created.tradingAccountId, executedAt);
      })(),
    ]);

    const state = await testDatabase.client.query<
      {
        account_status: string;
        attempt_status: string;
        phase_status: string;
        challenge_status: string;
        review_count: string;
        breach_count: string;
      } & Record<string, unknown>
    >(
      `SELECT t.status AS account_status, a.status AS attempt_status,
              p.status AS phase_status, c.status AS challenge_status,
              (SELECT COUNT(*)::text FROM challenge_review_requests
                WHERE challenge_phase_attempt_id = a.id) AS review_count,
              (SELECT COUNT(*)::text FROM risk_breaches
                WHERE trading_account_id = t.id) AS breach_count
         FROM trading_accounts t
         JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
         JOIN challenge_phases p ON p.id = a.challenge_phase_id
         JOIN challenges c ON c.id = p.challenge_id
        WHERE t.id = $1`,
      [created.tradingAccountId],
    );
    const row = state.rows[0];
    const reviewWon = {
      account_status: "LOCKED",
      attempt_status: "PENDING_ADMIN_REVIEW",
      phase_status: "PENDING_ADMIN_REVIEW",
      challenge_status: "PENDING_ADMIN_REVIEW",
      review_count: "1",
      breach_count: "0",
    };
    const breachWon = {
      account_status: "BREACH_PROCESSING",
      attempt_status: "ACTIVE",
      phase_status: "ACTIVE",
      challenge_status: "ACTIVE",
      review_count: "0",
      breach_count: "1",
    };
    expect([reviewWon, breachWon]).toContainEqual(row);
  });

  it("keeps completion/expiry concurrency in one coherent lifecycle state", async () => {
    const created = await seedEligibleCompletion(
      "COMPLETION-EXPIRY-RACE",
      new Date(DEADLINE_AT.getTime() - 1),
    );
    const barrier = new TwoPartyBarrier();
    const persistence = new DrizzleChallengeLifecyclePersistence(testDatabase.client);
    const completion = new RequestChallengeCompletionReviewUseCase(
      persistence,
      new MutableClock(DEADLINE_AT),
    );
    const expiry = new ExpireChallengeAttemptUseCase(persistence, new MutableClock(DEADLINE_AT));
    await Promise.allSettled([
      (async () => {
        await barrier.arrive();
        return completion.execute(created.attemptId);
      })(),
      (async () => {
        await barrier.arrive();
        return expiry.execute(created.attemptId);
      })(),
    ]);

    const row = (await lifecycleRows(created.challengeId))[0];
    expect(row).toBeDefined();
    expect(new Set([row?.challenge_status, row?.phase_status, row?.attempt_status])).toHaveLength(
      1,
    );
    expect(["PENDING_ADMIN_REVIEW", "EXPIRED"]).toContain(row?.attempt_status);
    expect(row?.account_status).toBe("LOCKED");
    const facts = await testDatabase.client.query<
      { review_count: string; review_outbox: string; expiry_outbox: string } & Record<
        string,
        unknown
      >
    >(
      `SELECT
         (SELECT COUNT(*)::text FROM challenge_review_requests
           WHERE challenge_phase_attempt_id = $1) AS review_count,
         (SELECT COUNT(*)::text FROM outbox_messages
           WHERE aggregate_id = $2 AND event_type = 'ChallengePhaseReviewRequested') AS review_outbox,
         (SELECT COUNT(*)::text FROM outbox_messages
           WHERE aggregate_id = $2 AND event_type = 'ChallengeExpired') AS expiry_outbox`,
      [created.attemptId, created.challengeId],
    );
    if (row?.attempt_status === "PENDING_ADMIN_REVIEW") {
      expect(facts.rows[0]).toEqual({
        review_count: "1",
        review_outbox: "1",
        expiry_outbox: "0",
      });
    } else {
      expect(facts.rows[0]).toEqual({
        review_count: "0",
        review_outbox: "0",
        expiry_outbox: "1",
      });
    }
  });

  /** C3: a shared risk hold inserted in its own account-locked transaction; `during` runs while
   * that transaction (and its account lock) is still open. */
  async function holdAccount(tradingAccountId: string, during?: () => Promise<void>) {
    const insert = (executor: Parameters<typeof insertAccountRiskHold>[0]) =>
      insertAccountRiskHold(executor, {
        id: randomUUID(),
        tradingAccountId,
        holdKind: "EPOCH_SUPERSEDED_BREACH",
        sourceKey: `${tradingAccountId}:lifecycle-hold`,
        continuityEpochId: null,
        affectedFrom: DEADLINE_AT,
        affectedUntil: null,
        evidence: { kind: "EPOCH_SUPERSEDED_BREACH", fixture: "qualification" },
        createdAt: DEADLINE_AT,
      });
    if (during === undefined) {
      await withTransaction(testDatabase.client.pool, insert);
      return;
    }
    const client = await testDatabase.client.pool.connect();
    try {
      await client.query("BEGIN");
      await insert(client);
      await during();
      await client.query("COMMIT");
    } finally {
      client.release();
    }
  }

  it("refuses qualification and approval under a pending risk hold while HOLD stays available", async () => {
    const created = await seedEligibleCompletion("RISK-HOLD", new Date(DEADLINE_AT.getTime() - 1));
    await holdAccount(created.tradingAccountId);
    await expect(
      new RequestChallengeCompletionReviewUseCase(
        new DrizzleChallengeLifecyclePersistence(testDatabase.client),
        new MutableClock(new Date(DEADLINE_AT.getTime() + 60_000)),
      ).execute(created.attemptId),
    ).rejects.toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING" });

    const fixture = await reviewableFixture("RISK-HOLD-APPROVE", DEADLINE_AT);
    await holdAccount(fixture.created.tradingAccountId);
    const review = {
      attemptId: fixture.created.attemptId,
      adminId: ADMIN_ID,
      reason: "Verified",
      idempotencyKey: randomUUID(),
    };
    await expect(
      adminReviewUseCase(new Date(DEADLINE_AT.getTime() + 1000)).execute({
        ...review,
        decision: "APPROVE",
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING" });
    await expect(
      adminReviewUseCase(new Date(DEADLINE_AT.getTime() + 1000)).execute({
        ...review,
        decision: "HOLD",
        idempotencyKey: randomUUID(),
      }),
    ).resolves.toMatchObject({ lifecycle: { attemptStatus: "HELD" } });
  });

  it("serializes qualification racing a hold insertion and never qualifies past the hold", async () => {
    const created = await seedEligibleCompletion("RISK-RACE", new Date(DEADLINE_AT.getTime() - 1));
    let outcome!: Promise<string>;
    await holdAccount(created.tradingAccountId, async () => {
      outcome = new RequestChallengeCompletionReviewUseCase(
        new DrizzleChallengeLifecyclePersistence(testDatabase.client),
        new MutableClock(new Date(DEADLINE_AT.getTime() + 60_000)),
      )
        .execute(created.attemptId)
        .then(
          (result) => result.type,
          (error: { code?: string }) => error.code ?? "UNKNOWN",
        );
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(await outcome).toBe("ACCOUNT_RISK_HOLD_PENDING");
    expect(
      (
        await testDatabase.client.query("SELECT status FROM challenge_phase_attempts WHERE id=$1", [
          created.attemptId,
        ])
      ).rows,
    ).toEqual([{ status: "ACTIVE" }]);
  });
});
