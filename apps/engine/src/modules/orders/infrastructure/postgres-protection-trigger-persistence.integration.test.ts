import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { AcceptedTickPipeline, EngineMarketData } from "../../market-data/application/index.js";
import { QuoteStore } from "../../market-data/domain/index.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
} from "../../risk/application/challenge-risk-use-cases.js";
import { LiveRiskService } from "../../risk/application/live-risk-service.js";
import { DrizzleChallengeRiskPersistence } from "../../risk/infrastructure/drizzle-challenge-risk-persistence.js";
import { UtcEvaluationCalendar } from "../../risk/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { PostgresEngineHydrationRepository } from "../../runtime/infrastructure/postgres-engine-hydration.js";
import { PostgresSingleEngineOwnership } from "../../runtime/infrastructure/postgres-engine-ownership.js";
import { PositionCloseService } from "../application/position-close-service.js";
import { PositionProtectionService } from "../application/position-protection-service.js";
import { ProtectionModificationError } from "../domain/protection-modification.js";
import { PostgresExecutionPersistence } from "./postgres-execution-persistence.js";
import { PostgresOrderPersistence } from "./postgres-order-persistence.js";
import { PostgresPositionClosePersistence } from "./postgres-position-close-persistence.js";
import { PostgresProtectionModification } from "./postgres-protection-modification.js";
import {
  PostgresProtectionTriggerPersistence,
  PROTECTION_TRIGGER_SCOPE,
} from "./postgres-protection-trigger-persistence.js";

// Wednesday inside the fixture's verified EURUSD session.
const NOW = new Date("2026-10-14T12:00:00.000Z");
const DAY = "2026-10-14";
const STOP_TOUCH = { bid: "1.0940", ask: "1.0942" };
const REBOUND = { bid: "1.1050", ask: "1.1052" };

