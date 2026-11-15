import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  seedWeeklyTradingFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { decimalFromString } from "@propfirm/shared/decimal";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { AcceptedTickPipeline, EngineMarketData } from "../../market-data/application/index.js";
import { QuoteStore } from "../../market-data/domain/index.js";
import { PositionCloseService } from "../../orders/application/position-close-service.js";
import { PositionProtectionService } from "../../orders/application/position-protection-service.js";
import { PostgresExecutionPersistence } from "../../orders/infrastructure/postgres-execution-persistence.js";
import { PostgresOrderPersistence } from "../../orders/infrastructure/postgres-order-persistence.js";
import { PostgresPositionClosePersistence } from "../../orders/infrastructure/postgres-position-close-persistence.js";
import {
  PostgresProtectionTriggerPersistence,
  PROTECTION_TRIGGER_SCOPE,
} from "../../orders/infrastructure/postgres-protection-trigger-persistence.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
} from "../../risk/application/challenge-risk-use-cases.js";
import { LiveRiskService } from "../../risk/application/live-risk-service.js";
import { UtcEvaluationCalendar } from "../../risk/infrastructure/configured-broker-calendar.js";
import { DrizzleChallengeRiskPersistence } from "../../risk/infrastructure/drizzle-challenge-risk-persistence.js";
import { PostgresRiskObligationPersistence } from "../../risk/infrastructure/postgres-risk-obligation-persistence.js";
import { EngineRuntime } from "../application/index.js";
import { PostgresEngineHydrationRepository } from "./postgres-engine-hydration.js";
import { PostgresSingleEngineOwnership } from "./postgres-engine-ownership.js";

// ENG-GATE crash and restart with open positions, against a real PostgreSQL and the main.ts
// composition. A crash is modelled the way production sees one: the owner's PostgreSQL session
// dies (as after SIGKILL or a failover), which releases the single-Engine advisory lock. The
// crashed instance is never asked to `stop()` before its successor takes over. What is pinned:
// the successor hydrates the same durable state, an in-flight breach claim or protective close is
// neither lost nor doubled, and anything the crashed instance still tries to write is either
// rejected or an idempotent replay of the same durable effect.

const NOW = new Date("2026-10-14T12:00:00.000Z"); // Wednesday inside the verified EURUSD session.
const DAY = "2026-10-14";
const HEALTHY = { bid: "1.10000", ask: "1.10002" };
const tick = (bid: string) => ({ bid, ask: decimalFromString(bid).plus("0.00002").toFixed(5) });

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

