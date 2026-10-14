import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type {
  TraderOrderSide,
  TraderTradeExecutionType,
  TraderAnalyticsQuery,
} from "@propfirm/contracts/trading";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { EngineTradingClient } from "../infrastructure/engine-trading.client.js";
import {
  TRADER_ANALYTICS_SQL,
  readTraderAnalytics,
  traderAnalyticsParameters,
} from "./trader-analytics-read.persistence.js";
import { TradingAccountNotFoundError, TradingService } from "../application/trading.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const OPENED_AT = "2026-10-01T08:00:00.000Z";
const CLOSED_AT = "2026-10-01T11:00:00.000Z";
interface ClosingFill {
  readonly type: Exclude<TraderTradeExecutionType, "OPEN">;
  readonly volume: string;
  readonly price?: string;
  readonly gross?: string | null;
  readonly net?: string | null;
  readonly commission?: string;
  readonly swap?: string;
  readonly id?: string;
  readonly at?: string;
}

// These fixtures are durable execution evidence in a newly created isolated PostgreSQL DB.
describe("trader analytics (PostgreSQL)", () => {
  let database: IsolatedTestDatabase;
  let service: TradingService;
  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new TradingService(
      { database: database.client } as unknown as RuntimeClients,
      {} as EngineTradingClient,
    );
  }, 30_000);
  afterEach(async () => {
    if (database !== undefined) await resetDatabaseTables(database);
  });
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  async function seedUser(label = "owner"): Promise<string> {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO users (id, display_number, email_normalized, email_original, status, created_at, updated_at)
      VALUES ($1, (SELECT COALESCE(MAX(display_number), 0) + 1 FROM users), $2, $2, 'ACTIVE', $3, $3)`,
      [id, `${label}@example.test`, OPENED_AT],
    );
    return id;
  }
  async function seedAccount(
    userId: string,
    publicId = "PF-OWNER",
    status = "ACTIVE",
    purpose = "COMPETITION",
  ): Promise<string> {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO trading_accounts
      (id, user_id, public_account_id, purpose, currency, starting_balance, balance, equity_snapshot, floating_pnl_snapshot,
       realized_pnl_snapshot, used_margin_snapshot, status, rule_snapshot, rule_snapshot_version, created_at, updated_at)
      VALUES ($1, $2, $3, $4, 'USD', 100000, 100000, 100000, 0, 0, 0, $5, '{}'::jsonb, 1, $6, $6)`,
      [id, userId, publicId, purpose, status, OPENED_AT],
    );
    return id;
  }
  async function seedExecution(
    accountId: string,
    tradeId: string,
    symbol: string,
    side: TraderOrderSide,
    type: TraderTradeExecutionType | "PENDING_TRIGGER",
    volume: string,
    price: string,
    at: string,
    gross: string | null = null,
    net: string | null = null,
    commission = "0",
    swap = "0",
    id: string = randomUUID(),
  ): Promise<string> {
    await database.client.query(
      `INSERT INTO trade_executions
      (id, trading_account_id, position_id, execution_type, symbol, side, volume, execution_price, commission, swap,
       gross_realized_pnl, net_realized_pnl, executed_at, created_at, provider_reference, rule_snapshot_version)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,'private-provider-reference',1)`,
      [id, accountId, tradeId, type, symbol, side, volume, price, commission, swap, gross, net, at],
    );
    return id;
  }
  async function seedTrade(
    accountId: string,
    options: Readonly<{
      id?: string;
      symbol?: string;
      side?: TraderOrderSide;
      status?: "OPEN" | "CLOSING" | "CLOSED";
      closedAt?: string;
      openedAt?: string;
      openingCommission?: string;
      openingSwap?: string;
      initialVolume?: string;
      entryPrice?: string;
      closes?: readonly ClosingFill[];
    }> = {},
  ) {
    const tradeId = options.id ?? randomUUID();
    const symbol = options.symbol ?? "XAUUSD";
    const side = options.side ?? "BUY";
    const initialVolume = options.initialVolume ?? "1";
    const entryPrice = options.entryPrice ?? "2300.12";
    const status = options.status ?? "CLOSED";
    const closedAt = options.closedAt ?? CLOSED_AT;
    await database.client.query(
      `INSERT INTO positions (id, trading_account_id, symbol, side, initial_volume, open_volume, entry_price, opened_at, closed_at, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        tradeId,
        accountId,
        symbol,
        side,
        initialVolume,
        status === "CLOSED" ? "0" : "0.6",
        entryPrice,
        options.openedAt ?? OPENED_AT,
        status === "CLOSED" ? closedAt : null,
        status,
      ],
    );
    const executionIds = [
      await seedExecution(
        accountId,
        tradeId,
        symbol,
        side,
        "OPEN",
        initialVolume,
        entryPrice,
        options.openedAt ?? OPENED_AT,
        null,
        null,
        options.openingCommission ?? "1",
        options.openingSwap ?? "0",
      ),
    ];
    const closes = options.closes ?? [
      {
        type: "CLOSE",
        volume: initialVolume,
        price: "2310.12",
        gross: "100",
        net: "94",
        commission: "5",
      },
    ];
    for (const [index, fill] of closes.entries()) {
      const at =
        fill.at ??
        new Date(Date.parse(closedAt) - (closes.length - index - 1) * 60_000).toISOString();
      executionIds.push(
        await seedExecution(
          accountId,
          tradeId,
          symbol,
          side === "BUY" ? "SELL" : "BUY",
          fill.type,
          fill.volume,
          fill.price ?? "2310.12",
          at,
          fill.gross === undefined ? "100" : fill.gross,
          fill.net === undefined ? "94" : fill.net,
          fill.commission ?? "5",
          fill.swap ?? "0",
          fill.id,
        ),
      );
    }
    return { tradeId, executionIds };
  }
  async function owner(status = "ACTIVE", purpose = "COMPETITION") {
    const userId = await seedUser();
    const accountId = await seedAccount(userId, "PF-OWNER", status, purpose);
    return { userId, accountId };
  }
  async function list(userId: string, query: TraderAnalyticsQuery = {}) {
    return service.getAnalytics(userId, "PF-OWNER", query);
  }

  async function trade(
    accountId: string,
    net: string,
    options: Parameters<typeof seedTrade>[1] = {},
  ) {
    return seedTrade(accountId, {
      ...options,
      closes: [{ type: "CLOSE", volume: "1", gross: net, net, commission: "0" }],
    });
  }

  it("returns the complete empty-account contract", async () => {
    const { userId } = await owner();
    expect(await list(userId)).toEqual({
      summary: {
        netRealizedPnl: "0.00000000",
        grossRealizedPnl: "0.00000000",
        totalCommission: "0.00000000",
        totalSwap: "0.00000000",
        totalClosedTrades: 0,
        winningTrades: 0,
        losingTrades: 0,
        breakevenTrades: 0,
        winRate: null,
        averageWin: null,
        averageLoss: null,
        largestWin: null,
        largestLoss: null,
        profitFactor: null,
        expectancy: null,
        averageTradePnl: null,
        averageHoldingDurationSeconds: null,
        bestTradingDay: null,
        worstTradingDay: null,
      },
      direction: {
        longTrades: 0,
        shortTrades: 0,
        longPnl: "0.00000000",
        shortPnl: "0.00000000",
        longWinRate: null,
        shortWinRate: null,
      },
      daily: [],
      symbols: [],
    });
  });

  it("returns one winner using execution PnL without subtracting costs twice", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      openingCommission: "1.25",
      openingSwap: "-0.5",
      closes: [
        { type: "CLOSE", volume: "1", gross: "100", net: "94", commission: "4.75", swap: "-2" },
      ],
    });
    const result = await list(userId);
    expect(result.summary).toEqual({
      netRealizedPnl: "94.00000000",
      grossRealizedPnl: "100.00000000",
      totalCommission: "6.00000000",
      totalSwap: "-2.50000000",
      totalClosedTrades: 1,
      winningTrades: 1,
      losingTrades: 0,
      breakevenTrades: 0,
      winRate: "100.0000",
      averageWin: "94.00000000",
      averageLoss: null,
      largestWin: "94.00000000",
      largestLoss: null,
      profitFactor: null,
      expectancy: "94.00000000",
      averageTradePnl: "94.00000000",
      averageHoldingDurationSeconds: 10800,
      bestTradingDay: { date: "2026-10-01", netRealizedPnl: "94.00000000" },
      worstTradingDay: { date: "2026-10-01", netRealizedPnl: "94.00000000" },
    });
    expect(result.direction).toEqual({
      longTrades: 1,
      shortTrades: 0,
      longPnl: "94.00000000",
      shortPnl: "0.00000000",
      longWinRate: "100.0000",
      shortWinRate: null,
    });
    expect(result.daily).toEqual([
      {
        date: "2026-10-01",
        netRealizedPnl: "94.00000000",
        grossRealizedPnl: "100.00000000",
        tradeCount: 1,
        winningTrades: 1,
        losingTrades: 0,
        breakevenTrades: 0,
      },
    ]);
    expect(result.symbols).toEqual([
      {
        symbol: "XAUUSD",
        tradeCount: 1,
        winningTrades: 1,
        losingTrades: 0,
        breakevenTrades: 0,
        netRealizedPnl: "94.00000000",
        grossRealizedPnl: "100.00000000",
        winRate: "100.0000",
        averageTradePnl: "94.00000000",
        totalVolume: "1.00000000",
      },
    ]);
  });

  it("keeps average and largest loss signed negative with a zero profit factor for only losses", async () => {
    const { userId, accountId } = await owner();
    await trade(accountId, "-250", { side: "SELL" });
    expect((await list(userId)).summary).toMatchObject({
      totalClosedTrades: 1,
      winningTrades: 0,
      losingTrades: 1,
      breakevenTrades: 0,
      winRate: "0.0000",
      averageWin: null,
      largestWin: null,
      averageLoss: "-250.00000000",
      largestLoss: "-250.00000000",
      profitFactor: "0.0000",
      expectancy: "-250.00000000",
      averageTradePnl: "-250.00000000",
    });
  });

  it("classifies zero net PnL as breakeven even when gross is positive", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [{ type: "CLOSE", volume: "1", gross: "6", net: "0", commission: "5" }],
    });
    expect((await list(userId)).summary).toMatchObject({
      netRealizedPnl: "0.00000000",
      totalClosedTrades: 1,
      winningTrades: 0,
      losingTrades: 0,
      breakevenTrades: 1,
      winRate: "0.0000",
      averageWin: null,
      averageLoss: null,
      largestWin: null,
      largestLoss: null,
      profitFactor: null,
      expectancy: "0.00000000",
      averageTradePnl: "0.00000000",
    });
  });

  it("counts two partial closes and the final close as one completed trade and closing volume once", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [
        {
          type: "PARTIAL_CLOSE",
          volume: "0.4",
          gross: "400",
          net: "395.99",
          commission: "3.61",
          swap: "-0.40",
        },
        {
          type: "PARTIAL_CLOSE",
          volume: "0.3",
          gross: "600",
          net: "597.99",
          commission: "1.71",
          swap: "-0.30",
        },
        {
          type: "CLOSE",
          volume: "0.3",
          gross: "900",
          net: "896.99",
          commission: "2.71",
          swap: "-0.30",
        },
      ],
    });
    const result = await list(userId);
    expect(result.summary).toMatchObject({
      totalClosedTrades: 1,
      winningTrades: 1,
      netRealizedPnl: "1890.97000000",
      grossRealizedPnl: "1900.00000000",
      totalCommission: "9.03000000",
      totalSwap: "-1.00000000",
      averageTradePnl: "1890.97000000",
      averageHoldingDurationSeconds: 10800,
    });
    expect(result.daily[0]?.tradeCount).toBe(1);
    expect(result.symbols[0]).toMatchObject({ tradeCount: 1, totalVolume: "1.00000000" });
  });

  it.each(["CLOSE", "PARTIAL_CLOSE", "SL", "TP", "LIQUIDATION"] as const)(
    "includes %s closing evidence in realized PnL and volume",
    async (type) => {
      const { userId, accountId } = await owner();
      await seedTrade(accountId, { closes: [{ type, volume: "1", gross: "12", net: "10" }] });
      expect((await list(userId)).summary.netRealizedPnl).toBe("10.00000000");
      expect((await list(userId)).symbols[0]?.totalVolume).toBe("1.00000000");
    },
  );

  it("uses breakevens in win rate and averages per-position net PnL for expectancy", async () => {
    const { userId, accountId } = await owner();
    for (const net of ["100", "100", "100", "100", "50", "50", "-100", "-100", "-50", "0"])
      await trade(accountId, net);
    expect((await list(userId)).summary).toMatchObject({
      totalClosedTrades: 10,
      winningTrades: 6,
      losingTrades: 3,
      breakevenTrades: 1,
      netRealizedPnl: "250.00000000",
      grossRealizedPnl: "250.00000000",
      winRate: "60.0000",
      profitFactor: "2.0000",
      averageWin: "83.33333333",
      averageLoss: "-83.33333333",
      largestWin: "100.00000000",
      largestLoss: "-100.00000000",
      expectancy: "25.00000000",
      averageTradePnl: "25.00000000",
    });
  });

  it("rounds ratios to four decimals and averages to eight decimals in PostgreSQL", async () => {
    const { userId, accountId } = await owner();
    for (const net of ["10.00000001", "-3", "0"]) await trade(accountId, net);
    expect((await list(userId)).summary).toMatchObject({
      winRate: "33.3333",
      profitFactor: "3.3333",
      expectancy: "2.33333334",
      averageTradePnl: "2.33333334",
    });
  });

  it("derives long and short statistics from position side, including directional breakevens", async () => {
    const { userId, accountId } = await owner();
    await trade(accountId, "100");
    await trade(accountId, "0");
    await trade(accountId, "-40", { side: "SELL" });
    await trade(accountId, "60", { side: "SELL" });
    expect((await list(userId)).direction).toEqual({
      longTrades: 2,
      shortTrades: 2,
      longPnl: "100.00000000",
      shortPnl: "20.00000000",
      longWinRate: "50.0000",
      shortWinRate: "50.0000",
    });
  });

  it("returns null for a missing direction and averages holding duration once per position", async () => {
    const { userId, accountId } = await owner();
    await trade(accountId, "10", { side: "SELL", openedAt: "2026-10-01T10:59:58.000Z" });
    await trade(accountId, "20", { side: "SELL", openedAt: "2026-10-01T10:59:57.000Z" });
    const result = await list(userId);
    expect(result.direction).toMatchObject({
      longTrades: 0,
      longWinRate: null,
      shortTrades: 2,
      shortWinRate: "100.0000",
    });
    expect(result.summary.averageHoldingDurationSeconds).toBe(3);
  });

  it("orders symbol breakdown by count descending then canonical symbol ascending", async () => {
    const { userId, accountId } = await owner();
    await trade(accountId, "30", { symbol: "GBPUSD" });
    await trade(accountId, "-20", { symbol: "EURUSD" });
    await trade(accountId, "40", { symbol: "XAUUSD" });
    await trade(accountId, "0", { symbol: "XAUUSD" });
    const result = await list(userId);
    expect(result.symbols.map((item) => item.symbol)).toEqual(["XAUUSD", "EURUSD", "GBPUSD"]);
    expect(result.symbols[0]).toEqual({
      symbol: "XAUUSD",
      tradeCount: 2,
      winningTrades: 1,
      losingTrades: 0,
      breakevenTrades: 1,
      netRealizedPnl: "40.00000000",
      grossRealizedPnl: "40.00000000",
      winRate: "50.0000",
      averageTradePnl: "20.00000000",
      totalVolume: "2.00000000",
    });
    expect(result.symbols[1]).toMatchObject({ averageTradePnl: "-20.00000000", winRate: "0.0000" });
  });

  it("buckets by full UTC close date across midnight and returns only sparse active days", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      openedAt: "2026-09-30T23:00:00Z",
      closedAt: "2026-10-02T00:00:00Z",
      closes: [
        {
          type: "PARTIAL_CLOSE",
          volume: "0.5",
          at: "2026-10-01T23:59:59Z",
          gross: "30",
          net: "30",
        },
        { type: "CLOSE", volume: "0.5", at: "2026-10-02T00:00:00Z", gross: "40", net: "40" },
      ],
    });
    await trade(accountId, "-10", { closedAt: "2026-10-06T02:00:00+05:30" });
    // A non-UTC session timezone must not change buckets or date serialization.
    await database.client.query("SET TIME ZONE 'America/New_York'", []);
    try {
      const result = await list(userId);
      expect(result.daily).toEqual([
        {
          date: "2026-10-02",
          netRealizedPnl: "70.00000000",
          grossRealizedPnl: "70.00000000",
          tradeCount: 1,
          winningTrades: 1,
          losingTrades: 0,
          breakevenTrades: 0,
        },
        {
          date: "2026-10-05",
          netRealizedPnl: "-10.00000000",
          grossRealizedPnl: "-10.00000000",
          tradeCount: 1,
          winningTrades: 0,
          losingTrades: 1,
          breakevenTrades: 0,
        },
      ]);
      expect(result.summary.bestTradingDay).toEqual({
        date: "2026-10-02",
        netRealizedPnl: "70.00000000",
      });
      expect(result.summary.worstTradingDay).toEqual({
        date: "2026-10-05",
        netRealizedPnl: "-10.00000000",
      });
    } finally {
      await database.client.query("SET TIME ZONE 'UTC'", []);
    }
  });

  it("breaks best and worst daily net PnL ties by earliest date", async () => {
    const { userId, accountId } = await owner();
    for (const [date, net] of [
      ["04", "100"],
      ["03", "-50"],
      ["02", "100"],
      ["01", "-50"],
    ])
      await trade(accountId, net!, { closedAt: `2026-10-${date}T11:00:00Z` });
    const result = await list(userId);
    expect(result.summary.bestTradingDay).toEqual({
      date: "2026-10-02",
      netRealizedPnl: "100.00000000",
    });
    expect(result.summary.worstTradingDay).toEqual({
      date: "2026-10-01",
      netRealizedPnl: "-50.00000000",
    });
  });

  it.each(["from", "to"] as const)(
    "filters inclusively by %s close time with an ISO offset",
    async (bound) => {
      const { userId, accountId } = await owner();
      await trade(accountId, "10", { closedAt: "2026-10-01T10:00:00Z" });
      await trade(accountId, "20");
      await trade(accountId, "40", { closedAt: "2026-10-01T12:00:00Z" });
      const result = await list(userId, { [bound]: "2026-10-01T16:30:00+05:30" });
      expect(result.summary.totalClosedTrades).toBe(2);
      expect(result.summary.netRealizedPnl).toBe(bound === "from" ? "60.00000000" : "30.00000000");
    },
  );

  it("combines symbol and date filters on closedAt, including sub-millisecond bounds", async () => {
    const { userId, accountId } = await owner();
    await trade(accountId, "10", { symbol: "EURUSD", closedAt: "2026-10-01T11:00:00.000001Z" });
    await trade(accountId, "20", { symbol: "EURUSD", closedAt: "2026-10-01T11:00:00.000002Z" });
    await trade(accountId, "40", { closedAt: "2026-10-01T11:00:00.000001Z" });
    const result = await list(userId, {
      symbol: "EURUSD",
      from: "2026-10-01T11:00:00.000001Z",
      to: "2026-10-01T16:30:00.000001+05:30",
    });
    expect(result.summary.netRealizedPnl).toBe("10.00000000");
    expect(result.symbols).toHaveLength(1);
    expect(result.symbols[0]?.symbol).toBe("EURUSD");
    expect((await list(userId, { symbol: "GBPUSD" })).summary.totalClosedTrades).toBe(0);
  });

  it("resolves public ownership before analytics and isolates other owned accounts and mismatched executions", async () => {
    const { userId, accountId } = await owner();
    const foreignUser = await seedUser("foreign");
    const foreign = await seedAccount(foreignUser, "PF-FOREIGN");
    const otherOwned = await seedAccount(userId, "PF-OTHER-OWNED");
    const ownTrade = await trade(accountId, "10");
    await trade(foreign, "999");
    await trade(otherOwned, "888");
    await seedExecution(
      foreign,
      ownTrade.tradeId,
      "XAUUSD",
      "SELL",
      "CLOSE",
      "1",
      "2300",
      CLOSED_AT,
      "999",
      "999",
      "999",
      "999",
    );
    const query = vi.fn(async (text: string, parameters: readonly unknown[]) =>
      database.client.query(text, parameters),
    );
    const measured = new TradingService(
      { database: { query } } as unknown as RuntimeClients,
      {} as EngineTradingClient,
    );
    for (const publicId of ["PF-FOREIGN", "PF-MISSING", accountId]) {
      query.mockClear();
      await expect(measured.getAnalytics(userId, publicId, {})).rejects.toBeInstanceOf(
        TradingAccountNotFoundError,
      );
      await expect(measured.getAnalytics(userId, publicId, {})).rejects.toMatchObject({
        code: "TRADING_ACCOUNT_NOT_FOUND",
      });
      expect(query.mock.calls.every(([sql]) => !sql.includes("WITH scoped_positions"))).toBe(true);
    }
    const result = await list(userId);
    expect(result.summary).toMatchObject({
      totalClosedTrades: 1,
      netRealizedPnl: "10.00000000",
      totalCommission: "1.00000000",
      totalSwap: "0.00000000",
    });
    const json = JSON.stringify(result);
    for (const privateValue of [
      accountId,
      foreign,
      otherOwned,
      ownTrade.tradeId,
      "tradingAccountId",
      "positionId",
      "providerReference",
      "private-provider-reference",
      "ruleSnapshot",
      "consistency",
    ])
      expect(json).not.toContain(privateValue);
  });

  it.each(["ACTIVE", "LOCKED", "BREACH_PROCESSING", "FAILED", "CLOSED", "ARCHIVED"])(
    "keeps analytics readable on owned %s accounts",
    async (status) => {
      const { userId, accountId } = await owner(status);
      await trade(accountId, "10");
      expect((await list(userId)).summary.totalClosedTrades).toBe(1);
    },
  );

  it.each(["CHALLENGE", "FUNDED", "COMPETITION"])(
    "supports %s accounts through the existing ownership path",
    async (purpose) => {
      const { userId, accountId } = await owner("ACTIVE", purpose);
      await trade(accountId, "10");
      expect((await list(userId)).summary.netRealizedPnl).toBe("10.00000000");
    },
  );

  it("preserves large NUMERIC sums beyond storage precision and classifies one-unit fractional differences exactly", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [
        {
          type: "PARTIAL_CLOSE",
          volume: "0.4",
          gross: "9999999999999999.12345678",
          net: "9999999999999999.12345678",
          commission: "0.00000001",
          swap: "-0.00000001",
        },
        {
          type: "CLOSE",
          volume: "0.6",
          gross: "9999999999999999.12345678",
          net: "9999999999999999.12345678",
          commission: "0.00000002",
          swap: "-0.00000002",
        },
      ],
    });
    let result = await list(userId);
    expect(result.summary).toMatchObject({
      netRealizedPnl: "19999999999999998.24691356",
      grossRealizedPnl: "19999999999999998.24691356",
      totalCommission: "1.00000003",
      totalSwap: "-0.00000003",
      averageTradePnl: "19999999999999998.24691356",
    });
    expect(result.daily[0]?.netRealizedPnl).toBe("19999999999999998.24691356");
    expect(result.symbols[0]?.netRealizedPnl).toBe("19999999999999998.24691356");
    await seedTrade(accountId, {
      closes: [
        { type: "PARTIAL_CLOSE", volume: "0.4", net: "9999999999999999.12345679" },
        { type: "CLOSE", volume: "0.6", net: "-9999999999999999.12345678" },
      ],
    });
    await trade(accountId, "-0.00000001");
    result = await list(userId);
    expect(result.summary).toMatchObject({
      winningTrades: 2,
      losingTrades: 1,
      breakevenTrades: 0,
      largestLoss: "-0.00000001",
      averageWin: "9999999999999999.12345679",
      profitFactor: "1999999999999999824691357.0000",
    });
    for (const [key, value] of Object.entries(result.summary)) {
      if (
        value !== null &&
        ![
          "totalClosedTrades",
          "winningTrades",
          "losingTrades",
          "breakevenTrades",
          "averageHoldingDurationSeconds",
          "bestTradingDay",
          "worstTradingDay",
        ].includes(key)
      )
        expect(typeof value).toBe("string");
    }
  });

  it("returns null for fully absent legacy gross PnL in summary, daily and symbols", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [{ type: "CLOSE", volume: "1", gross: null, net: "10" }],
    });
    const result = await list(userId);
    expect(result.summary.netRealizedPnl).toBe("10.00000000");
    expect(result.summary.grossRealizedPnl).toBeNull();
    expect(result.daily[0]?.grossRealizedPnl).toBeNull();
    expect(result.symbols[0]?.grossRealizedPnl).toBeNull();
  });

  it("keeps mixed incomplete gross evidence unavailable only in affected aggregates", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [
        { type: "PARTIAL_CLOSE", volume: "0.4", gross: null, net: "10" },
        { type: "CLOSE", volume: "0.6", gross: "20", net: "20" },
      ],
    });
    await trade(accountId, "40", { symbol: "EURUSD", closedAt: "2026-10-02T11:00:00Z" });
    const result = await list(userId);
    expect(result.summary.grossRealizedPnl).toBeNull();
    expect(result.daily.map((day) => day.grossRealizedPnl)).toEqual([null, "40.00000000"]);
    expect(result.symbols.map((symbol) => symbol.grossRealizedPnl)).toEqual(["40.00000000", null]);
  });

  it.each(["OPEN", "CLOSING"] as const)(
    "excludes %s positions even with realized partial-close executions",
    async (status) => {
      const { userId, accountId } = await owner();
      await seedTrade(accountId, {
        status,
        closes: [{ type: "PARTIAL_CLOSE", volume: "0.4", net: "999" }],
      });
      const result = await list(userId);
      expect(result.summary.totalClosedTrades).toBe(0);
      expect(result.summary.netRealizedPnl).toBe("0.00000000");
      expect(result.daily).toEqual([]);
      expect(result.symbols).toEqual([]);
    },
  );

  it("excludes PENDING_TRIGGER entirely and ignores OPEN PnL while retaining OPEN costs", async () => {
    const { userId, accountId } = await owner();
    const seeded = await seedTrade(accountId);
    await seedExecution(
      accountId,
      seeded.tradeId,
      "XAUUSD",
      "BUY",
      "PENDING_TRIGGER",
      "9",
      "1",
      OPENED_AT,
      "999",
      "999",
      "999",
      "999",
    );
    await database.client.query(
      "UPDATE trade_executions SET gross_realized_pnl=999, net_realized_pnl=999 WHERE id=$1",
      [seeded.executionIds[0]],
    );
    const result = await list(userId);
    expect(result.summary).toMatchObject({
      netRealizedPnl: "94.00000000",
      grossRealizedPnl: "100.00000000",
      totalCommission: "6.00000000",
      totalSwap: "0.00000000",
      totalClosedTrades: 1,
    });
    expect(result.symbols[0]?.totalVolume).toBe("1.00000000");
  });

  it("fails closed on missing or incomplete net execution evidence", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [
        { type: "PARTIAL_CLOSE", volume: "0.4", net: null },
        { type: "CLOSE", volume: "0.6", net: "10" },
      ],
    });
    await expect(list(userId)).rejects.toThrow("Invalid trader analytics execution evidence");
    await database.client.query("DELETE FROM trade_executions WHERE trading_account_id=$1", [
      accountId,
    ]);
    await expect(list(userId)).rejects.toThrow("Invalid trader analytics execution evidence");
  });

  it("uses one analytics roundtrip after ownership and existing indexes with 5,100 positions and 10,200 fills", async () => {
    const { userId, accountId } = await owner();
    const foreign = await seedAccount(await seedUser("plan-foreign"), "PF-FOREIGN");
    for (const [scope, size] of [
      [accountId, 100],
      [foreign, 5000],
    ] as const) {
      await database.client.query(
        `
        INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,closed_at,status)
        SELECT md5($1::text || '-analytics-plan-' || g)::uuid,$2::uuid,'XAUUSD','BUY',1,0,2300,$3::timestamptz,$4::timestamptz,'CLOSED'
        FROM generate_series(1,$5::integer) g`,
        [scope, scope, OPENED_AT, CLOSED_AT, size],
      );
    }
    await database.client.query(
      `
      INSERT INTO trade_executions (id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,commission,gross_realized_pnl,net_realized_pnl,executed_at,created_at)
      SELECT md5(p.id::text || kind)::uuid,p.trading_account_id,p.id,kind,p.symbol,
             CASE WHEN kind='OPEN' THEN 'BUY' ELSE 'SELL' END,1,2300,1,
             CASE WHEN kind='OPEN' THEN NULL ELSE 2 END,CASE WHEN kind='OPEN' THEN NULL ELSE 1 END,
             $1::timestamptz,$1::timestamptz
      FROM positions p CROSS JOIN (VALUES ('OPEN'),('CLOSE')) types(kind)`,
      [CLOSED_AT],
    );
    await database.client.query("ANALYZE positions", []);
    await database.client.query("ANALYZE trade_executions", []);
    const plan = await database.client.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${TRADER_ANALYTICS_SQL}`,
      traderAnalyticsParameters(accountId, {}),
    );
    const serializedPlan = JSON.stringify(plan.rows);
    expect(serializedPlan).toContain("positions_account_status_idx");
    expect(serializedPlan).toContain("trade_executions_position_executed_idx");
    const times = serializedPlan.match(/"(?:Planning|Execution) Time":\s*[\d.]+/g);
    console.info(
      "Trader analytics EXPLAIN ANALYZE: 5,100 positions; 10,200 executions;",
      times?.join("; "),
    );
    const query = vi.fn(async (sql: string, parameters: readonly unknown[]) =>
      database.client.query(sql, parameters),
    );
    const measured = new TradingService(
      { database: { query } } as unknown as RuntimeClients,
      {} as EngineTradingClient,
    );
    const result = await measured.getAnalytics(userId, "PF-OWNER", {});
    expect(result.summary).toMatchObject({
      totalClosedTrades: 100,
      netRealizedPnl: "100.00000000",
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]).toEqual([TRADER_ANALYTICS_SQL, [accountId, null, null, null]]);
    query.mockClear();
    await readTraderAnalytics({ query } as unknown as typeof database.client, accountId, {});
    expect(query).toHaveBeenCalledTimes(1);
  }, 60_000);
});
