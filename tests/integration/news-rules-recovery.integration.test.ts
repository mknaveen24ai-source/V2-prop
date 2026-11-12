// Repository integration harness: composes built applications without cross-app source imports.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { loadDatabaseToolingConfig } from "../../packages/config/dist/database-tooling.js";
import {
  fundedNewsEntryCode,
  planFundedNewsAccount,
  discoverFundedNewsAccounts,
} from "../../packages/database/dist/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  seedManualNewsAdmin,
  publishManualNewsFixture,
  setDatabaseRiskClock,
  seedWeeklyTradingFixture,
  promoteWeeklyTradingFixtureToFunded,
  type IsolatedTestDatabase,
} from "../../packages/database/dist/test-utils/index.js";
import { PostgresOrderPersistence } from "../../apps/engine/dist/modules/orders/infrastructure/postgres-order-persistence.js";
import { PostgresExecutionPersistence } from "../../apps/engine/dist/modules/orders/infrastructure/postgres-execution-persistence.js";
import { PostgresPositionClosePersistence } from "../../apps/engine/dist/modules/orders/infrastructure/postgres-position-close-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../apps/engine/dist/modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { UtcEvaluationCalendar } from "../../apps/engine/dist/modules/risk/infrastructure/configured-broker-calendar.js";
import { NewsWindowOnsetService } from "../../apps/engine/dist/modules/challenge-rules/application/news-window-onset-service.js";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../apps/engine/dist/modules/runtime/infrastructure/index.js";
import { EngineRuntime } from "../../apps/engine/dist/modules/runtime/application/index.js";
import {
  MockMarketDataProvider,
  createLaunchSymbolRegistry,
} from "../../packages/providers/dist/index.js";
import { EngineMarketData, QuoteStore } from "../../apps/engine/dist/modules/market-data/index.js";
import { PositionCloseService } from "../../apps/engine/dist/modules/orders/application/position-close-service.js";
import type { LiveRiskService } from "../../apps/engine/dist/modules/risk/application/live-risk-service.js";
// PF-05 one-call guard reads pg_stat_user_functions; every pooled connection must track functions.
process.env["PGOPTIONS"] = `${process.env["PGOPTIONS"] ?? ""} -c track_functions=all`.trim();
const BEFORE = new Date("2026-10-14T11:59:59Z"),
  END = new Date("2026-10-14T12:06:00Z");
