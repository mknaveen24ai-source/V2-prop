import { plantFundedAccount, seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { withTransaction } from "@propfirm/database";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EngineAccountLifecycleService } from "../application/engine-account-lifecycle-service.js";
import { EngineRuntime, EngineRuntimeUnavailableError } from "../application/index.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import {
  PostgresPositionClosePersistence,
  type PositionCloseInput,
} from "../../orders/infrastructure/postgres-position-close-persistence.js";
import { LiveRiskService } from "../../risk/application/live-risk-service.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
} from "../../risk/application/challenge-risk-use-cases.js";
import { DrizzleChallengeRiskPersistence } from "../../risk/infrastructure/drizzle-challenge-risk-persistence.js";
import { DrizzleFundedStaticRiskPersistence } from "../../risk/infrastructure/drizzle-funded-static-risk-persistence.js";
import { PostgresUtcRiskBoundary } from "../../risk/infrastructure/postgres-utc-risk-boundary.js";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { SystemClock } from "@propfirm/shared/time";
import { EngineMarketData, QuoteStore } from "../../market-data/index.js";
import { PostgresEngineHydrationRepository } from "./postgres-engine-hydration.js";
import { PostgresSingleEngineOwnership } from "./postgres-engine-ownership.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-02T12:00:00.000Z");

function readyMarketData() {
  return {
    start: () => Promise.resolve(),
    updateRequiredSymbols: () => undefined,
    isReady: () => true,
    reconcile: () => true,
    onStateChange: () => () => undefined,
    stopAccepting: () => undefined,
    stop: () => Promise.resolve(),
  };
}

