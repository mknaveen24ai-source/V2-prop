import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type {
  TraderOrderSide,
  TraderTradeExecutionType,
  TraderTradeHistoryQuery,
} from "@propfirm/contracts/trading";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { decimalFromString } from "@propfirm/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { EngineTradingClient } from "../infrastructure/engine-trading.client.js";
import {
  TRADE_HISTORY_SQL,
  tradeHistoryParameters,
} from "../infrastructure/trade-history-read.persistence.js";
import { tradeHistoryQuerySchema } from "../presentation/trading.schemas.js";
import { TradingAccountNotFoundError, TradingService } from "./trading.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const OPENED_AT = "2026-10-01T08:00:00.000Z";
const CLOSED_AT = "2026-10-01T11:00:00.000Z";
const QUERY = { limit: 25, offset: 0 } as const;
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
describe("completed trader trade history (PostgreSQL)", () => {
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
        OPENED_AT,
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
        OPENED_AT,
        null,
        null,
        "1",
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
  async function list(userId: string, query: Partial<TraderTradeHistoryQuery> = {}) {
    return service.listTradeHistory(userId, "PF-OWNER", { ...QUERY, ...query });
  }

  it("returns one closed position with trader-safe immutable fills and exact strings", async () => {
    const { userId, accountId } = await owner();
    const seeded = await seedTrade(accountId);
    const response = await list(userId);
    expect(response.pagination).toEqual({ limit: 25, offset: 0, hasMore: false });
    expect(response.trades).toHaveLength(1);
    const trade = response.trades[0]!;
    expect(trade).toMatchObject({
      tradeId: seeded.tradeId,
      initialVolume: "1.00000000",
      closedVolume: "1.00000000",
      entryPrice: "2300.12000000",
      grossRealizedPnl: "100.00000000",
      netRealizedPnl: "94.00000000",
      commission: "6.00000000",
      swap: "0.00000000",
      openedAt: OPENED_AT,
      closedAt: CLOSED_AT,
      closeReason: "MANUAL",
      executionCount: 2,
    });
    expect(trade.executions.map((fill) => fill.id)).toEqual(seeded.executionIds);
    expect(trade.executions[0]).toMatchObject({
      executionType: "OPEN",
      grossRealizedPnl: null,
      netRealizedPnl: null,
    });
    for (const field of [
      "initialVolume",
      "closedVolume",
      "entryPrice",
      "averageExitPrice",
      "grossRealizedPnl",
      "netRealizedPnl",
      "commission",
      "swap",
    ] as const)
      expect(typeof trade[field]).toBe("string");
    for (const fill of trade.executions)
      for (const field of ["volume", "executionPrice", "commission", "swap"] as const)
        expect(typeof fill[field]).toBe("string");
    const json = JSON.stringify(response);
    for (const privateField of [
      "tradingAccountId",
      "positionId",
      "providerReference",
      "private-provider-reference",
      "ruleSnapshotVersion",
      "idempotency",
      accountId,
    ])
      expect(json).not.toContain(privateField);
  });

  it("isolates other traders, other owned accounts, and mismatched account execution evidence", async () => {
    const { userId, accountId } = await owner();
    const otherUser = await seedUser("other");
    const foreign = await seedAccount(otherUser, "PF-FOREIGN");
    const otherOwned = await seedAccount(userId, "PF-OTHER-OWNED");
    const ownTrade = await seedTrade(accountId);
    await seedTrade(foreign);
    await seedTrade(otherOwned);
    const leakedId = await seedExecution(
      foreign,
      ownTrade.tradeId,
      "XAUUSD",
      "SELL",
      "CLOSE",
      "1",
      "2400",
      CLOSED_AT,
      "999",
      "999",
    );
    expect((await list(userId)).trades.map((trade) => trade.tradeId)).toEqual([ownTrade.tradeId]);
    expect(JSON.stringify(await list(userId))).not.toContain(leakedId);
    await expect(service.listTradeHistory(userId, "PF-FOREIGN", QUERY)).rejects.toBeInstanceOf(
      TradingAccountNotFoundError,
    );
    await expect(service.listTradeHistory(userId, "PF-MISSING", QUERY)).rejects.toMatchObject({
      code: "TRADING_ACCOUNT_NOT_FOUND",
    });
    await expect(service.listTradeHistory(userId, accountId, QUERY)).rejects.toMatchObject({
      code: "TRADING_ACCOUNT_NOT_FOUND",
    });
  });

  it.each(["FAILED", "LOCKED", "CLOSED", "ARCHIVED", "BREACH_PROCESSING", "PENDING"])(
    "keeps history readable for owned %s accounts",
    async (status) => {
      const { userId, accountId } = await owner(status);
      await seedTrade(accountId);
      expect((await list(userId)).trades).toHaveLength(1);
    },
  );
  it.each(["CHALLENGE", "FUNDED", "COMPETITION"])(
    "uses the same ownership path for %s accounts",
    async (purpose) => {
      const { userId, accountId } = await owner("ACTIVE", purpose);
      await seedTrade(accountId);
      expect((await list(userId)).trades).toHaveLength(1);
    },
  );

  it("excludes OPEN and CLOSING positions even after a partial close", async () => {
    const { userId, accountId } = await owner();
    for (const status of ["OPEN", "CLOSING"] as const)
      await seedTrade(accountId, { status, closes: [{ type: "PARTIAL_CLOSE", volume: "0.4" }] });
    expect((await list(userId)).trades).toEqual([]);
  });
  it("returns newest first with position ID descending for equal close times", async () => {
    const { userId, accountId } = await owner();
    const old = await seedTrade(accountId, { closedAt: "2026-10-01T09:00:00.000Z" });
    const small = await seedTrade(accountId, { id: "10000000-0000-4000-8000-000000000001" });
    const large = await seedTrade(accountId, { id: "10000000-0000-4000-8000-000000000002" });
    expect((await list(userId)).trades.map((trade) => trade.tradeId)).toEqual([
      large.tradeId,
      small.tradeId,
      old.tradeId,
    ]);
  });
  it("fetches a bounded look-ahead row and paginates without duplicating trades", async () => {
    const { userId, accountId } = await owner();
    for (let index = 1; index <= 3; index += 1)
      await seedTrade(accountId, { closedAt: `2026-10-0${index}T11:00:00.000Z` });
    const first = await list(userId, { limit: 2 });
    const second = await list(userId, { limit: 2, offset: 2 });
    expect(first.trades).toHaveLength(2);
    expect(first.pagination.hasMore).toBe(true);
    expect(second.trades).toHaveLength(1);
    expect(second.pagination).toEqual({ limit: 2, offset: 2, hasMore: false });
    expect(new Set([...first.trades, ...second.trades].map((trade) => trade.tradeId)).size).toBe(3);
    expect((await list(userId, { offset: 100_000 })).trades).toEqual([]);
  });
  it("filters by canonical symbol", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId);
    const fx = await seedTrade(accountId, { symbol: "EURUSD", entryPrice: "1.12345678" });
    expect((await list(userId, { symbol: "EURUSD" })).trades.map((trade) => trade.tradeId)).toEqual(
      [fx.tradeId],
    );
  });
  it("filters by BUY or SELL position side, independently of the opposite closing fill side", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId);
    const sell = await seedTrade(accountId, { side: "SELL" });
    const response = await list(userId, { side: "SELL" });
    expect(response.trades.map((trade) => trade.tradeId)).toEqual([sell.tradeId]);
    expect(response.trades[0]!.executions[1]!.side).toBe("BUY");
  });
  it.each(["from", "to"] as const)(
    "filters inclusively by %s close time with a timezone offset",
    async (field) => {
      const { userId, accountId } = await owner();
      const early = await seedTrade(accountId, { closedAt: "2026-10-01T10:00:00.000Z" });
      const equal = await seedTrade(accountId);
      const late = await seedTrade(accountId, { closedAt: "2026-10-01T12:00:00.000Z" });
      const trades = (await list(userId, { [field]: "2026-10-01T13:30:00+02:30" })).trades.map(
        (trade) => trade.tradeId,
      );
      expect(trades).toEqual(
        field === "from" ? [late.tradeId, equal.tradeId] : [equal.tradeId, early.tradeId],
      );
    },
  );
  it("combines all filters using closedAt rather than openedAt", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId);
    const matching = await seedTrade(accountId, { side: "SELL" });
    expect(
      (
        await list(userId, { symbol: "XAUUSD", side: "SELL", from: CLOSED_AT, to: CLOSED_AT })
      ).trades.map((trade) => trade.tradeId),
    ).toEqual([matching.tradeId]);
  });
  it.each([
    { from: "2026-10-01" },
    { from: "2026-10-01T11:00:00" },
    { to: "invalid" },
    { from: "2026-02-30T11:00:00Z" },
    { from: "2026-10-02T11:00:00Z", to: CLOSED_AT },
    { from: "2026-10-01T16:30:01+05:30", to: CLOSED_AT },
    { from: "2026-10-01T11:00:00.000002Z", to: "2026-10-01T11:00:00.000001Z" },
    { from: "2026-10-01T16:30:00.000002+05:30", to: "2026-10-01T11:00:00.000001Z" },
  ])("rejects invalid or inverted date input %j", (query) => {
    expect(tradeHistoryQuerySchema.safeParse(query).success).toBe(false);
  });
  it.each([
    { from: "2026-10-01T11:00:00.000001Z", to: "2026-10-01T11:00:00.000002Z" },
    { from: "2026-10-01T16:30:00.000001+05:30", to: "2026-10-01T11:00:00.0000010Z" },
  ])("preserves valid sub-millisecond date bounds %j", (query) => {
    expect(tradeHistoryQuerySchema.parse(query)).toMatchObject(query);
  });

  it("reconstructs two partial closes plus the final manual close as one trade and four executions", async () => {
    const { userId, accountId } = await owner();
    const seeded = await seedTrade(accountId, {
      closes: [
        {
          type: "PARTIAL_CLOSE",
          volume: "0.4",
          price: "2310.12",
          gross: "400",
          net: "395.99",
          commission: "3.61",
        },
        {
          type: "PARTIAL_CLOSE",
          volume: "0.3",
          price: "2320.12",
          gross: "600",
          net: "597.99",
          commission: "1.71",
        },
        {
          type: "CLOSE",
          volume: "0.3",
          price: "2330.12",
          gross: "900",
          net: "896.99",
          commission: "2.71",
        },
      ],
    });
    const response = await list(userId);
    expect(response.trades).toHaveLength(1);
    const trade = response.trades[0]!;
    expect(trade).toMatchObject({
      initialVolume: "1.00000000",
      closedVolume: "1.00000000",
      grossRealizedPnl: "1900.00000000",
      netRealizedPnl: "1890.97000000",
      commission: "9.03000000",
      swap: "0.00000000",
      executionCount: 4,
      closeReason: "MANUAL",
    });
    expect(decimalFromString(trade.averageExitPrice!).equals("2319.12")).toBe(true);
    expect(trade.executions.map((fill) => fill.id)).toEqual(seeded.executionIds);
    expect(trade.executions.map((fill) => fill.executionType)).toEqual([
      "OPEN",
      "PARTIAL_CLOSE",
      "PARTIAL_CLOSE",
      "CLOSE",
    ]);
  });
  it.each([
    ["TP", "TAKE_PROFIT"],
    ["SL", "STOP_LOSS"],
    ["LIQUIDATION", "BREACH_LIQUIDATION"],
  ] as const)("derives %s as %s after a partial close", async (type, reason) => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [
        { type: "PARTIAL_CLOSE", volume: "0.4" },
        { type, volume: "0.6" },
      ],
    });
    expect((await list(userId)).trades[0]).toMatchObject({
      closeReason: reason,
      executionCount: 3,
      closedVolume: "1.00000000",
    });
  });
  it.each([
    "MANUAL",
    "STOP_LOSS",
    "TAKE_PROFIT",
    "BREACH_LIQUIDATION",
    "NEWS_WINDOW",
    "COMPETITION_END",
  ] as const)(
    "prefers immutable final business reason %s across partial closes",
    async (reason) => {
      const { userId, accountId } = await owner();
      await seedTrade(accountId, {
        closes: [
          { type: "PARTIAL_CLOSE", volume: "0.4" },
          { type: "CLOSE", volume: "0.6" },
        ],
      });
      await database.client.query(
        "UPDATE trade_executions SET close_reason=$2 WHERE trading_account_id=$1 AND execution_type='PARTIAL_CLOSE'",
        [accountId, "NEWS_WINDOW"],
      );
      await database.client.query(
        "UPDATE trade_executions SET close_reason=$2 WHERE trading_account_id=$1 AND execution_type='CLOSE'",
        [accountId, reason],
      );
      const result = await list(userId);
      expect(result.trades).toHaveLength(1);
      expect(result.trades[0]).toMatchObject({
        closeReason: reason,
        executionCount: 3,
        closedVolume: "1.00000000",
      });
    },
  );
  it("orders executions and final reasons by executedAt and deterministic execution IDs", async () => {
    const { userId, accountId } = await owner();
    const low = "20000000-0000-4000-8000-000000000001";
    const high = "20000000-0000-4000-8000-000000000002";
    await seedTrade(accountId, {
      closes: [
        { type: "TP", volume: "0.6", id: high, at: CLOSED_AT },
        { type: "CLOSE", volume: "0.4", id: low, at: CLOSED_AT },
      ],
    });
    const trade = (await list(userId)).trades[0]!;
    expect(trade.executions.slice(1).map((fill) => fill.id)).toEqual([low, high]);
    expect(trade.closeReason).toBe("TAKE_PROFIT");
  });
  it("preserves fully liquidated trades and their public fill details", async () => {
    const { userId, accountId } = await owner("FAILED");
    await seedTrade(accountId, {
      closes: [{ type: "LIQUIDATION", volume: "1", gross: "-500", net: "-506" }],
    });
    const trade = (await list(userId)).trades[0]!;
    expect(trade.closeReason).toBe("BREACH_LIQUIDATION");
    expect(trade.executions[1]!.executionType).toBe("LIQUIDATION");
  });
  it("returns empty history with pagination", async () => {
    const { userId } = await owner();
    expect(await list(userId)).toEqual({
      trades: [],
      pagination: { limit: 25, offset: 0, hasMore: false },
    });
  });
  it("retains numeric(24,8) precision through JSON and aggregate sums exceeding the column precision", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      entryPrice: "9999999999999999.12345678",
      closes: [
        {
          type: "PARTIAL_CLOSE",
          volume: "0.4",
          price: "9999999999999999.12345678",
          gross: "9999999999999999.12345678",
          net: "9999999999999999.12345678",
          commission: "0.00000001",
          swap: "-0.00000001",
        },
        {
          type: "CLOSE",
          volume: "0.6",
          price: "9999999999999999.12345679",
          gross: "9999999999999999.12345678",
          net: "9999999999999999.12345678",
          commission: "0.00000002",
          swap: "-0.00000002",
        },
      ],
    });
    const trade = (await list(userId)).trades[0]!;
    expect(trade.netRealizedPnl).toBe("19999999999999998.24691356");
    expect(trade.grossRealizedPnl).toBe("19999999999999998.24691356");
    expect(trade.commission).toBe("1.00000003");
    expect(trade.swap).toBe("-0.00000003");
    expect(trade.executions[1]).toMatchObject({
      volume: "0.40000000",
      executionPrice: "9999999999999999.12345678",
      grossRealizedPnl: "9999999999999999.12345678",
      netRealizedPnl: "9999999999999999.12345678",
      commission: "0.00000001",
      swap: "-0.00000001",
    });
    expect(decimalFromString(trade.averageExitPrice!).equals("9999999999999999.123456786")).toBe(
      true,
    );
  });
  it("excludes PENDING_TRIGGER from details, volume, costs, and realized PnL", async () => {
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
    const trade = (await list(userId)).trades[0]!;
    expect(trade.executionCount).toBe(2);
    expect(trade.closedVolume).toBe("1.00000000");
    expect(trade.netRealizedPnl).toBe("94.00000000");
    expect(trade.commission).toBe("6.00000000");
    expect(trade.swap).toBe("0.00000000");
  });
  it("ignores malformed OPEN PnL rather than counting it as realized profit", async () => {
    const { userId, accountId } = await owner();
    const seeded = await seedTrade(accountId);
    await database.client.query(
      `UPDATE trade_executions SET gross_realized_pnl=999, net_realized_pnl=999 WHERE id=$1`,
      [seeded.executionIds[0]],
    );
    const trade = (await list(userId)).trades[0]!;
    expect(trade.netRealizedPnl).toBe("94.00000000");
    expect(trade.executions[0]!.netRealizedPnl).toBeNull();
  });
  it("keeps incomplete legacy PnL and missing exit evidence unavailable", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId, {
      closes: [
        { type: "PARTIAL_CLOSE", volume: "0.4", gross: null, net: null },
        { type: "CLOSE", volume: "0.6" },
      ],
    });
    const trade = (await list(userId)).trades[0]!;
    expect(trade.netRealizedPnl).toBeNull();
    expect(trade.grossRealizedPnl).toBeNull();
    await database.client.query(`DELETE FROM trade_executions WHERE trading_account_id=$1`, [
      accountId,
    ]);
    expect((await list(userId)).trades[0]).toMatchObject({
      executions: [],
      executionCount: 0,
      closedVolume: null,
      averageExitPrice: null,
      netRealizedPnl: null,
      commission: null,
      swap: null,
      closeReason: null,
    });
  });
  it("does not synthesize a scale-in entry from malformed multiple OPEN fills", async () => {
    const { userId, accountId } = await owner();
    const seeded = await seedTrade(accountId);
    await seedExecution(accountId, seeded.tradeId, "XAUUSD", "BUY", "OPEN", "1", "9999", OPENED_AT);
    expect((await list(userId)).trades[0]).toMatchObject({
      entryPrice: "2300.12000000",
      initialVolume: "1.00000000",
      closedVolume: "1.00000000",
      netRealizedPnl: "94.00000000",
      executionCount: 3,
    });
  });
  it("uses existing position/execution indexes and two fixed read queries rather than N+1", async () => {
    const { userId, accountId } = await owner();
    await seedTrade(accountId);
    const foreignUser = await seedUser("foreign");
    const foreignAccount = await seedAccount(foreignUser, "PF-FOREIGN");
    await database.client.query(
      `INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,closed_at,status)
      SELECT md5('history-plan-position-' || g)::uuid,$1,'XAUUSD','BUY',1,0,2300,$2::timestamptz,$3::timestamptz,'CLOSED' FROM generate_series(1,5000) g`,
      [foreignAccount, OPENED_AT, CLOSED_AT],
    );
    await database.client.query(
      `INSERT INTO trade_executions (id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,gross_realized_pnl,net_realized_pnl,executed_at,created_at)
      SELECT md5(p.id::text || kind)::uuid,p.trading_account_id,p.id,kind,p.symbol,CASE WHEN kind='OPEN' THEN 'BUY' ELSE 'SELL' END,1,2300,
      CASE WHEN kind='OPEN' THEN NULL ELSE 1 END,CASE WHEN kind='OPEN' THEN NULL ELSE 1 END,$2::timestamptz,$2::timestamptz
      FROM positions p CROSS JOIN (VALUES ('OPEN'),('CLOSE')) types(kind) WHERE p.trading_account_id=$1`,
      [foreignAccount, CLOSED_AT],
    );
    await database.client.query("ANALYZE positions", []);
    await database.client.query("ANALYZE trade_executions", []);
    const plan = await database.client.query(
      `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${TRADE_HISTORY_SQL}`,
      tradeHistoryParameters(accountId, { limit: 100, offset: 0 }),
    );
    const serializedPlan = JSON.stringify(plan.rows);
    expect(serializedPlan).toContain("positions_account_status_idx");
    expect(serializedPlan).toContain("trade_executions_position_executed_idx");
    const query = vi.fn(async (text: string, parameters: readonly unknown[]) =>
      database.client.query(text, parameters),
    );
    const measured = new TradingService(
      { database: { query } } as unknown as RuntimeClients,
      {} as EngineTradingClient,
    );
    await measured.listTradeHistory(userId, "PF-OWNER", { limit: 100, offset: 0 });
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]?.[1]).toEqual([accountId, null, null, null, null, 101, 0]);
  }, 30_000);
});
