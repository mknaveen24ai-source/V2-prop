import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  seedWeeklyTradingFixture,
  promoteWeeklyTradingFixtureToFunded,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EngineRuntime } from "../../runtime/application/engine-runtime.js";
import { PostgresEngineHydrationRepository } from "../../runtime/infrastructure/postgres-engine-hydration.js";
import { PostgresSingleEngineOwnership } from "../../runtime/infrastructure/postgres-engine-ownership.js";
import { EngineMarketData } from "../../market-data/application/engine-market-data.js";
import { QuoteStore } from "../../market-data/domain/quote-store.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { PositionCloseService } from "../../orders/application/position-close-service.js";
import { PostgresPositionClosePersistence } from "../../orders/infrastructure/postgres-position-close-persistence.js";
import { PostgresOrderPersistence } from "../../orders/infrastructure/postgres-order-persistence.js";
import { ChallengeBreachRecoveryService } from "../application/challenge-breach-recovery-service.js";
import { LiveRiskService } from "../application/live-risk-service.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
} from "../application/challenge-risk-use-cases.js";
import { DrizzleChallengeRiskPersistence } from "./drizzle-challenge-risk-persistence.js";
import { DrizzleFundedStaticRiskPersistence } from "./drizzle-funded-static-risk-persistence.js";
import { LegacyFundedInactivityClaimFixture } from "./legacy-inactivity-claim-fixture.js";