describe("durable SL/TP obligations against PostgreSQL", () => {
  let db: IsolatedTestDatabase;
  let accountId: string;
  let subscriptionId: string;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
  }, 30_000);

  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(db);
    await db.client.query("TRUNCATE instrument_session_schedules CASCADE", []);
    await setDatabaseRiskClock(db, NOW);
    const userId = randomUUID();
    accountId = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,997001,$2,$2,'ACTIVE',$3,$3)",
      [userId, `${userId}@protection.test`, NOW],
    );
    // Insertion provisions an OPEN account-day authority for the database risk clock day.
    // Current products use EOD_CLOSED_BALANCE, which keeps verified daily evidence immutable.
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE","dailyReferenceMode":"EOD_CLOSED_BALANCE"}',1,$3,$3,$3)`,
      [accountId, userId, NOW],
    );
    subscriptionId = await seedWeeklyTradingFixture(db, accountId, NOW, ["EURUSD"]);
    await db.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,$3,100000,100000,100000,98000,'STARTING_BALANCE',$4,1)`,
      [randomUUID(), accountId, DAY, NOW],
    );
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at) VALUES($1,'TRAILING_BALANCE',100000,96000,4,$2)",
      [accountId, NOW],
    );
  });

  async function openPosition(stopLoss = "1.0950", takeProfit = "1.1200"): Promise<string> {
    const order = await new PostgresOrderPersistence(db.client).createOrReplay({
      id: randomUUID(),
      command: {
        accountId,
        clientCommandId: randomUUID(),
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
        requestedPrice: null,
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: 0n,
      status: "ACCEPTED",
      createdAt: NOW,
    });
    const positionId = randomUUID();
    await new PostgresExecutionPersistence(db.client).persistOpeningExecution({
      accountId,
      orderId: order.order.id,
      expectedOrderStatus: "ACCEPTED",
      executionId: randomUUID(),
      positionId,
      rawProviderBid: "1.1",
      rawProviderAsk: "1.1",
      effectiveBid: "1.1",
      effectiveAsk: "1.1",
      spreadMarkupPoints: "0",
      slippageCategory: "MARKET",
      slippagePoints: "0",
      baseExecutionPrice: "1.1",
      executionPrice: "1.1",
      commission: "0",
      swap: "0",
      provider: "mock-provider",
      providerTimestamp: NOW,
      executedAt: NOW,
      requiredMargin: "100",
      policy: { maxOpenPositions: null, hedgingRestricted: false },
    });
    await db.client.query(
      "UPDATE positions SET stop_loss=$2,take_profit=$3,version=version+1 WHERE id=$1",
      [positionId, stopLoss, takeProfit],
    );
    return positionId;
  }

  function quote(bid: string, ask: string) {
    return {
      providerId: "mock-provider",
      feedInstanceId: "mock-1",
      normalizedSequence: "7",
      bid,
      ask,
      providerTimestamp: NOW.toISOString(),
      receivedTimestamp: NOW.toISOString(),
      marketState: "OPEN" as const,
    };
  }

  async function count(sql: string, parameters: readonly unknown[]): Promise<number> {
    return Number((await db.client.query<{ n: string }>(sql, parameters)).rows[0]!.n);
  }

  async function obligationRows() {
    return (
      await db.client.query<{ status: string; response_snapshot: Record<string, unknown> }>(
        "SELECT status,response_snapshot FROM idempotency_records WHERE scope=$1",
        [PROTECTION_TRIGGER_SCOPE],
      )
    ).rows;
  }

  async function financialCounts(positionId: string) {
    return {
      closingExecutions: await count(
        "SELECT count(*)::text AS n FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN'",
        [positionId],
      ),
      settlementMutations: await count(
        "SELECT count(*)::text AS n FROM balance_mutations WHERE trading_account_id=$1 AND source_type='TRADE_SETTLEMENT'",
        [accountId],
      ),
      settlementEvents: await count(
        "SELECT count(*)::text AS n FROM account_events WHERE trading_account_id=$1 AND event_type='PositionSettlementRecorded'",
        [accountId],
      ),
      settlementOutbox: await count(
        "SELECT count(*)::text AS n FROM outbox_messages WHERE event_type='PositionSettlementRecorded'",
        [],
      ),
      closeRecords: await count(
        "SELECT count(*)::text AS n FROM idempotency_records WHERE scope='TRADING_POSITION_CLOSE'",
        [],
      ),
    };
  }

  function closePersistence() {
    return new PostgresPositionClosePersistence(
      db.client,
      new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
    );
  }

  /** Real main.ts composition with PostgreSQL authority; only the provider is a mock feed. */
  function engine(
    options: {
      readonly persistence?: PostgresPositionClosePersistence;
      readonly dailyRiskRecovery?: { recover(): Promise<void> };
      readonly symbols?: readonly string[];
    } = {},
  ) {
    let now = NOW.getTime();
    const clock = { now: () => new Date(now) };
    const provider = new MockMarketDataProvider();
    const symbols = options.symbols ?? ["EURUSD"];
    const marketData = new EngineMarketData({
      provider,
      clock,
      registry: createLaunchSymbolRegistry(),
      configuredCanonicalSymbols: symbols,
      quoteStore: new QuoteStore({
        canonicalSymbols: symbols,
        staleAfterMillisecondsBySymbol: Object.fromEntries(
          symbols.map((symbol) => [symbol, 30_000]),
        ),
        futureToleranceMilliseconds: 5_000,
        maximumSpreadBasisPoints: "100",
        maximumJumpBasisPoints: "1000",
      }),
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 8_000,
      onAcceptedTick: (accepted, capability): Promise<void> =>
        pipeline.onAcceptedTick(accepted, capability),
    });
    const runtime = new EngineRuntime(
      randomUUID(),
      new PostgresEngineHydrationRepository(db.client),
      new PostgresSingleEngineOwnership(db.client),
      marketData,
      clock,
      options.dailyRiskRecovery,
    );
    const challengeRisk = new DrizzleChallengeRiskPersistence(db.client);
    const liveRisk = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: new UtcEvaluationCalendar(),
      dailyRollover: new ApplyChallengeDailyRollover(challengeRisk),
      breachClaim: new ClaimChallengeTerminalBreach(challengeRisk),
      clock,
      createId: randomUUID,
    });
    const closes = new PositionCloseService(
      runtime,
      marketData,
      liveRisk,
      options.persistence ?? closePersistence(),
      { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
      clock,
    );
    const protection = new PositionProtectionService(
      runtime,
      closes,
      new PostgresProtectionTriggerPersistence(db.client),
      { quotes: marketData, clock },
    );
    runtime.registerRecoveryParticipant(protection);
    const pipeline = new AcceptedTickPipeline({
      pendingTriggers: { onAcceptedTick: () => Promise.resolve() },
      executionRecovery: { recoverAcceptedTick: () => Promise.resolve() },
      positionProtection: protection,
      liveRisk,
      realtime: {
        publishAccountRisk: () => undefined,
        publishAccountStatus: () => undefined,
        publishRiskBreach: () => undefined,
        publishQuote: () => undefined,
      },
    });
    const emit = (bid: string, ask: string, symbol = "EURUSD") =>
      provider.emitTick({
        symbol,
        rawSymbol: symbol,
        bid,
        ask,
        providerTimestamp: new Date(now).toISOString(),
        receivedTimestamp: new Date(now).toISOString(),
        marketState: "OPEN",
      });
    const start = async () => {
      await runtime.start();
      await emit("1.1000", "1.1002");
      await runtime.refreshReadiness();
      expect(runtime.status()).toMatchObject({ phase: "READY", ready: true });
    };
    const advance = (milliseconds: number) => {
      now += milliseconds;
    };
    return { advance, closes, emit, marketData, protection, runtime, start };
  }

  it("captures exactly one obligation under concurrency from durable levels only", async () => {
    const positionId = await openPosition();
    const triggers = new PostgresProtectionTriggerPersistence(db.client);
    const request = {
      accountId,
      positionId,
      symbol: "EURUSD",
      quote: quote(STOP_TOUCH.bid, STOP_TOUCH.ask),
      observedAt: NOW,
    };

    expect(await triggers.capture({ ...request, quote: quote(REBOUND.bid, REBOUND.ask) })).toEqual({
      outcome: "NOT_TRIGGERED",
      reason: "PROTECTION_NOT_TOUCHED",
    });
    const results = await Promise.all(Array.from({ length: 6 }, () => triggers.capture(request)));
    expect(results.filter((result) => result.outcome === "CAPTURED")).toHaveLength(1);
    expect(results.filter((result) => result.outcome === "PENDING")).toHaveLength(5);
    const rows = await obligationRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "IN_PROGRESS",
      response_snapshot: {
        accountId,
        positionId,
        reason: "STOP_LOSS",
        protectionLevel: "1.09500000",
        triggeringPositionVersion: "1",
        openVolumeAtTrigger: "1.00000000",
        quote: { bid: "1.0940", feedInstanceId: "mock-1", normalizedSequence: "7" },
      },
    });
    expect(
      (
        await db.client.query<{ expires_at: Date | null }>(
          "SELECT expires_at FROM idempotency_records WHERE scope=$1",
          [PROTECTION_TRIGGER_SCOPE],
        )
      ).rows[0]!.expires_at,
    ).toBeNull();
    expect((await triggers.listUnresolved()).map((item) => item.evidence.positionId)).toEqual([
      positionId,
    ]);
  });

  it("completes an obligation only after PostgreSQL proves the position flat", async () => {
    const positionId = await openPosition();
    const triggers = new PostgresProtectionTriggerPersistence(db.client);
    const captured = await triggers.capture({
      accountId,
      positionId,
      symbol: "EURUSD",
      quote: quote(STOP_TOUCH.bid, STOP_TOUCH.ask),
      observedAt: NOW,
    });
    expect(captured.outcome).toBe("CAPTURED");
    const key = `${accountId}:${positionId}`;

    await expect(
      triggers.resolve(key, positionId, { kind: "POSITION_FLAT", resolvedAt: NOW }),
    ).resolves.toBe("NOT_FLAT");
    expect((await obligationRows())[0]!.status).toBe("IN_PROGRESS");
    // A touched SL/TP is irrevocable while its close obligation is pending.
    await expect(
      new PostgresProtectionModification(db.client).modify(
        {
          accountId,
          userId: (
            await db.client.query<{ user_id: string }>(
              "SELECT user_id FROM trading_accounts WHERE id=$1",
              [accountId],
            )
          ).rows[0]!.user_id,
          positionId,
          clientCommandId: randomUUID(),
          stopLoss: "1.0800",
        },
        () => "1.1000",
        NOW,
      ),
    ).rejects.toEqual(
      new ProtectionModificationError(
        "POSITION_NOT_OPEN",
        "A triggered protective close is pending for this position",
      ),
    );
    await closePersistence().close({
      accountId,
      positionId,
      clientCommandId: "manual-flatten",
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: "0",
      expectedPositionVersion: 1n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.1",
      rawProviderAsk: "1.1",
      effectiveBid: "1.1",
      effectiveAsk: "1.1",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.1",
      executionPrice: "1.1",
      closingCommission: "0",
      provider: "mock-provider",
      providerTimestamp: NOW,
      executedAt: NOW,
      reason: "MANUAL",
    });
    await expect(
      triggers.resolve(key, positionId, { kind: "POSITION_FLAT", resolvedAt: NOW }),
    ).resolves.toBe("RESOLVED");
    await expect(
      triggers.resolve(key, positionId, { kind: "POSITION_FLAT", resolvedAt: NOW }),
    ).resolves.toBe("ALREADY_RESOLVED");
    expect((await obligationRows())[0]).toMatchObject({
      status: "COMPLETED",
      response_snapshot: { resolution: { kind: "POSITION_FLAT" } },
    });
    expect(await triggers.listUnresolved()).toEqual([]);
  });

  it("settles a normal SL through the real Engine with one durable financial effect", async () => {
    const positionId = await openPosition();
    const test = engine();
    try {
      await test.start();
      await test.emit(STOP_TOUCH.bid, STOP_TOUCH.ask);

      expect(await financialCounts(positionId)).toEqual({
        closingExecutions: 1,
        settlementMutations: 1,
        settlementEvents: 1,
        settlementOutbox: 1,
        closeRecords: 1,
      });
      expect(
        (
          await db.client.query(
            "SELECT execution_type,close_reason,provider_reference,raw_provider_bid::text AS bid FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN'",
            [positionId],
          )
        ).rows,
      ).toEqual([
        {
          execution_type: "SL",
          close_reason: "STOP_LOSS",
          provider_reference: `protection:${positionId}:1:STOP_LOSS`,
          bid: "1.09400000",
        },
      ]);
      expect(await obligationRows()).toMatchObject([
        { status: "COMPLETED", response_snapshot: { resolution: { kind: "SETTLED" } } },
      ]);
      expect(test.marketData.status()).toMatchObject({ accepting: true, processingHealthy: true });
    } finally {
      await test.runtime.stop();
    }
  });

  it("keeps a RECONCILING refusal durable across restart and settles once at a fresh quote", async () => {
    const positionId = await openPosition();
    let release!: () => void;
    let recoveries = 0;
    const first = engine({
      dailyRiskRecovery: {
        recover: () =>
          ++recoveries === 1
            ? Promise.resolve()
            : new Promise<void>((resolve) => (release = resolve)),
      },
    });
    try {
      await first.start();
      const reconciliation = first.runtime.reconcileDailyBoundary();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(first.runtime.status().phase).toBe("RECONCILING");
      await first.emit(STOP_TOUCH.bid, STOP_TOUCH.ask);
      expect(first.marketData.status()).toMatchObject({
        accepting: true,
        processingHealthy: true,
        statistics: expect.objectContaining({ processingFailures: 0 }) as unknown,
      });
      expect((await obligationRows()).map((row) => row.status)).toEqual(["IN_PROGRESS"]);
      expect((await financialCounts(positionId)).closingExecutions).toBe(0);
      // Crash before recovery: the in-memory process is discarded without draining.
      first.runtime.beginStopping();
      release();
      await reconciliation.catch(() => undefined);
    } finally {
      await first.runtime.stop();
    }

    const restarted = engine();
    try {
      await restarted.runtime.start();
      expect(restarted.protection.statistics().pendingObligations).toBe(1);
      // The price rebounded above the stop; the restored obligation still closes once.
      await restarted.emit(REBOUND.bid, REBOUND.ask);
      await restarted.runtime.refreshReadiness();
      await Promise.all([restarted.protection.drainAll(), restarted.protection.drainAll()]);
      expect(await financialCounts(positionId)).toEqual({
        closingExecutions: 1,
        settlementMutations: 1,
        settlementEvents: 1,
        settlementOutbox: 1,
        closeRecords: 1,
      });
      expect(
        (
          await db.client.query<{ bid: string; balance: string }>(
            "SELECT e.raw_provider_bid::text AS bid,t.balance::text AS balance FROM trade_executions e JOIN trading_accounts t ON t.id=e.trading_account_id WHERE e.position_id=$1 AND e.execution_type<>'OPEN'",
            [positionId],
          )
        ).rows,
      ).toEqual([{ bid: "1.10500000", balance: "100500.00000000" }]);
      expect(await obligationRows()).toMatchObject([
        {
          status: "COMPLETED",
          response_snapshot: {
            quote: { bid: "1.094" },
            resolution: { kind: "SETTLED", closeCommandId: `protection:${positionId}:1:STOP_LOSS` },
          },
        },
      ]);
    } finally {
      await restarted.runtime.stop();
    }
  });

  it("restores a missing hot owner from PostgreSQL and settles its obligation once (PV-FINAL-P1-003)", async () => {
    const positionId = await openPosition();
    let release!: () => void;
    let recoveries = 0;
    const first = engine({
      dailyRiskRecovery: {
        recover: () =>
          ++recoveries === 1
            ? Promise.resolve()
            : new Promise<void>((resolve) => (release = resolve)),
      },
    });
    try {
      await first.start();
      const reconciliation = first.runtime.reconcileDailyBoundary();
      await new Promise<void>((resolve) => setImmediate(resolve));
      await first.emit(STOP_TOUCH.bid, STOP_TOUCH.ask);
      expect((await obligationRows()).map((row) => row.status)).toEqual(["IN_PROGRESS"]);
      first.runtime.beginStopping();
      release();
      await reconciliation.catch(() => undefined);
    } finally {
      await first.runtime.stop();
    }

    const restarted = engine();
    try {
      // No quote yet: mandatory recovery verifies the owner and leaves a typed, owned deferral.
      expect(await restarted.runtime.start()).toMatchObject({
        phase: "READY",
        recovery: "COMPLETE",
      });
      expect(restarted.protection.statistics().pendingObligations).toBe(1);
      // Hot state loses the owner while PostgreSQL still proves ACTIVE open exposure.
      restarted.runtime.hotState!.removeAccount(accountId);

      await restarted.emit(REBOUND.bid, REBOUND.ask);
      expect(restarted.protection.statistics()).toMatchObject({
        pendingObligations: 0,
        ownerRestorations: 1,
        ownerDivergences: 0,
        settled: 1,
      });
      expect(restarted.runtime.hotState!.getAccount(accountId)?.positions).toEqual([]);
      await Promise.all([restarted.protection.drainAll(), restarted.protection.drainAll()]);
      expect(await financialCounts(positionId)).toEqual({
        closingExecutions: 1,
        settlementMutations: 1,
        settlementEvents: 1,
        settlementOutbox: 1,
        closeRecords: 1,
      });
      expect(await obligationRows()).toMatchObject([
        {
          status: "COMPLETED",
          response_snapshot: {
            resolution: { kind: "SETTLED", closeCommandId: `protection:${positionId}:1:STOP_LOSS` },
          },
        },
      ]);
      expect(restarted.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    } finally {
      await restarted.runtime.stop();
    }
  });

  it("resolves a lost settlement acknowledgment through the same close identity", async () => {
    const positionId = await openPosition();
    class LostResponsePersistence extends PostgresPositionClosePersistence {
      lost = false;
      override async close(input: Parameters<PostgresPositionClosePersistence["close"]>[0]) {
        const result = await super.close(input);
        if (!this.lost) {
          this.lost = true;
          throw new Error("synthetic response loss after real COMMIT");
        }
        return result;
      }
    }
    const test = engine({
      persistence: new LostResponsePersistence(
        db.client,
        new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
      ),
    });
    try {
      await test.start();
      await test.emit(STOP_TOUCH.bid, STOP_TOUCH.ask);
      expect(test.marketData.status().statistics.processingFailures).toBe(0);
      expect((await obligationRows()).map((row) => row.status)).toEqual(["IN_PROGRESS"]);
      expect((await financialCounts(positionId)).closingExecutions).toBe(1);
      expect(test.runtime.hotState!.requireAccount(accountId).positions).toHaveLength(1);

      // Inside the persistence backoff nothing is retried.
      await test.protection.drainAll();
      expect(test.protection.statistics().pendingObligations).toBe(1);
      // After it, the same close identity replays the committed settlement exactly once.
      test.advance(1_000);
      await expect(test.protection.drainAll()).resolves.toMatchObject({ settled: 1 });
      expect(await financialCounts(positionId)).toEqual({
        closingExecutions: 1,
        settlementMutations: 1,
        settlementEvents: 1,
        settlementOutbox: 1,
        closeRecords: 1,
      });
      expect(test.runtime.hotState!.requireAccount(accountId).positions).toEqual([]);
      expect(await obligationRows()).toMatchObject([
        { status: "COMPLETED", response_snapshot: { resolution: { kind: "SETTLED" } } },
      ]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("closes only the remaining volume after a manual partial close races the trigger", async () => {
    const positionId = await openPosition();
    const test = engine();
    try {
      await test.start();
      const triggers = new PostgresProtectionTriggerPersistence(db.client);
      await triggers.capture({
        accountId,
        positionId,
        symbol: "EURUSD",
        quote: quote(STOP_TOUCH.bid, STOP_TOUCH.ask),
        observedAt: NOW,
      });
      await test.protection.load();
      await test.closes.close({
        accountId,
        positionId,
        clientCommandId: "manual-partial",
        volume: "0.4",
        reason: "MANUAL",
      });
      await test.protection.drainAll();

      expect(
        (
          await db.client.query(
            "SELECT volume::text AS volume,close_reason,provider_reference FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN' ORDER BY executed_at,created_at,close_reason",
            [positionId],
          )
        ).rows,
      ).toEqual(
        expect.arrayContaining([
          { volume: "0.40000000", close_reason: "MANUAL", provider_reference: "manual-partial" },
          {
            volume: "0.60000000",
            close_reason: "STOP_LOSS",
            provider_reference: `protection:${positionId}:2:STOP_LOSS`,
          },
        ]),
      );
      expect(
        (
          await db.client.query<{ status: string; open_volume: string }>(
            "SELECT status,open_volume::text AS open_volume FROM positions WHERE id=$1",
            [positionId],
          )
        ).rows[0],
      ).toEqual({ status: "CLOSED", open_volume: "0.00000000" });
      expect((await obligationRows()).map((row) => row.status)).toEqual(["COMPLETED"]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("settles a latched SL while the weekly subscription is billing-locked", async () => {
    const positionId = await openPosition();
    await db.client.query(
      "UPDATE weekly_subscriptions SET billing_state='FUNDED_LOCKED' WHERE id=$1",
      [subscriptionId],
    );
    const test = engine();
    try {
      await test.start();
      await test.emit(STOP_TOUCH.bid, STOP_TOUCH.ask);
      expect((await financialCounts(positionId)).closingExecutions).toBe(1);
      expect((await obligationRows()).map((row) => row.status)).toEqual(["COMPLETED"]);
    } finally {
      await test.runtime.stop();
    }
  });

  it("escalates a settlement invariant to fail-closed without losing the obligation", async () => {
    const positionId = await openPosition();
    const test = engine();
    try {
      await test.start();
      // Fault injection after hydration: the opening execution evidence disappears.
      await db.client.query(
        "DELETE FROM trade_executions WHERE position_id=$1 AND execution_type='OPEN'",
        [positionId],
      );
      await expect(test.emit(STOP_TOUCH.bid, STOP_TOUCH.ask)).rejects.toMatchObject({
        code: "PERSISTENCE_FAILURE",
      });
      expect(test.marketData.status()).toMatchObject({
        accepting: false,
        processingHealthy: false,
        statistics: expect.objectContaining({ processingFailures: 1 }) as unknown,
      });
      expect((await obligationRows()).map((row) => row.status)).toEqual(["IN_PROGRESS"]);
      expect((await financialCounts(positionId)).closingExecutions).toBe(0);
    } finally {
      await test.runtime.stop();
    }
  });

  it("settles a healthy account's SL through PostgreSQL while an unrelated US500 dependency is stale", async () => {
    const positionId = await openPosition();
    const otherAccount = randomUUID();
    const otherPosition = randomUUID();
    const userId = (
      await db.client.query<{ user_id: string }>(
        "SELECT user_id FROM trading_accounts WHERE id=$1",
        [accountId],
      )
    ).rows[0]!.user_id;
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE","dailyReferenceMode":"EOD_CLOSED_BALANCE"}',1,$3,$3,$3)`,
      [otherAccount, userId, NOW],
    );
    await db.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,$3,100000,100000,100000,98000,'STARTING_BALANCE',$4,1)`,
      [randomUUID(), otherAccount, DAY, NOW],
    );
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at) VALUES($1,'TRAILING_BALANCE',100000,96000,4,$2)",
      [otherAccount, NOW],
    );
    await db.client.query(
      "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'US500','BUY',1,1,5000,$3,'OPEN',0)",
      [otherPosition, otherAccount, NOW],
    );
    await db.client.query(
      "INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at) VALUES($1,$2,$3,'OPEN','US500','BUY',1,5000,500,$4,$4)",
      [randomUUID(), otherAccount, otherPosition, NOW],
    );
    const test = engine({ symbols: ["EURUSD", "US500"] });
    try {
      await test.runtime.start();
      await test.emit("1.1000", "1.1002");
      await test.emit("5000.0", "5000.5", "US500");
      await test.runtime.refreshReadiness();
      expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });

      // US500 goes quiet for longer than its freshness window; EURUSD keeps ticking.
      test.advance(31_000);
      await setDatabaseRiskClock(db, new Date(NOW.getTime() + 31_000));
      await test.emit(STOP_TOUCH.bid, STOP_TOUCH.ask);

      // A settlement inside the tick re-synchronizes requirements; readiness is re-established
      // through the existing state-change refresh once the accepted-tick queue drains.
      await expect.poll(() => test.runtime.status().phase).toBe("READY");
      expect(test.marketData.status()).toMatchObject({
        accepting: true,
        processingHealthy: true,
        statistics: expect.objectContaining({ processingFailures: 0 }) as unknown,
      });
      expect(await financialCounts(positionId)).toEqual({
        closingExecutions: 1,
        settlementMutations: 1,
        settlementEvents: 1,
        settlementOutbox: 1,
        closeRecords: 1,
      });
      expect((await obligationRows()).map((row) => row.status)).toEqual(["COMPLETED"]);
      expect(() => test.runtime.assertAccountReadyForNewExposure(otherAccount)).toThrow(
        expect.objectContaining({ reason: "ACCOUNT_RISK_UNAVAILABLE" }) as unknown,
      );
      expect(() => test.runtime.assertAccountReadyForNewExposure(accountId)).not.toThrow();
      expect(
        (
          await db.client.query<{ status: string; open_volume: string }>(
            "SELECT status,open_volume::text AS open_volume FROM positions WHERE id=$1",
            [otherPosition],
          )
        ).rows[0],
      ).toEqual({ status: "OPEN", open_volume: "1.00000000" });
    } finally {
      await test.runtime.stop();
    }
  });
});
