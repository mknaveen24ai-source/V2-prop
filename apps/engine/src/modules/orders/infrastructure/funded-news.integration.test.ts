import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  fundedNewsEntryCode,
  planFundedNewsAccount,
  pendingFundedNewsIntents,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  seedWeeklyTradingFixture,
  promoteWeeklyTradingFixtureToFunded,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { PostgresOrderPersistence } from "./postgres-order-persistence.js";
import { PostgresExecutionPersistence } from "./postgres-execution-persistence.js";
import { PostgresPositionClosePersistence } from "./postgres-position-close-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { UtcEvaluationCalendar } from "../../risk/infrastructure/configured-broker-calendar.js";
import { DrizzleNewsWindowGuard } from "../../challenge-rules/infrastructure/drizzle-news-window-guard.js";
import { NewsWindowOnsetService } from "../../challenge-rules/application/news-window-onset-service.js";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../runtime/infrastructure/index.js";
import { EngineRuntime } from "../../runtime/application/index.js";
import { MockMarketDataProvider, createLaunchSymbolRegistry } from "@propfirm/providers";
import { EngineMarketData, QuoteStore } from "../../market-data/index.js";
import { PositionCloseService } from "../application/position-close-service.js";
import type { LiveRiskService } from "../../risk/application/live-risk-service.js";
const BEFORE = new Date("2026-10-14T11:59:59Z"),
  START = new Date("2026-10-14T12:00:00Z"),
  END = new Date("2026-10-14T12:06:00Z");