const NOW = new Date("2026-10-07T12:00:00Z");
const REOPENED = new Date("2026-10-07T12:00:01Z");
const OPENED = new Date("2026-10-07T11:00:00Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("funded inactivity durable Engine draining against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  // The pre-cutover claim creator (Phase 10 removed the production worker): a fixture issues the
  // claim with the same SQL, then the Engine recovery under test finishes the liquidation.
  const Worker = LegacyFundedInactivityClaimFixture;
  let accountId: string;
  let positionId: string;
  let fundedId: string;
  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);
  beforeEach(async () => {
    await resetDatabaseTables(database);
    await setDatabaseRiskClock(database, NOW);
    await seedVerifiedCalendarFixture(database, NOW);
    accountId = randomUUID();
    positionId = randomUUID();
    const userId = randomUUID();
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,902001,'inactivity@example.test','inactivity@example.test','ACTIVE',$2,$2)`,
      [userId, NOW],
    );
    await database.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
        equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,
        rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',5000,5000,5000,0,0,1000,'ACTIVE',
        '{"dailyLossPercent":"2","overallLossPercent":"4"}',1,$3,$3,$3)`,
      [accountId, userId, NOW],
    );
    await seedWeeklyTradingFixture(database, accountId, NOW, ["EURUSD"]);
    await promoteWeeklyTradingFixtureToFunded(database, accountId, NOW);
    await database.client.query(
      `UPDATE trading_accounts SET rule_snapshot='{"maximumDrawdownType":"STATIC","maximumLossPercent":"2.00000000"}' WHERE id=$1`,
      [accountId],
    );
    fundedId = (
      await database.client.query<{ funded_account_id: string }>(
        "SELECT funded_account_id FROM funded_account_instances WHERE trading_account_id=$1",
        [accountId],
      )
    ).rows[0]!.funded_account_id;
    // Pre-cutover evidence: the legacy deadline pair is immutable after Phase 10, so it is planted
    // through the isolated-database fixture seam (a no-op setting before the seal migration).
    await withTransaction(database.client.pool, async (transaction) => {
      await transaction.query("SELECT set_config('propfirm.legacy_history_fixture','on',true)", []);
      await transaction.query("UPDATE funded_accounts SET inactivity_deadline_at=$2 WHERE id=$1", [
        fundedId,
        NOW,
      ]);
    });
    await database.client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,reference_balance,current_floor,rule_percent,updated_at)
       VALUES($1,'STATIC',5000,4900,2,$2)`,
      [accountId, NOW],
    );
    await database.client.query(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status)
       VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN')`,
      [positionId, accountId, OPENED],
    );
    await database.client.query(
      `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,
        execution_price,required_margin,executed_at,created_at)
       VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)`,
      [randomUUID(), accountId, positionId, OPENED],
    );
    for (const status of ["PENDING", "ACCEPTED", "TRIGGERED"]) {
      await database.client.query(
        `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
          requested_price,status,created_at,triggered_at)
         VALUES($1,$2,$3,CASE WHEN $3='ACCEPTED' THEN 'MARKET' ELSE 'LIMIT' END,'BUY','EURUSD',1,CASE WHEN $3='ACCEPTED' THEN NULL ELSE 1.09 END,$3,$4,CASE WHEN $3='TRIGGERED' THEN $4::timestamptz END)`,
        [randomUUID(), accountId, status, NOW],
      );
    }
  });
  afterAll(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  async function state() {
    return (
      await database.client.query(
        `SELECT t.status,t.balance::text,t.equity_snapshot::text,t.used_margin_snapshot::text,
        t.floating_pnl_snapshot::text,f.status AS funded_status,i.status AS instance_status,
        f.inactivity_deadline_at,(SELECT current_floor::text FROM drawdown_states WHERE trading_account_id=t.id) AS floor,
        (SELECT count(*)::int FROM orders WHERE trading_account_id=t.id AND status IN ('PENDING','ACCEPTED','TRIGGERED')) AS orders,
        (SELECT count(*)::int FROM positions WHERE trading_account_id=t.id AND status IN ('OPEN','CLOSING')) AS positions,
        (SELECT count(*)::int FROM trade_executions WHERE trading_account_id=t.id AND execution_type='LIQUIDATION') AS fills,
        (SELECT count(*)::int FROM risk_breaches WHERE trading_account_id=t.id) AS breaches,
        (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=f.id AND event_type='UniversalFundedInactivityClaimed') AS claims,
        (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=f.id AND event_type='UniversalFundedFailed') AS failures
       FROM trading_accounts t JOIN funded_account_instances i ON i.trading_account_id=t.id
       JOIN funded_accounts f ON f.id=i.funded_account_id WHERE t.id=$1`,
        [accountId],
      )
    ).rows[0];
  }

  function engine(at = NOW) {
    const provider = new MockMarketDataProvider();
    const clock = { now: () => new Date(at) };
    const calendar = { brokerTradingDay: (at: Date) => at.toISOString().slice(0, 10) };
    const quoteStore = new QuoteStore({
      canonicalSymbols: ["EURUSD"],
      staleAfterMillisecondsBySymbol: { EURUSD: 30_000 },
      futureToleranceMilliseconds: 0,
      maximumSpreadBasisPoints: "100",
      maximumJumpBasisPoints: "1000",
    });
    const marketData = new EngineMarketData({
      provider,
      registry: createLaunchSymbolRegistry(),
      configuredCanonicalSymbols: ["EURUSD"],
      quoteStore,
      clock,
      initialRetryMilliseconds: 1_000,
      maximumRetryMilliseconds: 8_000,
    });
    const runtime = new EngineRuntime(
      randomUUID(),
      new PostgresEngineHydrationRepository(database.client),
      new PostgresSingleEngineOwnership(database.client),
      marketData,
      clock,
    );
    const challenge = new DrizzleChallengeRiskPersistence(database.client);
    const funded = new DrizzleFundedStaticRiskPersistence(database.client);
    const liveRisk = new LiveRiskService({
      runtime,
      marketData,
      brokerCalendar: calendar,
      dailyRollover: new ApplyChallengeDailyRollover(challenge),
      breachClaim: new ClaimChallengeTerminalBreach(challenge),
      fundedBreachClaim: funded,
      clock,
      createId: randomUUID,
    });
    const closes = new PositionCloseService(
      runtime,
      marketData,
      liveRisk,
      new PostgresPositionClosePersistence(
        database.client,
        new DrizzleChallengeSettledExecutionMetrics(database.client, calendar),
      ),
      { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
    );
    const makeRecovery = (finalize = funded.finalize.bind(funded)) =>
      new ChallengeBreachRecoveryService(
        runtime,
        { findRecoverable: funded.findRecoverable.bind(funded), finalize },
        new PostgresOrderPersistence(database.client),
        closes,
        clock,
      );
    return {
      runtime,
      provider,
      marketData,
      makeRecovery,
      funded,
      setTime: (next: Date) => {
        at = next;
      },
    };
  }

  it("two Worker instances claim once without failing or hiding exposure", async () => {
    expect(
      (
        await Promise.all([
          new Worker(database.client).runOnce(NOW),
          new Worker(database.client).runOnce(NOW),
        ])
      ).reduce((sum, count) => sum + count, 0),
    ).toBe(1);
    expect(await new Worker(database.client).runOnce(NOW)).toBe(0);
    expect(await state()).toMatchObject({
      status: "BREACH_PROCESSING",
      funded_status: "ACTIVE",
      instance_status: "ACTIVE",
      positions: 1,
      orders: 3,
      fills: 0,
      breaches: 1,
      claims: 1,
      failures: 0,
    });
  });

  it("ENG-LEG-3 a pre-cutover claim (fixture-created) cancels orders, waits through closed markets, settles accepted bid and resumes after a crash", async () => {
    const first = engine();
    try {
      await first.runtime.start();
      expect(first.runtime.hotState?.requireAccount(accountId).status).toBe("ACTIVE");
      expect(await new Worker(database.client).runOnce(NOW)).toBe(1);
      const recovery = first.makeRecovery(() =>
        Promise.reject(new Error("CRASH_AFTER_SETTLEMENT")),
      );
      expect(await recovery.recover()).toEqual({ attempted: 1, finalized: 0, retryable: 1 });
      expect(await state()).toMatchObject({
        status: "BREACH_PROCESSING",
        orders: 0,
        positions: 1,
        fills: 0,
        failures: 0,
      });
      await first.provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: "1.0998",
        ask: "1.0999",
        providerTimestamp: NOW.toISOString(),
        receivedTimestamp: NOW.toISOString(),
        marketState: "CLOSED",
      });
      expect(await recovery.recover()).toMatchObject({ finalized: 0, retryable: 1 });
      expect(await state()).toMatchObject({ positions: 1, fills: 0 });
      first.setTime(REOPENED);
      await setDatabaseRiskClock(database, REOPENED);
      await first.provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: "1.0998",
        ask: "1.0999",
        providerTimestamp: REOPENED.toISOString(),
        receivedTimestamp: REOPENED.toISOString(),
        marketState: "OPEN",
      });
      expect(first.marketData.requireTradableQuote("EURUSD").bid).toBe("1.0998");
      expect(await recovery.recover()).toMatchObject({ finalized: 0, retryable: 1 });
      expect(await state()).toMatchObject({
        status: "BREACH_PROCESSING",
        positions: 0,
        orders: 0,
        fills: 1,
        balance: "4980.00000000",
        equity_snapshot: "4980.00000000",
        floating_pnl_snapshot: "0.00000000",
        used_margin_snapshot: "0.00000000",
        inactivity_deadline_at: NOW,
      });
    } finally {
      await first.runtime.stop();
    }
    const restarted = engine(REOPENED);
    try {
      await restarted.runtime.start();
      expect(await restarted.makeRecovery().recover()).toEqual({
        attempted: 1,
        finalized: 1,
        retryable: 0,
      });
      expect(await restarted.makeRecovery().recover()).toEqual({
        attempted: 0,
        finalized: 0,
        retryable: 0,
      });
      expect(await state()).toMatchObject({
        status: "FAILED",
        funded_status: "FAILED",
        instance_status: "FAILED",
        positions: 0,
        orders: 0,
        fills: 1,
        breaches: 1,
        claims: 1,
        failures: 1,
        floor: "4900.00000000",
      });
      const fill = (
        await database.client.query(
          "SELECT execution_price::text,provider_timestamp,raw_provider_bid::text,raw_provider_ask::text FROM trade_executions WHERE trading_account_id=$1 AND execution_type='LIQUIDATION'",
          [accountId],
        )
      ).rows[0];
      expect(fill).toMatchObject({
        execution_price: "1.09980000",
        provider_timestamp: REOPENED,
        raw_provider_bid: "1.09980000",
        raw_provider_ask: "1.09990000",
      });
      expect(
        (
          await database.client.query(
            "SELECT delta::text FROM balance_mutations WHERE trading_account_id=$1 AND source_type='TRADE_SETTLEMENT'",
            [accountId],
          )
        ).rows,
      ).toEqual([{ delta: "-20.00000000" }]);
    } finally {
      await restarted.runtime.stop();
    }
  });

  it("refuses forged flatness while margin, CLOSING positions or working orders remain", async () => {
    await new Worker(database.client).runOnce(NOW);
    const funded = new DrizzleFundedStaticRiskPersistence(database.client);
    const breach = (await funded.findRecoverable())[0]!.breach;
    const proof = {
      kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" as const,
      riskBreachId: breach.riskBreachId,
      tradingAccountId: accountId,
      liquidationOperationId: `breach-liquidation:${breach.riskBreachId}`,
      finalBalance: "5000",
      finalEquity: "5000",
      finalizedAt: NOW,
    };
    await expect(funded.finalize(proof)).rejects.toThrow("FUNDED_LIQUIDATION_STATE_CONFLICT");
    // Test-only fault injection: a false zero-margin snapshot still cannot hide durable exposure.
    await database.client.query("UPDATE trading_accounts SET used_margin_snapshot=0 WHERE id=$1", [
      accountId,
    ]);
    await database.client.query("UPDATE positions SET status='CLOSING' WHERE id=$1", [positionId]);
    await expect(funded.finalize(proof)).rejects.toThrow("FUNDED_LIQUIDATION_INCOMPLETE");
    expect(await state()).toMatchObject({
      status: "BREACH_PROCESSING",
      positions: 1,
      orders: 3,
      failures: 0,
    });
  });

  it("refuses apparent flatness without executable settlement and event evidence", async () => {
    await new Worker(database.client).runOnce(NOW);
    const funded = new DrizzleFundedStaticRiskPersistence(database.client);
    const breach = (await funded.findRecoverable())[0]!.breach;
    await new PostgresOrderPersistence(database.client).cancelOutstandingForTerminalBreach(
      accountId,
      NOW,
    );
    // Fault injection represents a legacy unsafe close shortcut. No execution,
    // provider timestamp, settlement event or balance journal is manufactured.
    await withTransaction(database.client.pool, async (transaction) => {
      await transaction.query("SELECT public.begin_account_terminal_reduction($1,$2)", [
        accountId,
        NOW,
      ]);
      await transaction.query(
        "UPDATE positions SET status='CLOSED',open_volume=0,closed_at=$2 WHERE id=$1",
        [positionId, NOW],
      );
      await transaction.query("UPDATE trading_accounts SET used_margin_snapshot=0 WHERE id=$1", [
        accountId,
      ]);
    });
    await expect(
      funded.finalize({
        kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF",
        riskBreachId: breach.riskBreachId,
        tradingAccountId: accountId,
        liquidationOperationId: `breach-liquidation:${breach.riskBreachId}`,
        finalBalance: "5000",
        finalEquity: "5000",
        finalizedAt: NOW,
      }),
    ).rejects.toThrow("FUNDED_LIQUIDATION_EVIDENCE_INCOMPLETE");
    expect(await state()).toMatchObject({
      status: "BREACH_PROCESSING",
      positions: 0,
      orders: 0,
      fills: 0,
      failures: 0,
    });
  });
});
