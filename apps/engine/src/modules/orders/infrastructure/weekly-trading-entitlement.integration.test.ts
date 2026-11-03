import { inspect } from "node:util";
import {
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "../../runtime/infrastructure/index.js";
import { EngineMarketData } from "../../market-data/application/engine-market-data.js";
import { QuoteStore } from "../../market-data/domain/quote-store.js";
import { MockMarketDataProvider, createLaunchSymbolRegistry } from "@propfirm/providers";
import type { LiveRiskService } from "../../risk/application/live-risk-service.js";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  assertExposureEntitlement,
  withTransaction,
  planFridayClosures,
  claimFridayClose,
  finishFridayClose,
  type InstrumentSessionSchedule,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  seedWeeklyTradingFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { PostgresOrderPersistence } from "./postgres-order-persistence.js";
import { PostgresExecutionPersistence } from "./postgres-execution-persistence.js";
import { PostgresPositionClosePersistence } from "./postgres-position-close-persistence.js";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { UtcEvaluationCalendar } from "../../risk/infrastructure/configured-broker-calendar.js";
import { FridayCloseWorker } from "../application/friday-close-worker.js";
import { PositionCloseService } from "../application/position-close-service.js";
import { EngineRuntime } from "../../runtime/application/index.js";
const NOW = new Date("2026-10-16T19:44:00Z");
describe("weekly entitlement and Friday queue real PostgreSQL", () => {
  let db: IsolatedTestDatabase, account: string, subscription: string;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
  }, 30000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });
  beforeEach(async () => {
    await resetDatabaseTables(db);
    await db.client.query("TRUNCATE instrument_session_schedules CASCADE", []);
    await setDatabaseRiskClock(db, NOW);
    const user = randomUUID();
    account = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,998001,$2,$2,'ACTIVE',$3,$3)",
      [user, `${user}@entitlement.test`, NOW],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE"}',1,$3,$3,$3)`,
      [account, user, NOW],
    );
    subscription = await seedWeeklyTradingFixture(db, account, NOW, ["EURUSD"]);
    await schedule("20:00:00");
  });
  async function schedule(close: string) {
    const document: InstrumentSessionSchedule = {
      symbol: "EURUSD",
      timeZone: "UTC",
      authority: "ISOLATED TEST",
      reference: "Friday race fixture",
      approvedBy: "TEST",
      verifiedAt: "2026-10-16T19:00:00Z",
      validFrom: "2026-10-12T00:00:00Z",
      validUntil: "2026-10-19T00:00:00Z",
      suspended: false,
      sessions: [
        { opensAt: "2026-10-12T00:00:00Z", closesAt: `2026-10-16T${close}Z`, fridayClose: true },
      ],
    };
    await db.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(document), document.verifiedAt],
    );
  }
  const eligible = () =>
    withTransaction(db.client.pool, (tx) => assertExposureEntitlement(tx, account, "EURUSD"));
  async function order(type: "MARKET" | "LIMIT" | "STOP" = "MARKET", symbol = "EURUSD") {
    return new PostgresOrderPersistence(db.client).createOrReplay({
      id: randomUUID(),
      command: {
        accountId: account,
        clientCommandId: randomUUID(),
        orderType: type,
        side: "BUY",
        symbol,
        requestedVolume: "1",
        requestedPrice: type === "MARKET" ? null : "1.1",
        stopLoss: null,
        takeProfit: null,
      },
      expectedAccountVersion: 0n,
      status: type === "MARKET" ? "ACCEPTED" : "PENDING",
      createdAt: NOW,
    });
  }
  async function open() {
    const o = await order();
    const position = randomUUID();
    const input = {
      accountId: account,
      orderId: o.order.id,
      expectedOrderStatus: "ACCEPTED" as const,
      executionId: randomUUID(),
      positionId: position,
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
      providerTimestamp: NOW,
      executedAt: NOW,
      requiredMargin: "100",
      policy: { maxOpenPositions: null, hedgingRestricted: false },
    };
    return {
      position,
      input,
      result: await new PostgresExecutionPersistence(db.client).persistOpeningExecution(input),
    };
  }
  function closes() {
    return new PostgresPositionClosePersistence(
      db.client,
      new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
    );
  }
  async function close(
    position: string,
    key: string,
    reason:
      | "MANUAL"
      | "FRIDAY_SESSION_CLOSE"
      | "STOP_LOSS"
      | "TAKE_PROFIT"
      | "BREACH_LIQUIDATION" = "MANUAL",
    volume = "1",
    version = 0n,
    openVolume = "1",
    gross = "0",
    validator?: () => void,
  ) {
    const at = (
      await db.client.query<{ at: Date }>("SELECT public.prop_venturas_risk_now() AS at", [])
    ).rows[0]!.at;
    return closes().close({
      accountId: account,
      positionId: position,
      clientCommandId: key,
      executionId: randomUUID(),
      volume,
      grossRealizedPnl: gross,
      expectedPositionVersion: version,
      expectedOpenVolume: openVolume,
      rawProviderBid: "1.1002",
      rawProviderAsk: "1.1004",
      effectiveBid: "1.1002",
      effectiveAsk: "1.1004",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.1002",
      executionPrice: "1.1002",
      closingCommission: "0",
      provider: "mock-provider",
      providerTimestamp: at,
      executedAt: at,
      reason,
      ...(validator ? { validateQuote: validator } : {}),
    });
  }
  it("cancels each due working state once and preserves the independently open instrument", async () => {
    const p = await open();
    const working = await Promise.all([order("LIMIT"), order("STOP"), order()]);
    const triggered = await order("STOP");
    await new PostgresOrderPersistence(db.client).triggerPending({
      accountId: account,
      orderId: triggered.order.id,
      expectedVersion: 0n,
      expectedAccountVersion: 0n,
      triggeredAt: NOW,
    });
    working.push(triggered);
    const other = (
      await db.client.query<{ document: InstrumentSessionSchedule }>(
        "SELECT document FROM instrument_session_schedules WHERE symbol='EURUSD' ORDER BY verified_at DESC LIMIT 1",
        [],
      )
    ).rows[0]!.document;
    other.symbol = "USDJPY";
    other.sessions[0]!.closesAt = "2026-10-16T22:00:00Z";
    await db.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'USDJPY',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(other), other.verifiedAt],
    );
    const independent = await order("LIMIT", "USDJPY");
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:00Z"));
    await Promise.all([planFridayClosures(db.client), planFridayClosures(db.client)]);
    await planFridayClosures(db.client);
    expect(
      (
        await db.client.query("SELECT status,rejection_code FROM orders WHERE id=ANY($1::uuid[])", [
          working.map((x) => x.order.id),
        ])
      ).rows,
    ).toEqual(
      working.map(() => ({ status: "CANCELLED", rejection_code: "FRIDAY_CUTOFF_CANCELLED" })),
    );
    expect(
      (await db.client.query("SELECT status FROM orders WHERE id=$1", [independent.order.id]))
        .rows[0]!["status"],
    ).toBe("PENDING");
    expect(
      (
        await db.client.query(
          "SELECT count(*)::int AS n FROM account_events WHERE event_type='FridayWorkingOrderCancelled'",
          [],
        )
      ).rows[0]!["n"],
    ).toBe(4);
    expect(
      (await db.client.query("SELECT status FROM orders WHERE id=$1", [p.input.orderId])).rows[0]![
        "status"
      ],
    ).toBe("FILLED");
    const intent = (await claimFridayClose(db.client))!;
    const key = `friday:${intent.id}:0`;
    await db.client.query(
      "INSERT INTO friday_close_attempts(id,intent_id,position_version,volume,command_id) VALUES($1,$2,0,1,$3)",
      [randomUUID(), intent.id, key],
    );
    await close(p.position, key, "FRIDAY_SESSION_CLOSE");
    await finishFridayClose(db.client, intent, null);
    expect((await db.client.query("SELECT state FROM friday_close_intents", [])).rows).toEqual([
      { state: "CLOSED" },
    ]);
  });
  it("retains Friday identity through restart, weekend and a holiday; closes on the verified reopening without releasing unproven history", async () => {
    const p = await open();
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:00Z"));
    const requests: string[] = [];
    const dispatch = {
      async close(input: { clientCommandId: string; volume: string }) {
        requests.push(input.clientCommandId);
        return close(
          p.position,
          input.clientCommandId,
          "FRIDAY_SESSION_CLOSE",
          input.volume,
          0n,
          "1",
          "10",
          () => {
            if (requests.length === 1) throw new Error("stale quote");
          },
        );
      },
    } as unknown as PositionCloseService;
    const authority = { ownsRecoveryAuthority: true } as unknown as EngineRuntime;
    const first = new FridayCloseWorker(db.client, authority, dispatch);
    await first.tick();
    await first.stop();
    await setDatabaseRiskClock(db, new Date("2026-10-17T12:00:00Z"));
    await planFridayClosures(db.client);
    expect(await claimFridayClose(db.client)).toBeUndefined();
    const next: InstrumentSessionSchedule = {
      symbol: "EURUSD",
      timeZone: "UTC",
      authority: "ISOLATED TEST",
      reference: "Explicit holiday and delayed opening fixture",
      approvedBy: "TEST",
      verifiedAt: "2026-10-18T12:00:00Z",
      validFrom: "2026-10-19T00:00:00Z",
      validUntil: "2026-10-26T00:00:00Z",
      suspended: false,
      sessions: [
        { opensAt: "2026-10-20T09:00:00Z", closesAt: "2026-10-23T20:00:00Z", fridayClose: true },
      ],
    };
    await db.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(next), next.verifiedAt],
    );
    await setDatabaseRiskClock(db, new Date("2026-10-19T10:00:00Z"));
    const restarted = new FridayCloseWorker(db.client, authority, dispatch);
    await restarted.tick();
    expect(requests).toHaveLength(1);
    await setDatabaseRiskClock(db, new Date("2026-10-20T09:00:00Z"));
    await expect(eligible()).rejects.toMatchObject({ code: "FRIDAY_CUTOFF" });
    await restarted.tick();
    await restarted.tick();
    await restarted.stop();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toBe(requests[0]);
    expect((await db.client.query("SELECT state FROM friday_close_intents", [])).rows).toEqual([
      { state: "CLOSED" },
    ]);
    expect(
      (
        await db.client.query(
          "SELECT count(*)::int AS n FROM trade_executions WHERE close_reason='FRIDAY_SESSION_CLOSE'",
          [],
        )
      ).rows[0]!["n"],
    ).toBe(1);
    expect(
      (
        await db.client.query(
          "SELECT status,diagnostic FROM account_day_authorities WHERE trading_account_id=$1",
          [account],
        )
      ).rows[0],
    ).toMatchObject({
      status: "BLOCKED",
      diagnostic: { permanent: true, fridayReductionOnly: true },
    });
    await expect(order()).rejects.toThrow();
  });
  it("cancels a blocked account's due orders without granting financial or opening authority", async () => {
    const pending = await order("LIMIT");
    await db.client.query(
      "UPDATE account_day_authorities SET status='BLOCKED',blocked_reason='HISTORY_FIXTURE',diagnostic=diagnostic||'{\"permanent\":true}'::jsonb WHERE trading_account_id=$1",
      [account],
    );
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:00Z"));
    await planFridayClosures(db.client);
    expect(
      (await db.client.query("SELECT status FROM orders WHERE id=$1", [pending.order.id])).rows[0]![
        "status"
      ],
    ).toBe("CANCELLED");
    expect(
      (
        await db.client.query(
          "SELECT status FROM account_day_authorities WHERE trading_account_id=$1",
          [account],
        )
      ).rows[0]!["status"],
    ).toBe("BLOCKED");
    await expect(order()).rejects.toThrow();
  });
  it("limits planner transactions to fifty accounts and resumes discovered order-only work after restart", async () => {
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
      SELECT gen_random_uuid(),user_id,gen_random_uuid()::text,'COMPETITION','USD',10000,10000,10000,0,0,'ACTIVE','{}',1,$2,$2 FROM trading_accounts CROSS JOIN generate_series(1,60) WHERE id=$1`,
      [account, NOW],
    );
    await db.client.query(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at)
      SELECT gen_random_uuid(),id,gen_random_uuid()::text,'LIMIT','BUY','EURUSD',1,1.1,'PENDING',$2 FROM trading_accounts WHERE id<>$1`,
      [account, NOW],
    );
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:00Z"));
    const start = performance.now();
    await planFridayClosures(db.client);
    const first = (
      await db.client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM orders WHERE status='CANCELLED'",
        [],
      )
    ).rows[0]!["n"];
    expect(first).toBe(50);
    await planFridayClosures(db.client);
    await planFridayClosures(db.client);
    expect(
      (
        await db.client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM orders WHERE status='CANCELLED'",
          [],
        )
      ).rows[0]!["n"],
    ).toBe(60);
    expect(
      (
        await db.client.query(
          "SELECT count(*)::int AS n FROM account_events WHERE event_type='FridayWorkingOrderCancelled'",
          [],
        )
      ).rows[0]!["n"],
    ).toBe(60);
    console.info(
      JSON.stringify({
        event: "FRIDAY_PLANNER_BATCH_MEASUREMENT",
        accounts: 60,
        maxAccountsPerTransaction: 50,
        totalMilliseconds: performance.now() - start,
      }),
    );
  });
  it("reconciles a lost Friday settlement response through real Engine serialization while preserving quarantine", async () => {
    const p = await open();
    await db.client.query(
      "INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at) VALUES($1,'TRAILING_BALANCE',100000,96000,4,$2)",
      [account, NOW],
    );
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:00Z"));
    await planFridayClosures(db.client);
    const intent = (await claimFridayClose(db.client))!,
      key = `friday:${intent.id}:0`;
    await db.client.query(
      "INSERT INTO friday_close_attempts(id,intent_id,position_version,volume,command_id) VALUES($1,$2,0,1,$3)",
      [randomUUID(), intent.id, key],
    );
    const at = new Date("2026-10-20T09:00:00Z");
    await setDatabaseRiskClock(db, at);
    const document: InstrumentSessionSchedule = {
      symbol: "EURUSD",
      timeZone: "UTC",
      authority: "ISOLATED TEST",
      reference: "Tuesday quote recovery fixture",
      approvedBy: "TEST",
      verifiedAt: "2026-10-18T12:00:00Z",
      validFrom: "2026-10-19T00:00:00Z",
      validUntil: "2026-10-26T00:00:00Z",
      suspended: false,
      sessions: [
        { opensAt: "2026-10-20T09:00:00Z", closesAt: "2026-10-23T20:00:00Z", fridayClose: true },
      ],
    };
    await db.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(document), document.verifiedAt],
    );
    const provider = new MockMarketDataProvider(),
      clock = { now: () => at };
    const marketData = new EngineMarketData({
      provider,
      clock,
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
      clock,
    );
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
    const persistence = new LostResponsePersistence(
      db.client,
      new DrizzleChallengeSettledExecutionMetrics(db.client, new UtcEvaluationCalendar()),
    );
    const service = new PositionCloseService(
      runtime,
      marketData,
      {
        ensureDailyRiskForSettlement: () => {
          throw new Error("Friday cannot fabricate history");
        },
        evaluateSettledAccount: () => Promise.resolve(),
      } as unknown as LiveRiskService,
      persistence,
      { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
    );
    const command = {
      accountId: account,
      positionId: p.position,
      clientCommandId: key,
      volume: "1",
      reason: "FRIDAY_SESSION_CLOSE" as const,
      occurredAt: at,
    };
    try {
      await runtime.start();
      expect(runtime.terminalRecoveryAvailable).toBe(true);
      await expect(
        withTransaction(db.client.pool, async (tx) => {
          await tx.query("SELECT public.begin_friday_close_reduction($1,$2,$3,$4)", [
            account,
            p.position,
            key,
            at,
          ]);
          await tx.query(
            `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at)
          VALUES($1::uuid,$2,$1::text,'LIMIT','BUY','EURUSD',1,1.1,'PENDING',$3)`,
            [randomUUID(), account, at],
          );
        }),
      ).rejects.toMatchObject({ code: "23514", message: "FRIDAY_REDUCTION_ONLY" });
      await expect(service.close(command)).rejects.toMatchObject({ code: "FEED_UNAVAILABLE" });
      await provider.emitTick({
        symbol: "EURUSD",
        rawSymbol: "EURUSD",
        bid: "1.1002",
        ask: "1.1004",
        providerTimestamp: at.toISOString(),
        receivedTimestamp: at.toISOString(),
        marketState: "OPEN",
      });
      await expect(service.close(command)).rejects.toMatchObject({ code: "PERSISTENCE_FAILURE" });
      expect(runtime.hotState!.requireAccount(account).positions).toHaveLength(1);
      await expect(service.close(command)).resolves.toMatchObject({
        replayed: true,
        remainingVolume: "0.00000000",
      });
      expect(runtime.hotState!.requireAccount(account).positions).toHaveLength(0);
      expect(runtime.isAccountQuarantined(account)).toBe(true);
      expect(() => runtime.executeAccountCommand(account, () => Promise.resolve())).toThrow();
      expect(
        (
          await db.client.query(
            "SELECT count(*)::int AS n FROM trade_executions WHERE close_reason='FRIDAY_SESSION_CLOSE'",
            [],
          )
        ).rows[0]!["n"],
      ).toBe(1);
    } finally {
      await runtime.stop();
    }
  });
  it("paid current evaluation trades; no crypto schedule can be configured", async () => {
    await expect(eligible()).resolves.toBeUndefined();
    await expect(order()).resolves.toMatchObject({ outcome: "CREATED" });
    await expect(
      db.client.query(
        "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) SELECT $1,'BTCUSD',document,verified_at FROM instrument_session_schedules LIMIT 1",
        [randomUUID()],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("paid period is half-open and payment before activation cannot authorize", async () => {
    await setDatabaseRiskClock(db, new Date("2026-10-11T23:59:59Z"));
    await expect(eligible()).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
    await setDatabaseRiskClock(db, new Date("2026-10-19T00:00:00Z"));
    await expect(eligible()).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
  });
  it.each(["EVALUATION_EXPIRED", "FUNDED_LOCKED", "PAYMENT_REVIEW"])(
    "rejects billing state %s while preserving canonical risk",
    async (state) => {
      await db.client.query("UPDATE weekly_subscriptions SET billing_state=$2 WHERE id=$1", [
        subscription,
        state,
      ]);
      await expect(eligible()).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
      expect(
        (await db.client.query("SELECT status FROM trading_accounts WHERE id=$1", [account]))
          .rows[0]!["status"],
      ).toBe("ACTIVE");
    },
  );
  it("payment entitlement never clears independent risk failure", async () => {
    await db.client.query(
      "UPDATE trading_accounts SET status='LOCKED',lock_reason='RISK' WHERE id=$1",
      [account],
    );
    await expect(eligible()).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
  });
  it("stale accepted order and pending activation are independently rejected at cutoff", async () => {
    const o = await order("LIMIT");
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
    await expect(
      new PostgresOrderPersistence(db.client).triggerPending({
        accountId: account,
        orderId: o.order.id,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: "FRIDAY_CUTOFF" });
    await expect(order()).rejects.toMatchObject({ code: "FRIDAY_CUTOFF" });
  });
  it("samples Friday authority after an account-lock wait while the planner races pending activation", async () => {
    const p = await open();
    const o = await order("LIMIT");
    const blocker = await db.client.pool.connect();
    let activation: Promise<PromiseSettledResult<unknown>> | undefined;
    let planning: Promise<PromiseSettledResult<unknown>> | undefined;
    try {
      await blocker.query("BEGIN");
      const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!
        .pid;
      await blocker.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [account]);
      async function settled(promise: Promise<unknown>): Promise<PromiseSettledResult<unknown>> {
        try {
          return { status: "fulfilled", value: await promise };
        } catch (reason: unknown) {
          return { status: "rejected", reason };
        }
      }
      activation = settled(
        new PostgresOrderPersistence(db.client).triggerPending({
          accountId: account,
          orderId: o.order.id,
          expectedVersion: 0n,
          expectedAccountVersion: 0n,
          triggeredAt: NOW,
        }),
      );
      async function blocked(count: number) {
        const end = Date.now() + 3000;
        while (Date.now() < end) {
          const waiting = (
            await db.client.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>$1 AND wait_event_type='Lock' AND query LIKE '%trading_accounts%'",
              [pid],
            )
          ).rows[0]!.n;
          if (waiting >= count) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error("Expected account-lock wait was not observed");
      }
      await blocked(1);
      await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
      planning = settled(planFridayClosures(db.client));
      await blocked(2);
      await blocker.query("COMMIT");
      expect(await activation).toMatchObject({
        status: "rejected",
        reason: { code: "FRIDAY_CUTOFF" },
      });
      expect(await planning).toMatchObject({ status: "fulfilled", value: 1 });
      expect(
        (await db.client.query("SELECT status FROM orders WHERE id=$1", [o.order.id])).rows[0]![
          "status"
        ],
      ).toBe("CANCELLED");
      expect(
        (await db.client.query("SELECT position_id,state FROM friday_close_intents", [])).rows,
      ).toEqual([{ position_id: p.position, state: "PENDING" }]);
      expect(
        (
          await db.client.query(
            "SELECT count(*)::text AS n FROM positions WHERE trading_account_id=$1",
            [account],
          )
        ).rows[0]!["n"],
      ).toBe("1");
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled([activation, planning]);
    }
  }, 10000);
  it("rechecks billing at actual opening execution after acceptance", async () => {
    const { input } = await open();
    const o = await order();
    await db.client.query(
      "UPDATE weekly_subscriptions SET billing_state='EVALUATION_EXPIRED' WHERE id=$1",
      [subscription],
    );
    await expect(
      new PostgresExecutionPersistence(db.client).persistOpeningExecution({
        ...input,
        orderId: o.order.id,
        executionId: randomUUID(),
        positionId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
    expect(
      (
        await db.client.query(
          "SELECT count(*)::text AS n FROM positions WHERE trading_account_id=$1",
          [account],
        )
      ).rows[0]!["n"],
    ).toBe("1");
  });
  it.each(["MANUAL", "STOP_LOSS", "TAKE_PROFIT"] as const)(
    "billing lock preserves %s settlement",
    async (reason) => {
      const p = await open();
      await db.client.query(
        "UPDATE weekly_subscriptions SET billing_state='FUNDED_LOCKED' WHERE id=$1",
        [subscription],
      );
      await expect(close(p.position, randomUUID(), reason)).resolves.toMatchObject({
        remainingVolume: "0.00000000",
        balance: "100000.00000000",
      });
    },
  );
  it("plans exactly at 15 minutes, deduplicates concurrent workers, persists retry and restart", async () => {
    const p = await open();
    expect(await planFridayClosures(db.client)).toBe(0);
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
    await Promise.all([planFridayClosures(db.client), planFridayClosures(db.client)]);
    const claims = await Promise.all([claimFridayClose(db.client), claimFridayClose(db.client)]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const i = claims.find(Boolean)!;
    expect(i.position_id).toBe(p.position);
    await finishFridayClose(db.client, i, "FEED_UNAVAILABLE");
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:05Z"));
    const retried = (await claimFridayClose(db.client))!;
    expect(retried).toMatchObject({ id: i.id, attempts: 2 });
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:36Z"));
    expect(await claimFridayClose(db.client)).toMatchObject({ id: i.id, attempts: 3 });
  });
  it.each(["MANUAL", "STOP_LOSS", "TAKE_PROFIT", "BREACH_LIQUIDATION"] as const)(
    "Friday execution and %s contend without duplicate journal effects",
    async (raceReason) => {
      const p = await open();
      await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
      await planFridayClosures(db.client);
      const i = (await claimFridayClose(db.client))!,
        key = `friday:${i.id}:0`;
      await db.client.query(
        "INSERT INTO friday_close_attempts(id,intent_id,position_version,volume,command_id) VALUES($1,$2,0,1,$3)",
        [randomUUID(), i.id, key],
      );
      if (raceReason === "BREACH_LIQUIDATION")
        await db.client.query(
          "UPDATE trading_accounts SET status='BREACH_PROCESSING' WHERE id=$1",
          [account],
        );
      const results = await Promise.allSettled([
        close(p.position, key, "FRIDAY_SESSION_CLOSE", "1", 0n, "1", "10"),
        close(p.position, "manual-race", raceReason, "1", 0n, "1", "10"),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(
        (
          await db.client.query(
            "SELECT count(*)::text AS n FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN'",
            [p.position],
          )
        ).rows[0]!["n"],
      ).toBe("1");
      expect(
        (await db.client.query("SELECT balance::text FROM trading_accounts WHERE id=$1", [account]))
          .rows[0]!["balance"],
      ).toBe("100010.00000000");
      expect(
        (
          await db.client.query(
            "SELECT count(*)::text AS n FROM balance_mutations WHERE trading_account_id=$1 AND source_type='TRADE_SETTLEMENT'",
            [account],
          )
        ).rows[0]!["n"],
      ).toBe("1");
      await finishFridayClose(db.client, i, null);
      expect(
        (await db.client.query("SELECT state FROM friday_close_intents WHERE id=$1", [i.id]))
          .rows[0]!["state"],
      ).toBe("CLOSED");
    },
  );
  it("rejects quotes that expire during transaction waits without creating execution evidence", async () => {
    const p = await open(),
      o = await order();
    await expect(
      new PostgresExecutionPersistence(db.client).persistOpeningExecution({
        ...p.input,
        orderId: o.order.id,
        executionId: randomUUID(),
        positionId: randomUUID(),
        quoteValidUntil: NOW,
      }),
    ).rejects.toMatchObject({ code: "FEED_UNAVAILABLE" });
    expect(
      (
        await db.client.query(
          "SELECT count(*)::text AS n FROM trade_executions WHERE trading_account_id=$1",
          [account],
        )
      ).rows[0]!["n"],
    ).toBe("1");
  });
  it("billing expiration prevents a stale pending order activation", async () => {
    const o = await order("LIMIT");
    await db.client.query(
      "UPDATE weekly_subscriptions SET billing_state='EVALUATION_EXPIRED' WHERE id=$1",
      [subscription],
    );
    await expect(
      new PostgresOrderPersistence(db.client).triggerPending({
        accountId: account,
        orderId: o.order.id,
        expectedVersion: 0n,
        expectedAccountVersion: 0n,
        triggeredAt: NOW,
      }),
    ).rejects.toMatchObject({ code: "BILLING_NOT_ENTITLED" });
    expect(
      (await db.client.query("SELECT status FROM orders WHERE id=$1", [o.order.id])).rows[0]![
        "status"
      ],
    ).toBe("PENDING");
  });
  it("settles a partial remainder with the Friday reason once, including replay after market close", async () => {
    const p = await open();
    await close(p.position, "partial-ok", "MANUAL", "0.4");
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
    await planFridayClosures(db.client);
    const i = (await claimFridayClose(db.client))!,
      key = `friday:${i.id}:1`;
    await db.client.query(
      "INSERT INTO friday_close_attempts(id,intent_id,position_version,volume,command_id) VALUES($1,$2,1,0.6,$3)",
      [randomUUID(), i.id, key],
    );
    await expect(
      close(p.position, key, "FRIDAY_SESSION_CLOSE", "0.6", 1n, "0.6", "10"),
    ).resolves.toMatchObject({ remainingVolume: "0.00000000", balance: "100010.00000000" });
    await setDatabaseRiskClock(db, new Date("2026-10-16T20:00Z"));
    await expect(
      close(p.position, key, "FRIDAY_SESSION_CLOSE", "0.6", 1n, "0.6", "10"),
    ).resolves.toMatchObject({ replayed: true });
    expect(
      (
        await db.client.query(
          "SELECT close_reason FROM trade_executions WHERE position_id=$1 AND close_reason='FRIDAY_SESSION_CLOSE'",
          [p.position],
        )
      ).rows,
    ).toHaveLength(1);
    await expect(
      db.client.query("UPDATE friday_close_attempts SET volume=1 WHERE command_id=$1", [key]),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("quote outage leaves a durable retry without any invented execution, then a valid quote settles it", async () => {
    const p = await open();
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
    await planFridayClosures(db.client);
    const i = (await claimFridayClose(db.client))!,
      key = `friday:${i.id}:0`;
    await db.client.query(
      "INSERT INTO friday_close_attempts(id,intent_id,position_version,volume,command_id) VALUES($1,$2,0,1,$3)",
      [randomUUID(), i.id, key],
    );
    await expect(
      close(p.position, key, "FRIDAY_SESSION_CLOSE", "1", 0n, "1", "10", () => {
        throw new Error("quote outage");
      }),
    ).rejects.toMatchObject({ code: "FEED_UNAVAILABLE" });
    expect(
      (await db.client.query("SELECT balance::text FROM trading_accounts WHERE id=$1", [account]))
        .rows[0]!["balance"],
    ).toBe("100000.00000000");
    expect(
      (
        await db.client.query(
          "SELECT count(*)::text AS n FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN'",
          [p.position],
        )
      ).rows[0]!["n"],
    ).toBe("0");
    await finishFridayClose(db.client, i, "FEED_UNAVAILABLE");
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:05Z"));
    expect(await claimFridayClose(db.client)).toMatchObject({ id: i.id, attempts: 2 });
    await expect(
      close(p.position, key, "FRIDAY_SESSION_CLOSE", "1", 0n, "1", "10"),
    ).resolves.toMatchObject({ balance: "100010.00000000" });
    await planFridayClosures(db.client);
    expect(
      (
        await db.client.query(
          "SELECT outcome,evidence FROM friday_close_attempts WHERE command_id=$1",
          [key],
        )
      ).rows[0],
    ).toMatchObject({ outcome: "SETTLED", evidence: { recoveredFromLedger: true } });
  });
  it("recreates the Engine Friday processor after a failed dispatch and settles the same durable command once", async () => {
    const p = await open();
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
    const requests: { clientCommandId: string; volume: string }[] = [];
    const dispatch = {
      async close(input: { clientCommandId: string; volume: string }) {
        requests.push(input);
        if (requests.length === 1)
          throw Object.assign(new Error("quote unavailable"), { code: "FEED_UNAVAILABLE" });
        return close(
          p.position,
          input.clientCommandId,
          "FRIDAY_SESSION_CLOSE",
          input.volume,
          0n,
          "1",
          "10",
        );
      },
    } as unknown as PositionCloseService;
    const authority = { ownsRecoveryAuthority: true } as unknown as EngineRuntime;
    const first = new FridayCloseWorker(db.client, authority, dispatch);
    await first.tick();
    await first.stop();
    expect(
      (await db.client.query("SELECT balance::text FROM trading_accounts WHERE id=$1", [account]))
        .rows[0]!["balance"],
    ).toBe("100000.00000000");
    expect(
      (await db.client.query("SELECT outcome,evidence FROM friday_close_attempts", [])).rows[0],
    ).toMatchObject({ outcome: "RETRY_REQUIRED", evidence: { code: "FEED_UNAVAILABLE" } });
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45:05Z"));
    const restarted = new FridayCloseWorker(db.client, authority, dispatch);
    await restarted.tick();
    await restarted.tick();
    await restarted.stop();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(
      (await db.client.query("SELECT state FROM friday_close_intents", [])).rows[0]!["state"],
    ).toBe("CLOSED");
    expect((await db.client.query("SELECT outcome FROM friday_close_attempts", [])).rows).toEqual([
      { outcome: "SETTLED" },
    ]);
    expect(
      (
        await db.client.query(
          "SELECT count(*)::text AS n FROM trade_executions WHERE position_id=$1 AND close_reason='FRIDAY_SESSION_CLOSE'",
          [p.position],
        )
      ).rows[0]!["n"],
    ).toBe("1");
    expect(
      (
        await db.client.query(
          "SELECT count(*)::text AS n FROM balance_mutations WHERE trading_account_id=$1 AND source_type='TRADE_SETTLEMENT'",
          [account],
        )
      ).rows[0]!["n"],
    ).toBe("1");
    expect(
      (await db.client.query("SELECT balance::text FROM trading_accounts WHERE id=$1", [account]))
        .rows[0]!["balance"],
    ).toBe("100010.00000000");
    expect(
      (
        await db.client.query(
          "SELECT status FROM worker_heartbeats WHERE name='FRIDAY_CLOSE_ENGINE'",
          [],
        )
      ).rows[0]!["status"],
    ).toBe("COMPLETED");
  });
  it("a missing or stale configured schedule blocks current paid authority", async () => {
    const conflicting = (
      await db.client.query<{ document: InstrumentSessionSchedule }>(
        "SELECT document FROM instrument_session_schedules WHERE symbol='EURUSD' ORDER BY verified_at DESC LIMIT 1",
        [],
      )
    ).rows[0]!.document;
    conflicting.sessions[0]!.closesAt = "2026-10-16T21:00:00Z";
    await db.client.query(
      "INSERT INTO instrument_session_schedules(id,symbol,document,verified_at) VALUES($1,'EURUSD',$2::jsonb,$3)",
      [randomUUID(), JSON.stringify(conflicting), conflicting.verifiedAt],
    );
    await expect(eligible()).rejects.toMatchObject({ code: "MARKET_SCHEDULE_UNAVAILABLE" });
    await db.client.query("TRUNCATE instrument_session_schedules CASCADE", []);
    await expect(eligible()).rejects.toMatchObject({ code: "MARKET_SCHEDULE_UNAVAILABLE" });
    await schedule("20:00:00");
    await setDatabaseRiskClock(db, new Date("2026-10-12T00:00Z"));
    await expect(eligible()).rejects.toMatchObject({ code: "MARKET_SCHEDULE_STALE" });
  });
  it("planner foreign-key coordination and a manual close preserve account-first ordering", async () => {
    const p = await open();
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
    const schedule = (
      await db.client.query<{ id: string }>(
        "SELECT id FROM instrument_session_schedules WHERE symbol='EURUSD' ORDER BY verified_at DESC LIMIT 1",
        [],
      )
    ).rows[0]!;
    const cancellationScope = await withTransaction(db.client.pool, (tx) =>
      tx.query<{ accounts: string[] }>(
        "SELECT public.begin_friday_order_cancellations($1,$2,$3) AS accounts",
        [[account], schedule.id, new Date("2026-10-16T20:00:00Z")],
      ),
    );
    expect(cancellationScope.rows[0]!.accounts).toEqual([]);
    const results = await Promise.allSettled([
      planFridayClosures(db.client),
      close(p.position, "planner-manual-race", "MANUAL", "1", 0n, "1", "10"),
    ]);
    expect(
      results.every((r) => r.status === "fulfilled"),
      results
        .map((result) =>
          result.status === "rejected" ? inspect(result.reason, { depth: 5 }) : "fulfilled",
        )
        .join("\n"),
    ).toBe(true);
    await planFridayClosures(db.client);
    expect(
      (await db.client.query("SELECT balance::text FROM trading_accounts WHERE id=$1", [account]))
        .rows[0]!["balance"],
    ).toBe("100010.00000000");
    expect(
      (
        await db.client.query(
          "SELECT count(*)::text AS n FROM trade_executions WHERE position_id=$1 AND execution_type<>'OPEN'",
          [p.position],
        )
      ).rows[0]!["n"],
    ).toBe("1");
  });
  it("partial manual close leaves only remaining volume for Friday closure; market close prevents retry", async () => {
    const p = await open();
    await close(p.position, "partial", "MANUAL", "0.4");
    await setDatabaseRiskClock(db, new Date("2026-10-16T19:45Z"));
    await planFridayClosures(db.client);
    const i = (await claimFridayClose(db.client))!,
      key = `friday:${i.id}:1`;
    await db.client.query(
      "INSERT INTO friday_close_attempts(id,intent_id,position_version,volume,command_id) VALUES($1,$2,1,0.6,$3)",
      [randomUUID(), i.id, key],
    );
    await setDatabaseRiskClock(db, new Date("2026-10-16T20:00Z"));
    await expect(
      close(p.position, key, "FRIDAY_SESSION_CLOSE", "0.6", 1n, "0.6"),
    ).rejects.toMatchObject({ code: "FEED_UNAVAILABLE" });
    await finishFridayClose(db.client, i, "MARKET_CLOSED");
    expect(
      (await db.client.query("SELECT state FROM friday_close_intents WHERE id=$1", [i.id]))
        .rows[0]!["state"],
    ).toBe("UNRESOLVED");
    expect(await claimFridayClose(db.client)).toBeUndefined();
    expect(
      (await db.client.query("SELECT open_volume::text FROM positions WHERE id=$1", [p.position]))
        .rows[0]!["open_volume"],
    ).toBe("0.60000000");
  });

  it("ENG-GATE-entitlement refuses new exposure while a liquidation duty is unreconciled, but a reduction stays allowed", async () => {
    const challenge = (
      await db.client.query<{ challenge_id: string }>(
        `SELECT p.challenge_id FROM challenge_phases p
           JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
          WHERE a.trading_account_id = $1`,
        [account],
      )
    ).rows[0]!.challenge_id;
    const lifecycle = randomUUID();
    await db.client.query(
      `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
       VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)`,
      [lifecycle, challenge],
    );
    await db.client.query(
      "INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal) VALUES ($1, $2, 1)",
      [account, lifecycle],
    );
    await db.client.query(
      `UPDATE account_lifecycles
          SET state = 'OPEN', activated_at = $2::timestamptz,
              inactivity_deadline_at = $2::timestamptz + interval '240 hours', version = version + 1
        WHERE id = $1`,
      [lifecycle, new Date(NOW.getTime() - 48 * 3_600_000)],
    );
    const p = await open();
    await expect(eligible()).resolves.toBeUndefined();
    await db.client.query(
      `INSERT INTO account_liquidation_intents
         (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, available_at)
       VALUES ($1, $2, $3, 'SUBSCRIPTION_EXPIRY', $4, $5, $5)`,
      [randomUUID(), lifecycle, account, `gen-${randomUUID()}`, new Date(NOW.getTime() - 60_000)],
    );
    await expect(eligible()).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
    await expect(order()).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
    await expect(close(p.position, "gate-reduction")).resolves.toMatchObject({
      remainingVolume: "0.00000000",
    });
  });
});