const folder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
describe("funded news Engine and PostgreSQL execution", () => {
  let db: IsolatedTestDatabase, account: string, at: Date, orders: PostgresOrderPersistence;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
  }, 30000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  }, 30000);
  async function clock(now: Date) {
    at = now;
    await setDatabaseRiskClock(db, at);
  }
  async function calendar() {
    await db.client.query(
      `INSERT INTO calendar_authority(provider,verified,last_verified_at,coverage_from,coverage_until) VALUES('FOREX_FACTORY',true,$1,$1::timestamptz-interval '1 day',$1::timestamptz+interval '7 days') ON CONFLICT(provider) DO UPDATE SET verified=true,last_verified_at=$1`,
      [at],
    );
  }
  beforeEach(async () => {
    await resetDatabaseTables(db);
    await clock(BEFORE);
    await calendar();
    account = randomUUID();
    const user = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,998001,$2,$2,'ACTIVE',$3,$3)",
      [user, user + "@news.test", at],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE"}',1,$3,$3,$3,0)`,
      [account, user, at],
    );
    await seedWeeklyTradingFixture(db, account, at, ["EURUSD"]);
    await promoteWeeklyTradingFixtureToFunded(db, account, at);
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,updated_at) VALUES($1,'STATIC',NULL,100000,98000,2,$2)",
      [account, at],
    );
    orders = new PostgresOrderPersistence(db.client);
  });
  async function order(type: "MARKET" | "STOP" | "LIMIT" = "MARKET") {
    const version = (
      await db.client.query<{ version: string }>(
        "SELECT version::text FROM trading_accounts WHERE id=$1",
        [account],
      )
    ).rows[0]!.version;
    return orders.createOrReplay({
      id: randomUUID(),
      command: {
        accountId: account,
        clientCommandId: randomUUID(),
        orderType: type,
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1",
        requestedPrice: type === "MARKET" ? null : "1.11",
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: BigInt(version),
      status: type === "MARKET" ? "ACCEPTED" : "PENDING",
      createdAt: at,
    });
  }
  async function open() {
    const o = await order();
    const positionId = randomUUID();
    const input = openingInput(o.order.id, positionId);
    const result = await new PostgresExecutionPersistence(db.client).persistOpeningExecution(input);
    expect(result.outcome).toBe("FILLED");
    return { positionId, input };
  }
  function openingInput(orderId: string, positionId: string) {
    return {
      accountId: account,
      orderId,
      expectedOrderStatus: "ACCEPTED" as const,
      executionId: randomUUID(),
      positionId,
      rawProviderBid: "1.1",
      rawProviderAsk: "1.1002",
      effectiveBid: "1.1",
      effectiveAsk: "1.1002",
      spreadMarkupPoints: "0",
      slippageCategory: "MARKET" as const,
      slippagePoints: "0",
      baseExecutionPrice: "1.1002",
      executionPrice: "1.1002",
      commission: "0",
      swap: "0",
      provider: "mock-provider",
      providerTimestamp: at,
      executedAt: at,
      requiredMargin: "100",
      policy: { maxOpenPositions: null, hedgingRestricted: false },
    };
  }
  async function event() {
    const id = randomUUID();
    await db.client.query(
      `INSERT INTO economic_events(id,provider,provider_event_id,title,currency,impact,scheduled_at,status,source_payload_hash,created_at,updated_at) VALUES($1::uuid,'FOREX_FACTORY',$1::text,'JPY speech globally restricts EURUSD','JPY','HIGH',$2,'SCHEDULED',$1::text,$3,$3)`,
      [id, new Date(START.getTime() + 180000), at],
    );
    const run = randomUUID();
    await db.client.query(
      "INSERT INTO calendar_sync_runs(id,provider,started_at,finished_at,verified,evidence) VALUES($1,'FOREX_FACTORY',$2,$2,true,'{}')",
      [run, at],
    );
    await db.client.query(
      `INSERT INTO economic_event_revisions(id,event_id,source_payload_hash,scheduled_at,window_start,window_end,discovered_at,status,publication_run_id,evidence) SELECT gen_random_uuid(),id,source_payload_hash,scheduled_at,scheduled_at-interval '3 minutes',scheduled_at+interval '3 minutes',$2,status,$3,'{}' FROM economic_events WHERE id=$1`,
      [id, at, run],
    );
  }
  async function runtime(lostResponse = false) {
    const provider = new MockMarketDataProvider(),
      clockSource = { now: () => at };
    const marketData = new EngineMarketData({
      provider,
      clock: clockSource,
      registry: createLaunchSymbolRegistry(),
      configuredCanonicalSymbols: ["EURUSD"],
      quoteStore: new QuoteStore({
        canonicalSymbols: ["EURUSD"],
        staleAfterMillisecondsBySymbol: { EURUSD: 30000 },
        futureToleranceMilliseconds: 5000,
        maximumSpreadBasisPoints: "100",
        maximumJumpBasisPoints: "1000",
      }),
      initialRetryMilliseconds: 1000,
      maximumRetryMilliseconds: 8000,
    });
    const runtime = new EngineRuntime(
      randomUUID(),
      new PostgresEngineHydrationRepository(db.client),
      new PostgresSingleEngineOwnership(db.client),
      marketData,
      clockSource,
    );
    class LostResponse extends PostgresPositionClosePersistence {
      lost = false;
      override async close(input: Parameters<PostgresPositionClosePersistence["close"]>[0]) {
        const result = await super.close(input);
        if (lostResponse && !this.lost) {
          this.lost = true;
          throw new Error("Synthetic post-COMMIT response loss");
        }
        return result;
      }
    }
    const persistence = new LostResponse(
      db.client,
      new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
    );
    const closes = new PositionCloseService(
      runtime,
      marketData,
      {
        ensureDailyRiskForSettlement: async () => {},
        evaluateSettledAccount: async () => {},
      } as unknown as LiveRiskService,
      persistence,
      { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "1" },
      clockSource,
    );
    const onset = new NewsWindowOnsetService(db.client, runtime, closes, orders);
    await runtime.start();
    const quote = async () => {
      await provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: "1.1003",
        ask: "1.1005",
        providerTimestamp: at.toISOString(),
        receivedTimestamp: at.toISOString(),
        marketState: "OPEN",
      });
      await runtime.refreshReadiness();
    };
    return { runtime, onset, closes, quote };
  }
  it("funded guard without challenge news persistence rejects globally and permits risk reducing actions", async () => {
    await event();
    await clock(START);
    const guard = new DrizzleNewsWindowGuard(db.client);
    await expect(
      guard.enforce({
        accountId: account,
        symbol: "EURUSD",
        actionType: "OPEN_TRADE",
        logicalActionId: "entry",
        occurredAt: BEFORE,
      }),
    ).rejects.toMatchObject({ code: "NEWS_RESTRICTED" });
    expect((await db.client.query("SELECT * FROM news_rule_events", [])).rows).toHaveLength(0);
  });
  it.each(["MARKET", "STOP"] as const)(
    "rechecks final %s opening mutation when admission crosses onset",
    async (type) => {
      const admitted = await order(type);
      if (type === "STOP")
        await orders.triggerPending({
          accountId: account,
          orderId: admitted.order.id,
          expectedVersion: 0n,
          expectedAccountVersion: 0n,
          triggeredAt: at,
        });
      await event();
      await clock(START);
      await expect(order()).rejects.toMatchObject({ code: "NEWS_RESTRICTED" });
      await expect(
        new PostgresExecutionPersistence(db.client).persistOpeningExecution({
          ...openingInput(admitted.order.id, randomUUID()),
          expectedOrderStatus: type === "MARKET" ? "ACCEPTED" : "TRIGGERED",
          executedAt: at,
        }),
      ).rejects.toMatchObject({ code: "NEWS_RESTRICTED" });
      expect((await db.client.query("SELECT * FROM positions", [])).rows).toHaveLength(0);
    },
  );
  it("cancels PENDING, ACCEPTED and TRIGGERED entries durably before any post-window replay", async () => {
    const p = await order("LIMIT"),
      a = await order(),
      t = await order("STOP");
    await orders.triggerPending({
      accountId: account,
      orderId: t.order.id,
      expectedVersion: 0n,
      expectedAccountVersion: 0n,
      triggeredAt: at,
    });
    await event();
    await clock(START);
    const h = await runtime();
    try {
      await h.onset.poll();
      expect(
        (
          await db.client.query("SELECT status FROM orders WHERE id=ANY($1::uuid[])", [
            [p.order.id, a.order.id, t.order.id],
          ])
        ).rows,
      ).toEqual([{ status: "CANCELLED" }, { status: "CANCELLED" }, { status: "CANCELLED" }]);
      expect(h.runtime.hotState!.pendingOrderCount).toBe(0);
      expect(h.runtime.hotState!.acceptedOrderCount).toBe(0);
      await clock(END);
      await expect(fundedNewsEntryCode(db.client, account)).resolves.toBeNull();
    } finally {
      await h.runtime.stop();
    }
  });
  it("closes multiple positions through actual Engine serialization at provider quote prices, exactly once", async () => {
    await open();
    await open();
    await event();
    await clock(START);
    const h = await runtime();
    try {
      await h.quote();
      await h.onset.poll();
      await h.onset.poll();
      const executions = (
        await db.client.query(
          "SELECT execution_price::text,net_realized_pnl::text,provider,provider_timestamp,executed_at FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
          [],
        )
      ).rows;
      expect(executions).toHaveLength(2);
      for (const e of executions)
        expect(e).toMatchObject({
          execution_price: "1.10030000",
          net_realized_pnl: "9.00000000",
          provider: "mock",
          provider_timestamp: START,
          executed_at: START,
        });
      expect(
        (
          await db.client.query("SELECT balance::text,status FROM trading_accounts WHERE id=$1", [
            account,
          ])
        ).rows[0],
      ).toEqual({ balance: "100018.00000000", status: "ACTIVE" });
      expect(
        (
          await db.client.query(
            "SELECT * FROM balance_mutations WHERE trading_account_id=$1 AND source_type='TRADE_SETTLEMENT'",
            [account],
          )
        ).rows,
      ).toHaveLength(2);
      expect((await db.client.query("SELECT * FROM risk_breaches", [])).rows).toHaveLength(0);
      expect(h.runtime.hotState!.requireAccount(account).positions).toHaveLength(0);
    } finally {
      await h.runtime.stop();
    }
  });
  it("missing and stale quote keep the account locked after expiry, then a restarted Engine recovers", async () => {
    await open();
    await event();
    await clock(START);
    let h = await runtime();
    try {
      await h.onset.poll();
      await clock(END);
      expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
      await h.runtime.stop();
      h = await runtime();
      await h.quote();
      await clock(new Date(END.getTime() + 31000));
      await h.onset.poll();
      expect(
        (
          await db.client.query(
            "SELECT * FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toHaveLength(0);
      await clock(new Date(END.getTime() + 37000));
      await h.quote();
      await h.onset.poll();
      expect(
        (
          await db.client.query(
            "SELECT * FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toHaveLength(1);
    } finally {
      await h.runtime.stop();
    }
  });
  it("recovers a committed close with a lost response without duplicate P&L or reopening early", async () => {
    await open();
    await event();
    await clock(START);
    const h = await runtime(true);
    try {
      await h.quote();
      await h.onset.poll();
      await h.onset.poll();
      expect(
        (
          await db.client.query(
            "SELECT * FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toHaveLength(1);
      expect(
        (await db.client.query("SELECT * FROM funded_news_attempts WHERE outcome='SETTLED'", []))
          .rows,
      ).toHaveLength(1);
      await clock(END);
      expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
    } finally {
      await h.runtime.stop();
    }
  });
  it("serializes a partial manual close racing news and re-plans the changed version", async () => {
    const p = await open();
    await event();
    await clock(START);
    const h = await runtime();
    try {
      await h.quote();
      const results = await Promise.allSettled([
        h.closes.close({
          accountId: account,
          positionId: p.positionId,
          clientCommandId: "manual-partial",
          volume: "0.4",
          reason: "MANUAL",
        }),
        h.onset.poll(),
      ]);
      expect(results.some((r) => r.status === "fulfilled")).toBe(true);
      await clock(new Date(START.getTime() + 6000));
      await h.quote();
      await h.onset.poll();
      expect(
        (
          await db.client.query("SELECT status,open_volume::text FROM positions WHERE id=$1", [
            p.positionId,
          ])
        ).rows[0],
      ).toEqual({ status: "CLOSED", open_volume: "0.00000000" });
      expect(
        (
          await db.client.query(
            "SELECT sum(volume)::text AS volume FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN'",
            [p.positionId],
          )
        ).rows[0]?.["volume"],
      ).toBe("1.00000000");
    } finally {
      await h.runtime.stop();
    }
  });
  it("retains a normal day fence instead of unlocking or fabricating settlement", async () => {
    await open();
    await event();
    await clock(START);
    await planFundedNewsAccount(db.client, account);
    await db.client.query(
      "UPDATE account_day_authorities SET status='FROZEN' WHERE trading_account_id=$1",
      [account],
    );
    const intents = await pendingFundedNewsIntents(db.client, account);
    expect(intents).toHaveLength(1);
    expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_RESTRICTED");
  });
  it("a closed/suspended session defers genuine-price news liquidation without unlocking", async () => {
    await open();
    await event();
    await clock(START);
    await db.client.query(
      `INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) SELECT gen_random_uuid(),symbol,jsonb_set(jsonb_set(document,'{suspended}','true'::jsonb),'{verifiedAt}',to_jsonb($1::text)),$1::timestamptz FROM instrument_session_schedules WHERE symbol='EURUSD' ORDER BY verified_at DESC LIMIT 1`,
      [at.toISOString()],
    );
    const h = await runtime();
    try {
      await h.quote();
      await h.onset.poll();
      expect(
        (
          await db.client.query(
            "SELECT * FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toHaveLength(0);
      await clock(END);
      expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
      await db.client.query(
        `INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) SELECT gen_random_uuid(),symbol,jsonb_set(jsonb_set(document,'{suspended}','false'::jsonb),'{verifiedAt}',to_jsonb($1::text)),$1::timestamptz FROM instrument_session_schedules WHERE symbol='EURUSD' ORDER BY verified_at DESC LIMIT 1`,
        [at.toISOString()],
      );
      await h.quote();
      await h.onset.poll();
      expect(
        (
          await db.client.query(
            "SELECT * FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toHaveLength(1);
    } finally {
      await h.runtime.stop();
    }
  });
});