async function waitFor(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("ENG-GATE crash and restart with open positions", () => {
  let db: IsolatedTestDatabase;
  let accountId: string;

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
  });

  /** main.ts composition; the gates hold a claim or close before it reaches PostgreSQL. */
  function engine(options: { claimGate?: Promise<void>; closeGate?: Promise<void> } = {}) {
    const now = NOW.getTime();
    const clock = { now: () => new Date(now) };
    const provider = new MockMarketDataProvider();
    const marketData = new EngineMarketData({
      provider,
      clock,
      registry: createLaunchSymbolRegistry(),
      configuredCanonicalSymbols: ["EURUSD"],
      quoteStore: new QuoteStore({
        canonicalSymbols: ["EURUSD"],
        staleAfterMillisecondsBySymbol: { EURUSD: 30_000 },
        futureToleranceMilliseconds: 5_000,
        maximumSpreadBasisPoints: "100",
        maximumJumpBasisPoints: "5000",
      }),
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 8_000,
      onAcceptedTick: (accepted, capability): Promise<void> =>
        pipeline.onAcceptedTick(accepted, capability),
    });
    const runtime = new EngineRuntime(
      randomUUID(),
      new PostgresEngineHydrationRepository(db.client),
      new PostgresSingleEngineOwnership(db.client, 250),
      marketData,
      clock,
    );
    const challengeRisk = new DrizzleChallengeRiskPersistence(db.client);
    const realClaim = new ClaimChallengeTerminalBreach(challengeRisk);
    const claimAttempts: string[] = [];
    const liveRisk = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: new UtcEvaluationCalendar(),
      dailyRollover: new ApplyChallengeDailyRollover(challengeRisk),
      breachClaim: {
        execute: async (input) => {
          claimAttempts.push(input.riskBreachId);
          if (options.claimGate !== undefined) await options.claimGate;
          return realClaim.execute(input);
        },
      },
      clock,
      createId: randomUUID,
      obligations: new PostgresRiskObligationPersistence(db.client),
      onDiagnostic: () => undefined,
    });
    runtime.useAccountRiskFence(liveRisk);
    runtime.registerRecoveryParticipant(liveRisk);
    const closeGate = options.closeGate;
    class GatedClosePersistence extends PostgresPositionClosePersistence {
      readonly attempts: string[] = [];
      override async close(input: Parameters<PostgresPositionClosePersistence["close"]>[0]) {
        this.attempts.push(input.clientCommandId);
        if (closeGate !== undefined) await closeGate;
        return super.close(input);
      }
    }
    const closePersistence = new GatedClosePersistence(
      db.client,
      new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
    );
    const closes = new PositionCloseService(
      runtime,
      marketData,
      liveRisk,
      closePersistence,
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
    const emit = (quote: { bid: string; ask: string }) =>
      provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: quote.bid,
        ask: quote.ask,
        providerTimestamp: new Date(now).toISOString(),
        receivedTimestamp: new Date(now).toISOString(),
        marketState: "OPEN",
      });
    const start = async () => {
      await runtime.start();
      await emit(HEALTHY);
      await runtime.refreshReadiness();
      expect(runtime.status()).toMatchObject({ phase: "READY", ready: true });
    };
    return {
      claimAttempts,
      closePersistence,
      emit,
      marketData,
      protection,
      runtime,
      start,
    };
  }

  /** The owner's database session dies; PostgreSQL itself releases the advisory lock. */
  async function crash(victim: ReturnType<typeof engine>): Promise<void> {
    const { rows } = await db.client.query<{ pid: number }>(
      `SELECT pid FROM pg_locks
        WHERE locktype = 'advisory' AND granted
          AND classid = hashtext(current_database())::oid
          AND objid = hashtext('propfirm-v2-single-engine-owner')::oid`,
      [],
    );
    expect(rows).toHaveLength(1);
    const terminated = await db.client.query<{ done: boolean }>(
      "SELECT pg_terminate_backend($1, 3000) AS done",
      [rows[0]!.pid],
    );
    expect(terminated.rows[0]?.done).toBe(true);
    await waitFor(() => !victim.runtime.status().ready, "the crashed instance to lose readiness");
  }

  async function seedChallengeWithOpenLot(): Promise<string> {
    const userId = randomUUID();
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const positionId = randomUUID();
    accountId = randomUUID();
    const snapshot = {
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
      dailyReferenceMode: "EOD_EQUITY",
    };
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996201,$2,$2,'ACTIVE',$3,$3)",
      [userId, `${userId}@crash-restart.test`, NOW],
    );
    await db.client.query(
      "INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at) VALUES($1,1,'ONE_STEP',100000,100,'USD','ACTIVE',$2,$2)",
      [productId, NOW],
    );
    const checkoutId = await insertChallengeCheckoutFixture(db, {
      userId,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: NOW,
    });
    await db.client.query(
      `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
       VALUES($1::uuid,$1::text,$2,$3,$4,$5::jsonb,100,100,'USD','NONE','COMPLETED',$6,$6,$6)`,
      [orderId, checkoutId, userId, productId, JSON.stringify(snapshot), NOW],
    );
    await db.client.query(
      "INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at,version) VALUES($1,$2,$3,'ONE_STEP',100000,1,1,'ACTIVE',$4,1)",
      [challengeId, userId, orderId, NOW],
    );
    await db.client.query(
      "INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at) VALUES($1,$2,1,$3::jsonb,10,'ACTIVE',$4)",
      [phaseId, challengeId, JSON.stringify(snapshot), NOW],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE',$3::jsonb,1,$4,$4,$4,1)`,
      [accountId, userId, JSON.stringify(snapshot), NOW],
    );
    await db.client.query(
      "INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,started_at,deadline_at,status,created_at,version) VALUES($1,$2,1,$3::uuid,$3::text,996201,$4,$5,'ACTIVE',$4,1)",
      [randomUUID(), phaseId, accountId, NOW, new Date("2026-11-30T00:00:00.000Z")],
    );
    // Daily floor 100000 - 2% of S = 98000 (bid 1.08000); maximum floor 96000.
    await db.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,$3,100000,100000,100000,98000,'STARTING_BALANCE',$4,1)`,
      [randomUUID(), accountId, DAY, NOW],
    );
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at,version) VALUES($1,'TRAILING_BALANCE',100000,96000,4,$2,0)",
      [accountId, NOW],
    );
    await db.client.query(
      "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)",
      [positionId, accountId, NOW],
    );
    await db.client.query(
      "INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at) VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)",
      [randomUUID(), accountId, positionId, NOW],
    );
    return positionId;
  }

  async function durableBreaches() {
    return (
      await db.client.query<{ id: string; rule_type: string; status: string; equity: string }>(
        "SELECT id,rule_type,status,evidence->>'observedEquity' AS equity FROM risk_breaches WHERE trading_account_id=$1",
        [accountId],
      )
    ).rows;
  }

  async function durableEffects() {
    return (
      await db.client.query<{ status: string; version: string; events: string; outbox: string }>(
        `SELECT t.status, t.version::text AS version,
                (SELECT count(*)::text FROM account_events e WHERE e.trading_account_id=t.id) AS events,
                (SELECT count(*)::text FROM outbox_messages) AS outbox
           FROM trading_accounts t WHERE t.id=$1`,
        [accountId],
      )
    ).rows[0]!;
  }

  function hotView(test: ReturnType<typeof engine>) {
    const account = test.runtime.hotState!.requireAccount(accountId);
    return {
      status: account.status,
      version: account.version,
      balance: account.balance,
      startingBalance: account.startingBalance,
      positions: account.positions.map((position) => ({
        id: position.id,
        side: position.side,
        openVolume: position.openVolume,
        entryPrice: position.entryPrice,
        stopLoss: position.stopLoss,
        takeProfit: position.takeProfit,
      })),
      dailyReference: account.dailyRiskState?.dailyReference,
      dailyFloor: account.dailyRiskState?.dailyFloor,
      highestBalance: account.drawdownState?.highestBalance,
    };
  }

  it("crash before the floor: the old instance is fenced, the successor hydrates the same state and claims once at the floor", async () => {
    await seedChallengeWithOpenLot();
    const first = engine();
    const second = engine();
    const third = engine();
    try {
      await first.start();
      const before = hotView(first);
      expect(before.positions).toHaveLength(1);

      await crash(first);
      // The crashed instance can no longer act: a tick at the floor reaches no durable state.
      // Designed outcome: losing ownership stops market-data acceptance, so the tick is dropped
      // before the quote store (neither accepted nor rejected).
      const staleBefore = first.marketData.status();
      expect(staleBefore.accepting).toBe(false);
      await first.emit(tick("1.08000"));
      expect(first.marketData.status().statistics.ticksAccepted).toBe(
        staleBefore.statistics.ticksAccepted,
      );
      expect(first.marketData.status().statistics.ticksRejected).toBe(
        staleBefore.statistics.ticksRejected,
      );
      expect(await durableBreaches()).toEqual([]);
      expect((await durableEffects()).status).toBe("ACTIVE");

      await second.start();
      expect(hotView(second)).toEqual(before);
      // Even after the successor owns the account, the stale instance writes nothing (the tick is
      // again dropped before the quote store, as designed).
      await first.emit(tick("1.07000"));
      expect(first.marketData.status().statistics.ticksAccepted).toBe(
        staleBefore.statistics.ticksAccepted,
      );
      expect(first.marketData.status().statistics.ticksRejected).toBe(
        staleBefore.statistics.ticksRejected,
      );
      expect(await durableBreaches()).toEqual([]);

      const acceptedBeforeInside = second.marketData.status().statistics.ticksAccepted;
      await second.emit(tick("1.08001"));
      expect(second.marketData.status().statistics.ticksAccepted).toBe(acceptedBeforeInside + 1);
      expect(await durableBreaches()).toEqual([]);
      await second.emit(tick("1.08000"));
      await second.emit(tick("1.07999"));
      const claimed = await durableBreaches();
      expect(claimed).toEqual([
        {
          id: expect.any(String) as unknown,
          rule_type: "RISK-CH-DL-005",
          status: "CLAIMED",
          equity: "98000",
        },
      ]);
      expect(hotView(second).status).toBe("BREACH_PROCESSING");
      const effects = await durableEffects();

      // A second crash after the claim: the next instance hydrates the breach and adds nothing.
      await crash(second);
      // Designed outcome: the only hydrated account is BREACH_PROCESSING and is quarantined for
      // breach recovery (engine-reconciliation.ts BREACH_RECOVERY_REQUIRED). With no independent
      // ACTIVE account the runtime reports RECONCILIATION_FAILED and still starts market data for
      // terminal reduction (engine-runtime.ts #hasIndependentAccounts); main.ts finishes the
      // breach through ChallengeBreachRecoveryService, which this composition does not run.
      await third.runtime.start();
      expect(third.runtime.status()).toMatchObject({
        phase: "RECONCILIATION_FAILED",
        ready: false,
        accountCount: 1,
        reconciliationIssues: [{ code: "BREACH_RECOVERY_REQUIRED", tradingAccountId: accountId }],
      });
      expect(third.runtime.hotState!.requireAccount(accountId).status).toBe("BREACH_PROCESSING");
      expect(await durableBreaches()).toEqual(claimed);
      await third.emit(tick("1.07000"));
      expect(await durableBreaches()).toEqual(claimed);
      expect(await durableEffects()).toEqual(effects);
    } finally {
      await third.runtime.stop();
      await second.runtime.stop();
      await first.runtime.stop();
    }
  });

  // On the tick path a breach is claimed directly (no stored candidate: candidates are kept only
  // while the runtime is unavailable, live-risk-service.ts #observe). A crash between detection and
  // commit therefore leaves no durable breach; the held claim models the crashed process's write
  // that still reaches PostgreSQL afterwards. Observed 2026-11-15: in the "before" order the
  // crashed instance's claim commits (ownership is the advisory lock on another session, not a
  // database write fence); the per-lifecycle breach key keeps the total at exactly one and the
  // successor converges. This test pins the outcome (one breach), not which instance wrote it.
  it.each(["after", "before"] as const)(
    "crash while a breach claim is in flight, old claim arriving %s the successor's claim: exactly one breach",
    async (order) => {
      await seedChallengeWithOpenLot();
      const held = gate();
      const first = engine({ claimGate: held.opened });
      const second = engine();
      let firstTick: Promise<unknown> = Promise.resolve();
      try {
        await first.start();
        firstTick = first.emit(tick("1.08000")).catch((error: unknown) => error);
        await waitFor(() => first.claimAttempts.length === 1, "the first claim to start");
        expect(await durableBreaches()).toEqual([]);

        await crash(first);
        await second.start();
        expect(await durableBreaches()).toEqual([]);
        expect(second.runtime.hotState!.requireAccount(accountId).status).toBe("ACTIVE");

        if (order === "before") {
          held.open();
          await firstTick;
        }
        await second.emit(tick("1.08000"));
        await second.emit(tick("1.07999"));
        if (order === "after") {
          held.open();
          await firstTick;
        }
        await second.emit(tick("1.07998"));

        const claimed = await durableBreaches();
        expect(claimed).toHaveLength(1);
        expect(claimed[0]).toMatchObject({ rule_type: "RISK-CH-DL-005", status: "CLAIMED" });
        expect(claimed[0]!.equity).toBe("98000");
        expect((await durableEffects()).status).toBe("BREACH_PROCESSING");
        expect(second.runtime.hotState!.requireAccount(accountId).status).toBe("BREACH_PROCESSING");
        const effects = await durableEffects();
        await second.emit(tick("1.07000"));
        expect(await durableBreaches()).toEqual(claimed);
        expect(await durableEffects()).toEqual(effects);
      } finally {
        held.open();
        await firstTick;
        await second.runtime.stop();
        await first.runtime.stop();
      }
    },
    20_000,
  );

  describe("protective close in flight", () => {
    beforeEach(async () => {
      const userId = randomUUID();
      accountId = randomUUID();
      await db.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996202,$2,$2,'ACTIVE',$3,$3)",
        [userId, `${userId}@crash-restart.test`, NOW],
      );
      await db.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
         VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE","dailyReferenceMode":"EOD_CLOSED_BALANCE"}',1,$3,$3,$3)`,
        [accountId, userId, NOW],
      );
      await seedWeeklyTradingFixture(db, accountId, NOW, ["EURUSD"]);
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

    async function openProtectedLot(): Promise<string> {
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
        "UPDATE positions SET stop_loss=1.09500,take_profit=1.12000,version=version+1 WHERE id=$1",
        [positionId],
      );
      return positionId;
    }

    async function financialCounts(positionId: string) {
      const { rows } = await db.client.query<Record<string, string>>(
        `SELECT
           (SELECT count(*)::text FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN') AS closing_executions,
           (SELECT count(*)::text FROM balance_mutations WHERE trading_account_id=$2 AND source_type='TRADE_SETTLEMENT') AS settlement_mutations,
           (SELECT count(*)::text FROM account_events WHERE trading_account_id=$2 AND event_type='PositionSettlementRecorded') AS settlement_events,
           (SELECT count(*)::text FROM idempotency_records WHERE scope='TRADING_POSITION_CLOSE') AS close_records,
           (SELECT status FROM positions WHERE id=$1) AS position_status,
           (SELECT balance::text FROM trading_accounts WHERE id=$2) AS balance`,
        [positionId, accountId],
      );
      return rows[0]!;
    }

    it("crash while an SL close is in flight: the obligation survives, the successor closes once and the old close is an idempotent replay", async () => {
      const positionId = await openProtectedLot();
      const held = gate();
      const first = engine({ closeGate: held.opened });
      const second = engine();
      let firstTick: Promise<unknown> = Promise.resolve();
      try {
        await first.start();
        firstTick = first.emit(tick("1.09500")).catch((error: unknown) => error);
        await waitFor(async () => {
          const { rows } = await db.client.query<{ status: string }>(
            "SELECT status FROM idempotency_records WHERE scope=$1",
            [PROTECTION_TRIGGER_SCOPE],
          );
          return rows.length === 1 && first.closePersistence.attempts.length === 1;
        }, "the SL obligation to be captured and the close to start");
        expect((await financialCounts(positionId))["closing_executions"]).toBe("0");

        await crash(first);
        await second.runtime.start();
        expect(second.protection.statistics().pendingObligations).toBe(1);
        // The quote rebounded above the stop; the captured obligation still closes exactly once.
        await second.emit(tick("1.10500"));
        await second.runtime.refreshReadiness();
        await Promise.all([second.protection.drainAll(), second.protection.drainAll()]);
        const settled = await financialCounts(positionId);
        expect(settled).toEqual({
          closing_executions: "1",
          settlement_mutations: "1",
          settlement_events: "1",
          close_records: "1",
          position_status: "CLOSED",
          balance: "100500.00000000",
        });
        expect(second.runtime.hotState!.requireAccount(accountId).positions).toEqual([]);

        // The crashed instance's held close now reaches PostgreSQL with the same close identity.
        held.open();
        await firstTick;
        const closeIdentity = `protection:${positionId}:1:STOP_LOSS`;
        expect(first.closePersistence.attempts).toEqual([closeIdentity]);
        expect(second.closePersistence.attempts).toEqual([closeIdentity]);
        expect(await financialCounts(positionId)).toEqual(settled);
        expect(
          (
            await db.client.query<{ status: string }>(
              "SELECT status FROM idempotency_records WHERE scope=$1",
              [PROTECTION_TRIGGER_SCOPE],
            )
          ).rows.map((row) => row.status),
        ).toEqual(["COMPLETED"]);
      } finally {
        held.open();
        await firstTick;
        await second.runtime.stop();
        await first.runtime.stop();
      }
    });
  });
});