const folder = fileURLToPath(new URL("../../packages/database/src/migrations", import.meta.url));
describe("MANUAL-NEWS-001 retains RC1 publication and Engine recovery", () => {
  let db: IsolatedTestDatabase,
    admin: string,
    account: string,
    at: Date,
    orders: PostgresOrderPersistence;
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
  beforeEach(async () => {
    await resetDatabaseTables(db);
    await clock(BEFORE);
    admin = await seedManualNewsAdmin(db);
    eventIds.clear();
    await seedAccount();
  });
  async function seedAccount() {
    account = randomUUID();
    const user = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,(SELECT COALESCE(max(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)",
      [user, user + "@news.test", at],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE"}',1,$3,$3,$3,0)`,
      [account, user, at],
    );
    await seedWeeklyTradingFixture(db, account, at, ["EURUSD", "EURGBP"]);
    await promoteWeeklyTradingFixtureToFunded(db, account, at);
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,updated_at) VALUES($1,'STATIC',NULL,100000,98000,2,$2)",
      [account, at],
    );
    orders = new PostgresOrderPersistence(db.client);
  }
  async function order(type: "MARKET" | "STOP" | "LIMIT" = "MARKET", symbol = "EURUSD") {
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
        symbol,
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
  const initial = {
    providerEventId: "rc1-speech",
    title: "HIGH JPY speech",
    currency: "JPY",
    impact: "HIGH",
    scheduledAt: "2026-10-14T12:03:00Z",
  };
  const eventIds = new Map<string, string>();
  async function publish(
    events: readonly {
      providerEventId: string;
      title: string;
      currency: string;
      impact: string;
      scheduledAt: string;
      status?: string;
    }[] = [initial],
  ) {
    return publishManualNewsFixture(
      db,
      admin,
      events.map((e) => {
        let id = eventIds.get(e.providerEventId);
        if (!id) {
          id = randomUUID();
          eventIds.set(e.providerEventId, id);
        }
        return {
          id,
          title: e.title,
          currency: e.currency,
          impact: e.impact as "HIGH" | "MEDIUM" | "LOW",
          scheduledAt: new Date(e.scheduledAt).toISOString(),
          status: e.status === "CANCELLED" ? "CANCELLED" : "SCHEDULED",
        };
      }),
    );
  }
  async function runtime(lostResponse = false) {
    const provider = new MockMarketDataProvider(),
      clockSource = { now: () => at };
    const marketData = new EngineMarketData({
      provider,
      clock: clockSource,
      registry: createLaunchSymbolRegistry(),
      configuredCanonicalSymbols: ["EURUSD", "EURGBP"],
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
  it("keeps the original known missed-window obligation after a verified reschedule and cancels the old pending entry", async () => {
    const o = await order("STOP", "EURGBP");
    await publish();
    await clock(new Date("2026-10-14T12:07:00Z"));
    expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
    await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
    expect(
      (
        await db.client.query(
          "SELECT published_at FROM manual_news_publications ORDER BY version DESC LIMIT 1",
          [],
        )
      ).rows,
    ).toEqual([{ published_at: at }]);
    expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([account]);
    await expect(
      orders.triggerPending({
        accountId: account,
        orderId: o.order.id,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: at,
      }),
    ).rejects.toMatchObject({ code: "NEWS_LIQUIDATION_PENDING" });
    await planFundedNewsAccount(db.client, account);
    expect((await db.client.query("SELECT * FROM funded_news_restrictions", [])).rows).toHaveLength(
      1,
    );
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(1);
    const h = await runtime();
    try {
      expect((await h.onset.poll()).cancelledOrders).toBe(1);
      await h.onset.poll();
      expect(
        (await db.client.query("SELECT status FROM orders WHERE id=$1", [o.order.id])).rows,
      ).toEqual([{ status: "CANCELLED" }]);
      expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
      expect(
        (await db.client.query("SELECT state FROM funded_news_restrictions", [])).rows,
      ).toEqual([{ state: "COMPLETED" }]);
      expect((await db.client.query("SELECT * FROM trade_executions", [])).rows).toHaveLength(0);
      expect(
        (
          await db.client.query(
            "SELECT * FROM balance_mutations WHERE source_type='TRADE_SETTLEMENT'",
            [],
          )
        ).rows,
      ).toHaveLength(0);
      expect((await db.client.query("SELECT * FROM news_rule_events", [])).rows).toHaveLength(0);
      expect((await db.client.query("SELECT * FROM risk_breaches", [])).rows).toHaveLength(0);
      await clock(new Date("2026-10-14T13:00:00Z"));
      await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
      expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_RESTRICTED");
    } finally {
      await h.runtime.stop();
    }
  });

  it.each([
    ["before-onset reschedule", "2026-10-14T11:59:59.500Z", "reschedule", null],
    ["after-onset reschedule", "2026-10-14T12:02:00Z", "reschedule", "NEWS_LIQUIDATION_PENDING"],
    [
      "fully elapsed known reschedule",
      "2026-10-14T12:07:00Z",
      "reschedule",
      "NEWS_LIQUIDATION_PENDING",
    ],
    ["before-onset cancellation", "2026-10-14T11:59:59.500Z", "cancel", null],
    ["after-onset cancellation", "2026-10-14T12:02:00Z", "cancel", "NEWS_LIQUIDATION_PENDING"],
    ["elapsed cancellation", "2026-10-14T12:07:00Z", "cancel", "NEWS_LIQUIDATION_PENDING"],
    ["before-onset omission", "2026-10-14T11:59:59.500Z", "omit", null],
    ["after-onset omission", "2026-10-14T12:07:00Z", "omit", "NEWS_LIQUIDATION_PENDING"],
    ["metadata-only revision", "2026-10-14T12:07:00Z", "metadata", "NEWS_LIQUIDATION_PENDING"],
    ["identical publication", "2026-10-14T12:07:00Z", "repeat", "NEWS_LIQUIDATION_PENDING"],
  ])(
    "%s has consistent discovery, planning and final SQL fencing",
    async (_label, transition, kind, code) => {
      const o = await order("STOP");
      await publish();
      await clock(new Date(transition));
      const replacement =
        kind === "reschedule"
          ? { ...initial, scheduledAt: "2026-10-14T13:03:00Z" }
          : kind === "cancel"
            ? { ...initial, status: "CANCELLED" }
            : kind === "metadata"
              ? { ...initial, title: "Updated speech title" }
              : initial;
      await publish(kind === "omit" ? [] : [replacement]);
      // Repeated verification neither rewrites the effective timestamp nor duplicates work.
      await publish(kind === "omit" ? [] : [replacement]);
      await clock(new Date("2026-10-14T12:07:00Z"));
      expect(await fundedNewsEntryCode(db.client, account)).toBe(code);
      expect(await discoverFundedNewsAccounts(db.client)).toEqual(code ? [account] : []);
      await Promise.all([
        planFundedNewsAccount(db.client, account),
        planFundedNewsAccount(db.client, account),
      ]);
      expect(
        (await db.client.query("SELECT * FROM funded_news_restrictions", [])).rows,
      ).toHaveLength(code ? 1 : 0);
      expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(
        code ? 1 : 0,
      );
      if (code) {
        await expect(
          db.client.query("UPDATE orders SET status='TRIGGERED',triggered_at=$2 WHERE id=$1", [
            o.order.id,
            at,
          ]),
        ).rejects.toThrow(code);
        await expect(order("STOP")).rejects.toMatchObject({ code });
        const h = await runtime();
        try {
          await h.onset.poll();
          await h.onset.poll();
          expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
          expect((await orders.cancelPending(account, o.order.id, at, true)).outcome).toBe(
            "ALREADY_CANCELLED",
          );
          expect((await db.client.query("SELECT * FROM trade_executions", [])).rows).toHaveLength(
            0,
          );
        } finally {
          await h.runtime.stop();
        }
      }
    },
  );
  it("records genuinely elapsed first discovery without retroactive liquidation", async () => {
    await order("STOP");
    await open();
    await clock(new Date("2026-10-14T12:07:00Z"));
    await publish();
    expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
    await planFundedNewsAccount(db.client, account);
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(0);
    expect(
      (await db.client.query("SELECT evidence FROM economic_event_revisions", [])).rows[0]?.[
        "evidence"
      ],
    ).toMatchObject({ elapsedAtDiscovery: true });
  });
  it("does not resurrect a withdrawn future window when an old payload returns after expiry", async () => {
    await order("STOP");
    await publish();
    await clock(new Date("2026-10-14T11:59:59.500Z"));
    await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
    await clock(new Date("2026-10-14T12:07:00Z"));
    await publish();
    expect((await db.client.query("SELECT * FROM economic_event_revisions", [])).rows).toHaveLength(
      3,
    );
    expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
  });
  it.each([
    [2, "NEWS_RESTRICTED"],
    [7, null],
  ])(
    "preserves event unions and genuine gaps with a second event offset %s",
    async (offset, code) => {
      await publish([
        initial,
        {
          ...initial,
          providerEventId: "second-event",
          scheduledAt: new Date(Date.parse(initial.scheduledAt) + offset * 60000).toISOString(),
        },
      ]);
      await clock(END);
      expect(await fundedNewsEntryCode(db.client, account)).toBe(code);
    },
  );
  it.each([false, true])(
    "settles post-reschedule recovery exactly once through genuine quote pricing, lost acknowledgement=%s",
    async (lost) => {
      const p = await open();
      await publish();
      await clock(new Date("2026-10-14T12:07:00Z"));
      await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
      const h = await runtime(lost);
      try {
        await h.quote();
        await h.onset.poll();
        await h.onset.poll();
        expect(
          (await db.client.query("SELECT status FROM positions WHERE id=$1", [p.positionId])).rows,
        ).toEqual([{ status: "CLOSED" }]);
        expect(
          (
            await db.client.query(
              "SELECT execution_price::text,net_realized_pnl::text,provider_timestamp FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
              [],
            )
          ).rows,
        ).toEqual([
          { execution_price: "1.10030000", net_realized_pnl: "9.00000000", provider_timestamp: at },
        ]);
        expect(
          (
            await db.client.query("SELECT balance::text FROM trading_accounts WHERE id=$1", [
              account,
            ])
          ).rows,
        ).toEqual([{ balance: "100009.00000000" }]);
        expect(
          (
            await db.client.query(
              "SELECT * FROM balance_mutations WHERE source_type='TRADE_SETTLEMENT'",
              [],
            )
          ).rows,
        ).toHaveLength(1);
        expect(
          (await db.client.query("SELECT outcome FROM funded_news_attempts", [])).rows,
        ).toEqual([{ outcome: "SETTLED" }]);
        expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
        expect((await db.client.query("SELECT * FROM news_rule_events", [])).rows).toHaveLength(0);
        expect((await db.client.query("SELECT * FROM risk_breaches", [])).rows).toHaveLength(0);
      } finally {
        await h.runtime.stop();
      }
    },
  );
  it("retains missing-quote recovery through cancellation, metadata changes and a restarted Engine", async () => {
    await open();
    await publish();
    await clock(new Date("2026-10-14T12:07:00Z"));
    await publish([{ ...initial, status: "CANCELLED" }]);
    let h = await runtime();
    try {
      await h.onset.poll();
      expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
      expect(
        (
          await db.client.query(
            "SELECT * FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toHaveLength(0);
      await h.runtime.stop();
      await clock(new Date("2026-10-14T12:07:06Z"));
      await publish([{ ...initial, status: "CANCELLED", title: "Updated cancelled speech" }]);
      h = await runtime();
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
      expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
    } finally {
      await h.runtime.stop();
    }
  });
  it("reconciles an already closed position after a persisted plan without closing twice", async () => {
    const p = await open();
    await publish();
    await clock(new Date("2026-10-14T12:07:00Z"));
    await planFundedNewsAccount(db.client, account);
    const h = await runtime();
    try {
      await h.quote();
      await h.closes.close({
        accountId: account,
        positionId: p.positionId,
        clientCommandId: "manual-before-retry",
        volume: "1",
        reason: "MANUAL",
      });
      await publish([{ ...initial, status: "CANCELLED" }]);
      await h.onset.poll();
      expect(
        (
          await db.client.query(
            "SELECT * FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (await db.client.query("SELECT state FROM funded_news_restrictions", [])).rows,
      ).toEqual([{ state: "COMPLETED" }]);
    } finally {
      await h.runtime.stop();
    }
  });
  it("closes only the genuine remaining volume after a partial manual close and reschedule", async () => {
    const p = await open();
    await publish();
    await clock(new Date("2026-10-14T12:07:00Z"));
    const h = await runtime();
    try {
      await h.quote();
      await h.closes.close({
        accountId: account,
        positionId: p.positionId,
        clientCommandId: "manual-partial-rc1",
        volume: "0.4",
        reason: "MANUAL",
      });
      await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
      await h.onset.poll();
      await h.onset.poll();
      expect(
        (
          await db.client.query(
            "SELECT volume::text FROM trade_executions WHERE close_reason='NEWS_WINDOW'",
            [],
          )
        ).rows,
      ).toEqual([{ volume: "0.60000000" }]);
      expect(
        (
          await db.client.query(
            "SELECT sum(volume)::text AS volume FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN'",
            [p.positionId],
          )
        ).rows,
      ).toEqual([{ volume: "1.00000000" }]);
    } finally {
      await h.runtime.stop();
    }
  });

  async function blockedCount(minimum: number) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const n = (
        await db.client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0",
          [],
        )
      ).rows[0]!.n;
      if (n >= minimum) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error("Expected operations did not reach the calendar lock rendezvous");
  }
  it.each([true, false])(
    "serializes Worker reschedule with Engine planning in either calendar lock order, planner first=%s",
    async (plannerFirst) => {
      await order("STOP");
      await publish();
      await clock(new Date("2026-10-14T12:07:00Z"));
      const held = await db.client.pool.connect();
      const tasks: Promise<unknown>[] = [];
      let result: Promise<PromiseSettledResult<unknown>[]> | undefined;
      try {
        await held.query("BEGIN");
        await held.query("SELECT pg_advisory_xact_lock(hashtext('funded-news-calendar'))");
        const planning = () => planFundedNewsAccount(db.client, account);
        const publication = () => publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
        tasks.push(plannerFirst ? planning() : publication());
        // Observe actual PostgreSQL waits, without timing-based guesses.
        void tasks[0]!.catch(() => {});
        await blockedCount(1);
        tasks.push(plannerFirst ? publication() : planning());
        result = Promise.allSettled(tasks);
        await blockedCount(2);
        await held.query("COMMIT");
        expect((await result).map((x) => x.status)).toEqual(["fulfilled", "fulfilled"]);
        expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
        expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(
          1,
        );
      } finally {
        await held.query("ROLLBACK");
        await Promise.allSettled(tasks);
        held.release();
      }
    },
  );
  it("fences a pending trigger queued behind verified rescheduling publication", async () => {
    const o = await order("STOP");
    await publish();
    await clock(new Date("2026-10-14T12:07:00Z"));
    const held = await db.client.pool.connect();
    const tasks: Promise<unknown>[] = [];
    try {
      await held.query("BEGIN");
      await held.query("SELECT pg_advisory_xact_lock(hashtext('funded-news-calendar'))");
      tasks.push(publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]));
      void tasks[0]!.catch(() => {});
      await blockedCount(1);
      tasks.push(
        db.client.query("UPDATE orders SET status='TRIGGERED',triggered_at=$2 WHERE id=$1", [
          o.order.id,
          at,
        ]),
      );
      const results = Promise.allSettled(tasks);
      await blockedCount(2);
      await held.query("COMMIT");
      const settled = await results;
      expect(settled[0]!.status).toBe("fulfilled");
      expect(settled[1]!.status).toBe("rejected");
      if (settled[1]!.status === "rejected")
        expect(String(settled[1]!.reason)).toContain("NEWS_LIQUIDATION_PENDING");
      expect(
        (await db.client.query("SELECT status FROM orders WHERE id=$1", [o.order.id])).rows,
      ).toEqual([{ status: "PENDING" }]);
    } finally {
      await held.query("ROLLBACK");
      await Promise.allSettled(tasks);
      held.release();
    }
  });
  it("recovers several funded accounts independently after a shared reschedule", async () => {
    const first = account;
    await order("STOP");
    await seedAccount();
    const second = account;
    await order("LIMIT");
    await publish();
    await clock(new Date("2026-10-14T12:07:00Z"));
    await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([first, second].sort());
    const h = await runtime();
    try {
      expect((await h.onset.poll()).cancelledOrders).toBe(2);
      expect(
        (await db.client.query("SELECT state FROM funded_news_restrictions", [])).rows,
      ).toEqual([{ state: "COMPLETED" }, { state: "COMPLETED" }]);
      expect(await fundedNewsEntryCode(db.client, first)).toBeNull();
      expect(await fundedNewsEntryCode(db.client, second)).toBeNull();
    } finally {
      await h.runtime.stop();
    }
  });

  it("keeps one obligation identity across same-clock metadata publications after planning", async () => {
    await order("STOP");
    await clock(new Date("2026-10-14T12:02:00Z"));
    await publish();
    await publish([{ ...initial, title: "First metadata update" }]);
    await planFundedNewsAccount(db.client, account);
    const original = (await db.client.query("SELECT revision_id FROM funded_news_restrictions", []))
      .rows;
    await publish([{ ...initial, title: "Second metadata update" }]);
    await publish([{ ...initial, title: "Third metadata update" }]);
    await planFundedNewsAccount(db.client, account);
    expect(
      (await db.client.query("SELECT revision_id FROM funded_news_restrictions", [])).rows,
    ).toEqual(original);
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(1);
  });
  it("contains durable exposure linked to an old entry even when its position opened after the missed window", async () => {
    const p = await open();
    await publish();
    await clock(new Date("2026-10-14T12:07:00Z"));
    // Imported pre-correction history fixture: preserve actual order/execution
    // lineage and mark its historical opening late, without executing a new fill.
    await db.client.query("UPDATE positions SET opened_at=$2 WHERE id=$1", [p.positionId, at]);
    await db.client.query(
      "UPDATE trade_executions SET executed_at=$2 WHERE position_id=$1 AND execution_type='OPEN'",
      [p.positionId, at],
    );
    await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
    expect(await fundedNewsEntryCode(db.client, account)).toBe("NEWS_LIQUIDATION_PENDING");
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([account]);
    await planFundedNewsAccount(db.client, account);
    expect((await db.client.query("SELECT position_id FROM funded_news_intents", [])).rows).toEqual(
      [{ position_id: p.positionId }],
    );
    const h = await runtime();
    try {
      await h.quote();
      await h.onset.poll();
      expect(await fundedNewsEntryCode(db.client, account)).toBeNull();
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
  it("PF-05: set-based discovery returns exactly the rows of the per-account SQL at every clock offset", async () => {
    // Oracle: the pre-PF-05 statement, one function evaluation per FUNDED account.
    const oracleSql = `SELECT t.id FROM trading_accounts t WHERE t.purpose='FUNDED' AND (
    EXISTS(SELECT 1 FROM funded_news_restrictions n WHERE n.trading_account_id=t.id AND n.state='LOCKED') OR
    EXISTS(SELECT 1 FROM public.funded_news_account_obligations(t.id,public.prop_venturas_risk_now()))) ORDER BY t.id`;
    const oracle = async () =>
      (await db.client.query<{ id: string }>(oracleSql, [])).rows.map((r) => r.id);
    const exposed: string[] = [account];
    await open(); // funded account with an open position
    await seedAccount();
    exposed.push(account);
    await order("STOP"); // funded account with a pending order
    await seedAccount(); // funded account without exposure
    const idle = account;
    // Negatives that must appear in neither result: closed position, cancelled order, and a
    // CHALLENGE account that holds an open position.
    await seedAccount();
    const closed = account;
    const closedPosition = await open();
    await db.client.query(
      "UPDATE positions SET status='CLOSED',open_volume=0,closed_at=$2 WHERE id=$1",
      [closedPosition.positionId, at],
    );
    await seedAccount();
    const cancelledOrderAccount = account;
    const cancelledOrder = await order("STOP");
    await db.client.query("UPDATE orders SET status='CANCELLED' WHERE id=$1", [
      cancelledOrder.order.id,
    ]);
    const challenge = randomUUID();
    const challengeUser = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,(SELECT COALESCE(max(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)",
      [challengeUser, challengeUser + "@news.test", at],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE"}',1,$3,$3,$3,0)`,
      [challenge, challengeUser, at],
    );
    await seedWeeklyTradingFixture(db, challenge, at, ["EURUSD", "EURGBP"]);
    const challengeWithPosition = challenge;
    account = challenge;
    await open(); // CHALLENGE account that holds an open position
    await seedAccount();
    const locked = account;
    const lockedOrder = await order("STOP"); // orders cannot be created inside the blackout
    await publish();
    const offsets = [
      "2026-10-14T11:59:59Z", // before the window
      "2026-10-14T12:03:00Z", // at the event time
      "2026-10-14T12:04:30Z", // inside the window
      "2026-10-14T12:07:00Z", // after the window
    ];
    const seen: string[][] = [];
    for (const offset of offsets) {
      await clock(new Date(offset));
      const expected = await oracle();
      expect(await discoverFundedNewsAccounts(db.client)).toEqual(expected);
      seen.push(expected);
    }
    // LOCKED branch in isolation: plan while exposed, then cancel the order, leaving a FUNDED
    // account with a LOCKED restriction and neither position nor order.
    await clock(new Date("2026-10-14T12:04:30Z"));
    await planFundedNewsAccount(db.client, locked);
    expect((await orders.cancelPending(locked, lockedOrder.order.id, at, true)).outcome).toBe(
      "CANCELLED",
    );
    expect(
      (
        await db.client.query(
          "SELECT state FROM funded_news_restrictions WHERE trading_account_id=$1",
          [locked],
        )
      ).rows,
    ).toEqual([{ state: "LOCKED" }]);
    expect(
      (
        await db.client.query(
          "SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED')",
          [locked],
        )
      ).rows,
    ).toHaveLength(0);
    // Reschedule after the missed window and persist a LOCKED restriction: both branches.
    await publish([{ ...initial, scheduledAt: "2026-10-14T13:03:00Z" }]);
    await planFundedNewsAccount(db.client, exposed[0]!);
    for (const offset of [...offsets, "2026-10-14T13:04:00Z"]) {
      await clock(new Date(offset));
      const expected = await oracle();
      expect(await discoverFundedNewsAccounts(db.client)).toEqual(expected);
      seen.push(expected);
    }
    const everything = new Set(seen.flat());
    expect(everything.has(idle)).toBe(false);
    expect(everything.has(challenge)).toBe(false);
    expect(everything.has(closed)).toBe(false);
    expect(everything.has(cancelledOrderAccount)).toBe(false);
    expect(everything.has(challengeWithPosition)).toBe(false);
    expect(seen.at(-1)).toContain(locked);
    // One-call guard: one discovery pass evaluates funded_news_due_revisions exactly once.
    const calls = async () => {
      await db.client.query("SELECT pg_stat_clear_snapshot()", []);
      return Number(
        (
          await db.client.query<{ c: string }>(
            "SELECT COALESCE((SELECT calls FROM pg_stat_user_functions WHERE funcname='funded_news_due_revisions'),0)::text AS c",
            [],
          )
        ).rows[0]!.c,
      );
    };
    const funded = Number(
      (
        await db.client.query<{ c: string }>(
          "SELECT count(*)::text AS c FROM trading_accounts WHERE purpose='FUNDED'",
          [],
        )
      ).rows[0]!.c,
    );
    expect(funded).toBeGreaterThanOrEqual(3);
    await db.client.query("SELECT pg_stat_force_next_flush()", []);
    const callsBefore = await calls();
    await discoverFundedNewsAccounts(db.client);
    await db.client.query("SELECT pg_stat_force_next_flush()", []);
    expect((await calls()) - callsBefore).toBe(1);
    expect(everything.size).toBeGreaterThan(0);
    expect(seen.some((rows) => rows.length === 0)).toBe(true);
  });
});