describe("Day 29 Engine runtime against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(testDatabase);
    await setDatabaseRiskClock(testDatabase, NOW);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedRuntimeState(funded = false) {
    if (funded) await seedVerifiedCalendarFixture(testDatabase);
    const userId = randomUUID();
    const activeAccountId = randomUUID();
    const archivedAccountId = randomUUID();
    const positionId = randomUUID();
    const orderId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 290001, 'engine-runtime@example.test', 'engine-runtime@example.test',
               'ACTIVE', $2, $2)`,
      [userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES
         ($1, $3, 'PF-D29-ACTIVE', $5, 'USD', '100000', '100100', '100125', '25',
          '100', '1000', 'ACTIVE', $6::jsonb, 2, $4, $4, $4, 7),
         ($2, $3, 'PF-D29-ARCHIVED', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0',
          '0', '0', 'ARCHIVED', '{"dailyLossPercent":"5"}'::jsonb, 1, $4, $4, $4, 1)`,
      [
        activeAccountId,
        archivedAccountId,
        userId,
        NOW,
        funded ? "FUNDED" : "CHALLENGE",
        JSON.stringify({ dailyLossPercent: funded ? "2.00000000" : "5" }),
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       VALUES
         ($1, $3, '2026-09-01', '100000', '100000', '100000', '95000',
          'STARTING_BALANCE', $4, 1),
         ($2, $3, '2026-09-02', '100100', '100100', '100100', $5,
          'STARTING_BALANCE', $4, 2)`,
      [randomUUID(), randomUUID(), activeAccountId, NOW, funded ? "98098" : "95095"],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id, drawdown_type, highest_balance, reference_balance,
          current_floor, rule_percent, updated_at, version)
       VALUES ($1, $3, $4, $5, $6, $7, $2, 3)`,
      [
        activeAccountId,
        NOW,
        funded ? "STATIC" : "TRAILING_BALANCE",
        funded ? null : "100100",
        funded ? "100000" : null,
        funded ? "98000" : "90090",
        funded ? "2" : "10",
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO positions
         (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price,
          stop_loss, take_profit, opened_at, status, version)
       VALUES ($1, $2, 'EURUSD', 'BUY', '1', '0.75', '1.10000', '1.09000', '1.12000',
               $3, 'OPEN', 4)`,
      [positionId, activeAccountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id, trading_account_id, position_id, execution_type, symbol, side, volume,
          execution_price, required_margin, executed_at, created_at)
       VALUES ($1, $2, $3, 'OPEN', 'EURUSD', 'BUY', '1', '1.10000', '2750', $4, $4)`,
      [randomUUID(), activeAccountId, positionId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO orders
         (id, trading_account_id, client_command_id, order_type, side, symbol, requested_volume,
          requested_price, status, created_at, version)
       VALUES ($1, $2, 'day29-command', 'STOP', 'SELL', 'GBPUSD', '2', '1.25000',
               'PENDING', $3, 5)`,
      [orderId, activeAccountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO account_events
         (id, trading_account_id, sequence, event_type, payload, occurred_at, created_at)
       VALUES ($1, $2, 3, 'RuntimeFixture', '{}'::jsonb, $3, $3)`,
      [randomUUID(), activeAccountId, NOW],
    );
    return { userId, activeAccountId, archivedAccountId, positionId, orderId };
  }

  async function durableState(accountId: string) {
    const statements = [
      "SELECT * FROM trading_accounts WHERE id=$1",
      "SELECT * FROM daily_risk_states WHERE trading_account_id=$1 ORDER BY broker_trading_day",
      "SELECT * FROM drawdown_states WHERE trading_account_id=$1",
      "SELECT * FROM account_events WHERE trading_account_id=$1 ORDER BY sequence",
      "SELECT * FROM trade_executions WHERE trading_account_id=$1 ORDER BY id",
      "SELECT * FROM outbox_messages ORDER BY id",
      "SELECT * FROM balance_adjustments WHERE trading_account_id=$1 ORDER BY id",
      "SELECT * FROM ledger_transactions ORDER BY id",
      "SELECT * FROM ledger_entries ORDER BY id",
    ];
    return Promise.all(
      statements.map(
        async (sql) =>
          (await testDatabase.client.query(sql, sql.includes("$1") ? [accountId] : [])).rows,
      ),
    );
  }

  function closeInput(
    ids: Awaited<ReturnType<typeof seedRuntimeState>>,
    executedAt: Date,
  ): PositionCloseInput {
    return {
      accountId: ids.activeAccountId,
      positionId: ids.positionId,
      clientCommandId: `boundary-close:${randomUUID()}`,
      executionId: randomUUID(),
      volume: "0.75",
      grossRealizedPnl: "250.12345678",
      closingCommission: "0.00000001",
      expectedPositionVersion: 4n,
      expectedOpenVolume: "0.75",
      rawProviderBid: "1.11",
      rawProviderAsk: "1.1101",
      effectiveBid: "1.11",
      effectiveAsk: "1.1101",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.11",
      executionPrice: "1.11",
      provider: "BOUNDARY_TEST",
      providerTimestamp: executedAt,
      executedAt,
    };
  }

  function closePersistence() {
    return new PostgresPositionClosePersistence(
      testDatabase.client,
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
  }

  it.each([
    ["midnight with open exposure", "2026-09-03T00:00:00Z", false, false],
    ["silent four-hour restart", "2026-09-03T04:00:00Z", true, false],
    ["48-hour downtime", "2026-09-04T12:00:00Z", true, false],
    ["weekend restart", "2026-09-07T04:00:00Z", true, false],
    ["funded four-hour restart", "2026-09-03T04:00:00Z", true, true],
  ] as const)(
    "fails closed on %s, including duplicate restart, without changing durable financial state",
    async (_name, instant, silent, funded) => {
      const ids = await seedRuntimeState(funded);
      if (silent) {
        await testDatabase.client.query("DELETE FROM orders WHERE trading_account_id=$1", [
          ids.activeAccountId,
        ]);
        await testDatabase.client.query(
          "DELETE FROM trade_executions WHERE trading_account_id=$1",
          [ids.activeAccountId],
        );
        await testDatabase.client.query("DELETE FROM positions WHERE trading_account_id=$1", [
          ids.activeAccountId,
        ]);
        await testDatabase.client.query(
          "UPDATE trading_accounts SET equity_snapshot=balance,floating_pnl_snapshot=0,used_margin_snapshot=0 WHERE id=$1",
          [ids.activeAccountId],
        );
      }
      const before = await durableState(ids.activeAccountId);
      await setDatabaseRiskClock(testDatabase, new Date(instant));
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const runtime = new EngineRuntime(
          "boundary-restart",
          new PostgresEngineHydrationRepository(testDatabase.client),
          new PostgresSingleEngineOwnership(testDatabase.client),
          readyMarketData(),
          { now: () => new Date(instant) },
        );
        try {
          const status = await runtime.start();
          expect(status).toMatchObject({
            phase: "RECONCILIATION_FAILED",
            ready: false,
            realtimeReady: false,
          });
          expect(status.reconciliationIssues).toContainEqual({
            code: funded ? "DAILY_RISK_HISTORY_UNPROVEN" : "DAILY_RISK_RECOVERY_REQUIRED",
            tradingAccountId: ids.activeAccountId,
            latestTradingDay: funded ? null : "2026-09-02",
            requiredTradingDay: instant.slice(0, 10),
            ...(funded
              ? {
                  reason: "PHYSICAL_BOUNDARY_HISTORY_GAP",
                  missingTradingDay: instant.slice(0, 10),
                }
              : {}),
          });
          expect(() =>
            runtime.executeAccountCommand(ids.activeAccountId, () => Promise.resolve()),
          ).toThrow(EngineRuntimeUnavailableError);
          expect(await runtime.refreshReadiness()).toMatchObject({
            ready: false,
            phase: "RECONCILIATION_FAILED",
          });
        } finally {
          await runtime.stop();
        }
      }
      expect(await durableState(ids.activeAccountId)).toEqual(before);
    },
  );

  it.each(["2026-09-02T23:59:59.999Z", "2026-09-03T00:00:00.001Z"])(
    "does not infer midnight from a persisted settlement timestamp %s",
    async (instant) => {
      const ids = await seedRuntimeState(true);
      const input = closeInput(ids, new Date(instant));
      const before = await durableState(ids.activeAccountId);
      await setDatabaseRiskClock(testDatabase, new Date(instant));
      await expect(closePersistence().close(input)).rejects.toThrow();
      const runtime = new EngineRuntime(
        "after-delayed-settlement",
        new PostgresEngineHydrationRepository(testDatabase.client),
        new PostgresSingleEngineOwnership(testDatabase.client),
        readyMarketData(),
        { now: () => new Date("2026-09-03T04:00:00Z") },
      );
      try {
        expect(await runtime.start()).toMatchObject({
          phase: "RECONCILIATION_FAILED",
          ready: false,
        });
        expect(runtime.hotState?.requireAccount(ids.activeAccountId).balance).toBe(
          "100100.00000000",
        );
        expect(runtime.hotState?.requireAccount(ids.activeAccountId).dailyRiskState).toBeNull();
      } finally {
        await runtime.stop();
      }
      expect(await durableState(ids.activeAccountId)).toEqual(before);
    },
  );

  it("blocks when daily evidence is missing without inserting a replacement", async () => {
    const ids = await seedRuntimeState();
    // Explicit DDL fault injection simulates a missing verified row; ordinary DML cannot erase it.
    await testDatabase.client.query(
      "ALTER TABLE daily_risk_states DISABLE TRIGGER daily_risk_evidence_guard",
      [],
    );
    try {
      await testDatabase.client.query("DELETE FROM daily_risk_states WHERE trading_account_id=$1", [
        ids.activeAccountId,
      ]);
    } finally {
      await testDatabase.client.query(
        "ALTER TABLE daily_risk_states ENABLE TRIGGER daily_risk_evidence_guard",
        [],
      );
    }
    const before = await durableState(ids.activeAccountId);
    const runtime = new EngineRuntime(
      "missing-daily-evidence",
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
      { now: () => new Date(NOW) },
    );
    try {
      expect(await runtime.start()).toMatchObject({
        phase: "RECONCILIATION_FAILED",
        ready: false,
        reconciliationIssues: [{ code: "DAILY_RISK_STATE_MISSING" }],
      });
    } finally {
      await runtime.stop();
    }
    expect(await durableState(ids.activeAccountId)).toEqual(before);
  });

  it("does not backdate an existing after-midnight admin adjustment into the previous EOD reference", async () => {
    const ids = await seedRuntimeState();
    const adminId = randomUUID(),
      ledgerId = randomUUID(),
      adjustmentId = randomUUID();
    const adjustedAt = new Date("2026-09-03T01:00:00Z");
    // A historical adjustment fixture carries the existing writer's durable evidence shape.
    await testDatabase.client.query(
      "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,'boundary-admin@example.test','boundary-admin@example.test','Boundary Admin','SUPER_ADMIN','ACTIVE',$2,$2)",
      [adminId, NOW],
    );
    await withTransaction(testDatabase.client.pool, async (transaction) => {
      await transaction.query(
        "INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at) VALUES($1,'ADMIN_FORCE_BALANCE_ADJUSTMENT','BALANCE_ADJUSTMENT',$2,$3,'POSTED',$4,$4,$4)",
        [ledgerId, adjustmentId, `boundary-adjustment:${adjustmentId}`, adjustedAt],
      );
      await transaction.query(
        "INSERT INTO balance_adjustments(id,trading_account_id,ledger_transaction_id,direction,amount,before_balance,after_balance,reason,admin_id,created_at) VALUES($1,$2,$3,'CREDIT',10000,100100,110100,'Historical boundary fixture',$4,$5)",
        [adjustmentId, ids.activeAccountId, ledgerId, adminId, adjustedAt],
      );
      await transaction.query(
        "INSERT INTO ledger_entries(id,ledger_transaction_id,ledger_scope,account_id,user_id,entry_type,direction,amount,currency,created_at) VALUES($1,$2,'TRADING_ACCOUNT',$3,$4,'ADMIN_FORCE_BALANCE_ADJUSTMENT','CREDIT',10000,'USD',$5),($6,$2,'PLATFORM',NULL,NULL,'ADMIN_FORCE_BALANCE_COUNTERPARTY','DEBIT',10000,'USD',$5)",
        [randomUUID(), ledgerId, ids.activeAccountId, ids.userId, adjustedAt, randomUUID()],
      );
    });
    await queryBalanceFixture(
      testDatabase,
      ids.activeAccountId,
      "UPDATE trading_accounts SET balance=balance+10000,equity_snapshot=equity_snapshot+10000,updated_at=$2,version=version+1 WHERE id=$1",
      [ids.activeAccountId, adjustedAt],
    );
    const before = await durableState(ids.activeAccountId);
    const runtime = new EngineRuntime(
      "after-midnight-adjustment",
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
      { now: () => new Date("2026-09-03T04:00:00Z") },
    );
    try {
      expect(await runtime.start()).toMatchObject({ phase: "RECONCILIATION_FAILED", ready: false });
      expect(runtime.hotState?.requireAccount(ids.activeAccountId)).toMatchObject({
        balance: "110100.00000000",
        dailyRiskState: { brokerTradingDay: "2026-09-02", referenceBalance: "100100.00000000" },
      });
    } finally {
      await runtime.stop();
    }
    expect(await durableState(ids.activeAccountId)).toEqual(before);
  });

  it("drains an account-locked settlement across midnight while rejecting rollover, without a sequence collision", async () => {
    const ids = await seedRuntimeState();
    let instant = new Date("2026-09-02T23:59:59.999Z");
    const clock = { now: () => instant };
    const runtime = new EngineRuntime(
      "settlement-midnight-race",
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),
      clock,
    );
    const persistence = new DrizzleChallengeRiskPersistence(testDatabase.client);
    const liveRisk = new LiveRiskService({
      runtime,
      clock,
      createId: randomUUID,
      brokerCalendar: { brokerTradingDay: (date) => date.toISOString().slice(0, 10) },
      dailyRollover: new ApplyChallengeDailyRollover(persistence),
      breachClaim: new ClaimChallengeTerminalBreach(persistence),
      fundedBreachClaim: new DrizzleFundedStaticRiskPersistence(testDatabase.client),
      marketData: {
        requireTradableQuote: () => {
          throw new Error("No boundary price is required");
        },
        requireTradableAcceptedQuote: () => {
          throw new Error("No boundary price is required");
        },
      },
    });
    const blocker = await testDatabase.client.pool.connect();
    let admitted: Promise<unknown> | undefined;
    try {
      expect(await runtime.start()).toMatchObject({ ready: true });
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        ids.activeAccountId,
      ]);
      let entered = () => {};
      const entry = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const input = closeInput(ids, instant);
      admitted = runtime.executeAccountCommand(ids.activeAccountId, async () => {
        entered();
        const settled = await closePersistence().close(input);
        runtime.hotState!.updateAccountSettledBalance(
          ids.activeAccountId,
          settled.balance,
          settled.realizedPnl,
        );
        return settled;
      });
      await entry;
      instant = new Date("2026-09-03T00:00:00Z");
      await expect(liveRisk.rollAllAccountsAtBoundary(instant)).rejects.toBeInstanceOf(
        EngineRuntimeUnavailableError,
      );
      await setDatabaseRiskClock(testDatabase, instant);
      await blocker.query("COMMIT");
      await expect(admitted).rejects.toThrow();
      expect(runtime.status()).toMatchObject({ phase: "RECONCILIATION_FAILED", ready: false });
      expect(runtime.hotState?.requireAccount(ids.activeAccountId)).toMatchObject({
        balance: "100100.00000000",
        dailyRiskState: { brokerTradingDay: "2026-09-02" },
      });
      const events = await testDatabase.client.query(
        "SELECT sequence::text,event_type FROM account_events WHERE trading_account_id=$1 ORDER BY sequence",
        [ids.activeAccountId],
      );
      expect(events.rows).toEqual([{ sequence: "3", event_type: "RuntimeFixture" }]);
      const days = await testDatabase.client.query(
        "SELECT broker_trading_day::text FROM daily_risk_states WHERE trading_account_id=$1 ORDER BY broker_trading_day",
        [ids.activeAccountId],
      );
      expect(days.rows).toEqual([
        { broker_trading_day: "2026-09-01" },
        { broker_trading_day: "2026-09-02" },
      ]);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      if (admitted !== undefined) await admitted.catch(() => undefined);
      await runtime.stop();
    }
  });

  it("hydrates only operational accounts and rebuilds durable hot state", async () => {
    const ids = await seedRuntimeState();
    const repository = new PostgresEngineHydrationRepository(testDatabase.client);
    const snapshot = await repository.load();

    expect(snapshot.accounts).toHaveLength(1);
    expect(snapshot.accounts[0]).toMatchObject({
      id: ids.activeAccountId,
      userId: ids.userId,
      status: "ACTIVE",
      riskAvailability: "UNAVAILABLE",
      riskAsOf: null,
      ruleSnapshotVersion: 2,
      version: 7n,
      nextEventSequence: 4n,
      dailyRiskState: { brokerTradingDay: "2026-09-02", ruleSnapshotVersion: 2 },
      drawdownState: { drawdownType: "TRAILING_BALANCE", version: 3n },
    });
    expect(snapshot.accounts[0]?.positions[0]).toMatchObject({
      id: ids.positionId,
      openVolume: "0.75000000",
      requiredMargin: "2750.00000000",
      version: 4n,
    });
    expect(snapshot.accounts[0]?.pendingOrders[0]).toMatchObject({
      id: ids.orderId,
      orderType: "STOP",
      version: 5n,
    });
    expect(snapshot.accounts.some((account) => account.id === ids.archivedAccountId)).toBe(false);

    const runtime = new EngineRuntime(
      "engine-integration",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),

      { now: () => new Date(NOW) },
    );
    expect(await runtime.start()).toMatchObject({
      phase: "READY",
      ready: true,
      accountCount: 1,
      positionCount: 1,
      pendingOrderCount: 1,
      symbolCount: 2,
    });
    await runtime.stop();
  });

  it("allows exactly one active Engine owner and releases ownership on shutdown", async () => {
    const first = new PostgresSingleEngineOwnership(testDatabase.client);
    const second = new PostgresSingleEngineOwnership(testDatabase.client);

    expect(await first.acquire()).toBe(true);
    expect(await second.acquire()).toBe(false);
    await first.release();
    expect(await second.acquire()).toBe(true);
    await second.release();
  });

  it("keeps PostgreSQL ownership until accepted account work drains", async () => {
    const ids = await seedRuntimeState();
    const repository = new PostgresEngineHydrationRepository(testDatabase.client);
    const runtime = new EngineRuntime(
      "engine-draining-owner",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),

      { now: () => new Date(NOW) },
    );
    await runtime.start();
    let finishCommand: (() => void) | undefined;
    const commandGate = new Promise<void>((resolve) => {
      finishCommand = resolve;
    });
    const command = runtime.executeAccountCommand(ids.activeAccountId, async () => {
      await commandGate;
    });
    await Promise.resolve();

    const stopped = runtime.stop();
    expect(runtime.status()).toMatchObject({ phase: "STOPPING", ready: false });
    const blockedRuntime = new EngineRuntime(
      "engine-blocked-during-drain",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),

      { now: () => new Date(NOW) },
    );
    expect(await blockedRuntime.start()).toMatchObject({
      phase: "OWNERSHIP_UNRESOLVED",
      ready: false,
    });

    finishCommand?.();
    await command;
    await stopped;

    const successorRuntime = new EngineRuntime(
      "engine-successor-after-drain",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),

      { now: () => new Date(NOW) },
    );
    expect(await successorRuntime.start()).toMatchObject({ phase: "READY", ready: true });
    await successorRuntime.stop();
  });
  it("rehydrates current-day durable daily rollover events without losing positions or pending orders", async () => {
    const ids = await seedRuntimeState();
    const repository = new PostgresEngineHydrationRepository(testDatabase.client);
    const runtime = new EngineRuntime(
      "rollover-reload",
      repository,
      new PostgresSingleEngineOwnership(testDatabase.client),
      readyMarketData(),

      { now: () => new Date(NOW) },
    );
    await runtime.start();
    try {
      await testDatabase.client.query("UPDATE trading_accounts SET version=version+1 WHERE id=$1", [
        ids.activeAccountId,
      ]);
      await testDatabase.client.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES($1,'DailyRiskRolledOver','TradingAccount',$2,$3::jsonb,$4,$4,0)",
        [
          randomUUID(),
          ids.activeAccountId,
          JSON.stringify({ tradingAccountId: ids.activeAccountId }),
          NOW,
        ],
      );
      const lifecycle = new EngineAccountLifecycleService(
        testDatabase.client,
        runtime,
        repository,
        { now: () => NOW },
      );
      expect(await lifecycle.poll()).toMatchObject({ claimed: 1, added: 1, completed: 1 });
      expect(runtime.hotState?.requireAccount(ids.activeAccountId)).toMatchObject({
        version: 8n,
        dailyRiskState: {
          brokerTradingDay: "2026-09-02",
          dailyReference: "100100.00000000",
          dailyFloor: "95095.00000000",
        },
        positions: [{ id: ids.positionId }],
        pendingOrders: [{ id: ids.orderId }],
      });
      expect(await lifecycle.poll()).toMatchObject({ claimed: 0, completed: 0 });
      await testDatabase.client.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES($1,'DailyRiskRolledOver','TradingAccount',$2,$3::jsonb,$4,$4,0)",
        [
          randomUUID(),
          ids.activeAccountId,
          JSON.stringify({ tradingAccountId: ids.activeAccountId, utcDay: "2026-09-01" }),
          NOW,
        ],
      );
      expect(await lifecycle.poll()).toMatchObject({ claimed: 1, completed: 1 });
      expect(runtime.hotState?.requireAccount(ids.activeAccountId)).toMatchObject({
        version: 8n,
        dailyRiskState: {
          brokerTradingDay: "2026-09-02",
          dailyReference: "100100.00000000",
          dailyFloor: "95095.00000000",
        },
        positions: [{ id: ids.positionId }],
        pendingOrders: [{ id: ids.orderId }],
      });
    } finally {
      await runtime.stop();
    }
  });

  // PV-ROLLING-MODEL-002 Phase 4 (U2, OI-8): hydration must keep every account that has a
  // lifecycle duty, because Phase 3 writes no trading_accounts.status projection.
  async function seedLifecycleDuty(
    ids: Awaited<ReturnType<typeof seedRuntimeState>>,
    cause: "ACCOUNT_TERMINATION" | "SUBSCRIPTION_EXPIRY",
  ) {
    const fundedId = await plantFundedAccount(
      testDatabase.client,
      { userId: ids.userId, size: "100000.00000000" },
      NOW,
    );
    await testDatabase.client.query(
      `INSERT INTO funded_account_instances
         (id,funded_account_id,trading_account_id,instance_number,status,started_at)
       VALUES ($1,$2,$3,1,'ACTIVE',$4)`,
      [randomUUID(), fundedId, ids.activeAccountId, NOW],
    );
    const lifecycleId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO account_lifecycles (id, scope, funded_account_id, state, version)
       VALUES ($1, 'FUNDED', $2, 'PENDING_ACTIVATION', 0)`,
      [lifecycleId, fundedId],
    );
    await testDatabase.client.query(
      "INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal) VALUES ($1, $2, 1)",
      [ids.activeAccountId, lifecycleId],
    );
    await testDatabase.client.query(
      `UPDATE account_lifecycles
          SET state='OPEN', activated_at=$2::timestamptz,
              inactivity_deadline_at=$2::timestamptz + interval '240 hours', version=version+1
        WHERE id=$1`,
      [lifecycleId, new Date(NOW.getTime() - 48 * 3_600_000)],
    );
    if (cause === "ACCOUNT_TERMINATION") {
      await testDatabase.client.query(
        `UPDATE account_lifecycles SET state='PERMANENTLY_CLOSED', terminal_effective_at=$2,
                terminal_recorded_at=$3, terminal_reasons=ARRAY['RISK_BREACH']::text[],
                version=version+1 WHERE id=$1`,
        [lifecycleId, new Date(NOW.getTime() - 3_600_000), NOW],
      );
    }
    const intentId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO account_liquidation_intents
         (id,lifecycle_id,trading_account_id,cause,source_generation_key,required_at,available_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        intentId,
        lifecycleId,
        ids.activeAccountId,
        cause,
        `gen-${intentId}`,
        new Date(NOW.getTime() - 60_000),
        NOW,
      ],
    );
    return { lifecycleId, intentId };
  }

  it.each([
    [
      "HYD-1 a PERMANENTLY_CLOSED lifecycle with an unreconciled ACCOUNT_TERMINATION intent",
      "ACCOUNT_TERMINATION",
    ],
    [
      "HYD-2 an expired-coverage account with an unreconciled SUBSCRIPTION_EXPIRY intent",
      "SUBSCRIPTION_EXPIRY",
    ],
  ] as const)("%s rehydrates after a simulated restart with its exposure", async (_name, cause) => {
    const ids = await seedRuntimeState(true);
    const duty = await seedLifecycleDuty(ids, cause);
    const startedWith: string[][] = [];
    const market = () => ({
      ...readyMarketData(),
      start: (symbols: readonly string[]) => {
        startedWith.push([...symbols].sort());
        return Promise.resolve();
      },
    });
    const first = new EngineRuntime(
      "hydration-first",
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      market(),
      { now: () => new Date(NOW) },
    );
    expect(await first.start()).toMatchObject({ accountCount: 1, positionCount: 1 });
    await first.stop();
    // Restart: a new runtime against the same database.
    const second = new EngineRuntime(
      "hydration-second",
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      market(),
      { now: () => new Date(NOW) },
    );
    try {
      expect(await second.start()).toMatchObject({
        phase: "READY",
        accountCount: 1,
        positionCount: 1,
        pendingOrderCount: 1,
      });
      const account = second.hotState!.requireAccount(ids.activeAccountId);
      expect(account.positions.map((position) => position.id)).toEqual([ids.positionId]);
      expect(account.pendingOrders.map((order) => order.id)).toEqual([ids.orderId]);
      expect(startedWith.at(-1)).toEqual(["EURUSD", "GBPUSD"]);
      // The duty itself is untouched by hydration.
      const intent = await testDatabase.client.query<{ state: string }>(
        "SELECT state FROM account_liquidation_intents WHERE id=$1",
        [duty.intentId],
      );
      expect(intent.rows[0]!.state).toBe("REQUIRED");
    } finally {
      await second.stop();
    }
  });

  it("PF-03 a clean account whose symbol the market-data registry rejects is quarantined alone, durably", async () => {
    const ids = await seedRuntimeState();
    const healthyId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
          equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
          status, rule_snapshot, rule_snapshot_version, created_at, updated_at, activated_at, version)
       VALUES ($1, $2, 'PF-D29-HEALTHY', 'CHALLENGE', 'USD', '100000', '100000', '100000', '0',
               '0', '0', 'ACTIVE', '{"dailyLossPercent":"5"}'::jsonb, 2, $3, $3, $3, 1)`,
      [healthyId, ids.userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       VALUES ($1, $2, '2026-09-02', '100000', '100000', '100000', '95000', 'STARTING_BALANCE', $3, 2)`,
      [randomUUID(), healthyId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id, drawdown_type, highest_balance, reference_balance,
          current_floor, rule_percent, updated_at, version)
       VALUES ($1, 'TRAILING_BALANCE', '100000', NULL, '90000', '10', $2, 1)`,
      [healthyId, NOW],
    );
    // The real registry predicate: this Engine is configured without GBPUSD (the STOP order).
    const registry = createLaunchSymbolRegistry();
    const real = new EngineMarketData({
      provider: new MockMarketDataProvider(),
      registry,
      configuredCanonicalSymbols: ["EURUSD"],
      quoteStore: new QuoteStore({
        canonicalSymbols: ["EURUSD"],
        staleAfterMillisecondsBySymbol: { EURUSD: 30_000 },
        futureToleranceMilliseconds: 5_000,
        maximumSpreadBasisPoints: "100",
        maximumJumpBasisPoints: "1000",
      }),
      clock: new SystemClock(),
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 8_000,
    });
    const marketData = {
      ...readyMarketData(),
      acceptsRequiredSymbol: (symbol: string) => real.acceptsRequiredSymbol(symbol),
      updateRequiredSymbols: (symbols: readonly string[]) => real.updateRequiredSymbols(symbols),
    };
    const rejection = {
      code: "ACCOUNT_SNAPSHOT_INCONSISTENT",
      tradingAccountId: ids.activeAccountId,
      reason: "MARKET_DATA_REQUIREMENT_REJECTED",
    };
    const runtime = new EngineRuntime(
      "engine-integration",
      new PostgresEngineHydrationRepository(testDatabase.client),
      new PostgresSingleEngineOwnership(testDatabase.client),
      marketData,
      { now: () => new Date(NOW) },
      new PostgresUtcRiskBoundary(testDatabase.client),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await runtime.start()).toMatchObject({ phase: "READY", ready: true });
      expect(runtime.status().reconciliationIssues).toEqual([rejection]);
      expect(runtime.isAccountQuarantined(ids.activeAccountId)).toBe(true);
      expect(runtime.isAccountQuarantined(healthyId)).toBe(false);
      const authority = async (id: string) =>
        (
          await testDatabase.client.query<{ status: string; blocked_reason: string | null }>(
            "SELECT status,blocked_reason FROM account_day_authorities WHERE trading_account_id=$1",
            [id],
          )
        ).rows[0];
      expect(await authority(ids.activeAccountId)).toEqual({
        status: "BLOCKED",
        blocked_reason: "MARKET_DATA_REQUIREMENT_REJECTED",
      });
      expect((await authority(healthyId))?.status).toBe("OPEN");
      // The next UTC full pass completes too; the durable block now keeps the account
      // quarantined with the same reason, and only that account.
      await expect(runtime.reconcileDailyBoundary()).resolves.toMatchObject({ phase: "READY" });
      expect(runtime.status().reconciliationIssues).toEqual([
        expect.objectContaining({
          tradingAccountId: ids.activeAccountId,
          reason: "MARKET_DATA_REQUIREMENT_REJECTED",
        }),
      ]);
      expect(runtime.isAccountQuarantined(healthyId)).toBe(false);
    } finally {
      errors.mockRestore();
      await runtime.stop();
    }
  });
});
