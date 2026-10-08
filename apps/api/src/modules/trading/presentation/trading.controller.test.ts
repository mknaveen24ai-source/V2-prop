import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { TRADER_TRADING_API, type TraderAnalytics } from "@propfirm/contracts/trading";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiErrorFilter } from "../../../platform/http/api-error.filter.js";
import {
  modifyProtectionSchema,
  tradeHistoryQuerySchema,
  traderAnalyticsQuerySchema,
} from "./trading.schemas.js";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { EngineTradingClient } from "../infrastructure/engine-trading.client.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { TradingAccountNotFoundError, TradingService } from "../application/trading.service.js";
import { TradingController } from "./trading.controller.js";

Object.assign(process.env, {
  APP_ENV: "test",
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5433/test",
  REDIS_URL: "redis://127.0.0.1:6380",
});

const CSRF = "csrf-token-with-at-least-thirty-two-characters";
const REQUEST = Object.freeze({
  headers: Object.freeze({
    cookie: `pf_trader_access=access-jwt; pf_csrf=${CSRF}`,
    origin: "http://localhost:3000",
    "x-csrf-token": CSRF,
  }),
  requestId: "request-1",
});

function harness() {
  const trading = {
    modifyProtection: vi.fn().mockResolvedValue({ positionId: "position-1" }),
    listAccounts: vi.fn(),
    listSymbols: vi.fn(),
    snapshot: vi.fn(),
    place: vi.fn().mockResolvedValue({ id: "order-1", status: "ACCEPTED" }),
    listOrders: vi.fn(),
    cancel: vi.fn(),
    listPositions: vi.fn(),
    listTradeHistory: vi.fn(),
    getAnalytics: vi.fn(),
  };
  const auth = {
    authenticate: vi.fn().mockResolvedValue({ subjectId: "user-1" }),
  };
  return {
    controller: new TradingController(
      trading as unknown as TradingService,
      auth as unknown as TraderAuthService,
    ),
    trading,
    auth,
  };
}

describe("TradingController", () => {
  it("protects modification with authentication, CSRF, command key and strict schema", async () => {
    const test = harness();
    await test.controller.modifyProtection(
      "PF-1",
      "position-1",
      { stopLoss: null },
      "modify-1",
      REQUEST,
    );
    expect(test.trading.modifyProtection).toHaveBeenCalledWith(
      "user-1",
      "PF-1",
      "position-1",
      "modify-1",
      { stopLoss: null },
    );
    await expect(
      test.controller.modifyProtection(
        "PF-1",
        "position-1",
        { takeProfit: "1.2" },
        undefined,
        REQUEST,
      ),
    ).rejects.toThrow("IDEMPOTENCY_KEY_REQUIRED");
    const missing = harness();
    await expect(
      missing.controller.modifyProtection("PF-1", "position-1", { stopLoss: null }, "key", {
        headers: { cookie: "pf_trader_access=access-jwt" },
      }),
    ).rejects.toBeDefined();
    expect(missing.trading.modifyProtection).not.toHaveBeenCalled();
    for (const input of [
      {},
      { stopLoss: 1.1 },
      { stopLoss: "1e0" },
      { stopLoss: "1.1", accountId: "foreign" },
    ])
      expect(modifyProtectionSchema.safeParse(input).success).toBe(false);
  });

  it("GET /trading/symbols exposes shared precision in the authenticated catalog envelope", async () => {
    const service = new TradingService({} as RuntimeClients, {} as EngineTradingClient);
    const auth = { authenticate: vi.fn().mockResolvedValue({ subjectId: "user-1" }) };
    const controller = new TradingController(service, auth as unknown as TraderAuthService);
    const result = await controller.symbols(REQUEST);
    expect(auth.authenticate).toHaveBeenCalledWith("access-jwt");
    expect(result.meta).toEqual({ requestId: "request-1" });
    const data = result.data as readonly Record<string, unknown>[];
    expect(data).toHaveLength(30);
    for (const [symbol, assetClass, digits, tickSize] of [
      ["EURUSD", "FOREX", 5, "0.00001"],
      ["USDJPY", "FOREX", 3, "0.001"],
      ["XAUUSD", "METAL", 2, "0.01"],
      ["US30", "INDEX", 1, "0.1"],
      ["JP225", "INDEX", 0, "1"],
    ] as const) {
      expect(data.find((entry) => entry["symbol"] === symbol)).toEqual({
        symbol,
        assetClass,
        enabled: true,
        orderTypes: ["MARKET", "LIMIT", "STOP"],
        digits,
        tickSize,
      });
    }
  });

  it("rejects an unauthenticated order submission", async () => {
    const test = harness();
    const request = {
      ...REQUEST,
      headers: { ...REQUEST.headers, cookie: `pf_csrf=${CSRF}` },
    };

    await expect(
      test.controller.place(
        "PF-1",
        { orderType: "MARKET", side: "BUY", symbol: "EURUSD", requestedVolume: "1" },
        "retry-1",
        request,
      ),
    ).rejects.toThrow("AUTHENTICATION_REQUIRED");
    expect(test.trading.place).not.toHaveBeenCalled();
  });

  it("forwards the authenticated subject, public account, decimal strings, and idempotency key", async () => {
    const test = harness();
    const input = {
      orderType: "LIMIT" as const,
      side: "SELL" as const,
      symbol: "GBPUSD" as const,
      requestedVolume: "2.50000000",
      requestedPrice: "1.25000000",
    };

    await test.controller.place("PF-1", input, "retry-key-1", REQUEST);
    await test.controller.place("PF-1", input, "retry-key-1", REQUEST);

    expect(test.trading.place).toHaveBeenCalledTimes(2);
    expect(test.trading.place).toHaveBeenNthCalledWith(1, {
      userId: "user-1",
      publicAccountId: "PF-1",
      clientCommandId: "retry-key-1",
      ...input,
    });
    expect(test.trading.place).toHaveBeenNthCalledWith(2, {
      userId: "user-1",
      publicAccountId: "PF-1",
      clientCommandId: "retry-key-1",
      ...input,
    });
  });

  it("returns the security-convention not-found result from cross-account ownership checks", async () => {
    const test = harness();
    test.trading.listOrders.mockRejectedValue(new TradingAccountNotFoundError());

    await expect(test.controller.orders("FOREIGN", { limit: 100 }, REQUEST)).rejects.toMatchObject({
      code: "TRADING_ACCOUNT_NOT_FOUND",
    });
  });
});

describe("TradingController trade history", () => {
  it("authenticates and forwards public account context and the entire validated query in the standard envelope", async () => {
    const test = harness();
    const query = tradeHistoryQuerySchema.parse({
      limit: "25",
      offset: "50",
      symbol: "XAUUSD",
      side: "SELL",
      from: "2026-10-01T08:00:00+05:30",
      to: "2026-10-02T00:00:00Z",
    });
    const data = { trades: [], pagination: { limit: 25, offset: 50, hasMore: false } };
    test.trading.listTradeHistory.mockResolvedValue(data);
    expect(await test.controller.tradeHistory("PF-1", query, REQUEST)).toEqual({
      data,
      meta: { requestId: "request-1" },
    });
    expect(test.auth.authenticate).toHaveBeenCalledWith("access-jwt");
    expect(test.trading.listTradeHistory).toHaveBeenCalledWith("user-1", "PF-1", query);
  });
});

const httpTrading = { listTradeHistory: vi.fn(), getAnalytics: vi.fn() };
const httpAuth = { authenticate: vi.fn() };
@Module({
  controllers: [TradingController],
  providers: [
    { provide: TradingService, useValue: httpTrading },
    { provide: TraderAuthService, useValue: httpAuth },
  ],
})
class HistoryHttpTestModule {}

describe("trade history HTTP boundary", () => {
  let app: INestApplication;
  let baseUrl: string;
  beforeAll(async () => {
    app = await NestFactory.create(HistoryHttpTestModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  });
  afterAll(async () => {
    if (app !== undefined) await app.close();
  });
  beforeEach(() => {
    httpAuth.authenticate.mockReset().mockResolvedValue({ subjectId: "user-1" });
    httpTrading.listTradeHistory
      .mockReset()
      .mockImplementation(
        (_userId: string, _account: string, query: { limit: number; offset: number }) =>
          Promise.resolve({ trades: [], pagination: { ...query, hasMore: false } }),
      );
  });
  async function get(path = "PF-1/trade-history", authenticated = true) {
    const response = await fetch(`${baseUrl}/api/v1/trading/accounts/${path}`, {
      headers: authenticated ? { cookie: "pf_trader_access=access-jwt" } : {},
    });
    const body: unknown = await response.json();
    return { status: response.status, body };
  }
  it("serves authenticated GET without CSRF, applying default pagination", async () => {
    const response = await get();
    expect(response).toEqual({
      status: 200,
      body: {
        data: { trades: [], pagination: { limit: 25, offset: 0, hasMore: false } },
        meta: { requestId: "unknown" },
      },
    });
    expect(httpTrading.listTradeHistory).toHaveBeenCalledWith("user-1", "PF-1", {
      limit: 25,
      offset: 0,
    });
  });
  it("returns 401 before history reads when the trader session is missing or invalid", async () => {
    expect(await get(undefined, false)).toMatchObject({
      status: 401,
      body: { error: { code: "AUTHENTICATION_REQUIRED" } },
    });
    expect(httpTrading.listTradeHistory).not.toHaveBeenCalled();
    httpAuth.authenticate.mockRejectedValue(new Error("SESSION_INVALID"));
    expect(await get()).toMatchObject({
      status: 401,
      body: { error: { code: "SESSION_INVALID" } },
    });
    expect(httpTrading.listTradeHistory).not.toHaveBeenCalled();
  });
  it.each(["PF-OTHER-TRADER", "PF-MISSING"])("returns the same 404 for %s", async (accountId) => {
    httpTrading.listTradeHistory.mockRejectedValue(new TradingAccountNotFoundError());
    expect(await get(`${accountId}/trade-history`)).toMatchObject({
      status: 404,
      body: { error: { code: "TRADING_ACCOUNT_NOT_FOUND" } },
    });
  });
  it.each([
    "limit=101",
    "limit=0",
    "limit=1.5",
    "limit=",
    "limit=1&limit=2",
    "offset=100001",
    "offset=-1",
    "offset=",
    "symbol=EURUSD.PRO",
    "symbol=USTEC",
    "side=LONG",
    "search=gold",
    "closeReason=MANUAL",
    "from=2026-10-01",
    "from=2026-10-01T00:00:00",
    "to=invalid",
    "from=2026-10-02T00:00:00Z&to=2026-10-01T00:00:00Z",
    "from=2026-10-01T00:00:00.000002Z&to=2026-10-01T00:00:00.000001Z",
  ])("returns 400 for invalid strict query %s", async (query) => {
    expect(await get(`PF-1/trade-history?${query}`)).toMatchObject({
      status: 400,
      body: { error: { code: "VALIDATION_FAILED" } },
    });
    expect(httpTrading.listTradeHistory).not.toHaveBeenCalled();
  });
  it("forwards all filters and bounded pagination without coercing financial values", async () => {
    const query = new URLSearchParams({
      limit: "100",
      offset: "100000",
      symbol: "EURUSD",
      side: "BUY",
      from: "2026-10-01T10:00:00+02:00",
      to: "2026-10-02T10:00:00Z",
    });
    expect((await get(`PF-1/trade-history?${query.toString()}`)).status).toBe(200);
    expect(httpTrading.listTradeHistory).toHaveBeenCalledWith("user-1", "PF-1", {
      limit: 100,
      offset: 100000,
      symbol: "EURUSD",
      side: "BUY",
      from: "2026-10-01T10:00:00+02:00",
      to: "2026-10-02T10:00:00Z",
    });
  });
  it("validates the public account route parameter", async () => {
    expect((await get("internal_uuid/trade-history")).status).toBe(400);
    expect(httpTrading.listTradeHistory).not.toHaveBeenCalled();
  });
});

const ANALYTICS = {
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
} as const satisfies TraderAnalytics;

describe("TradingController analytics", () => {
  it("authenticates, delegates every validated filter and preserves the standard response envelope", async () => {
    const test = harness();
    const query = traderAnalyticsQuerySchema.parse({
      symbol: "XAUUSD",
      from: "2026-10-01T08:00:00+05:30",
      to: "2026-10-02T00:00:00Z",
    });
    test.trading.getAnalytics.mockResolvedValue(ANALYTICS);
    expect(await test.controller.analytics("PF-1", query, REQUEST)).toEqual({
      data: ANALYTICS,
      meta: { requestId: "request-1" },
    });
    expect(test.auth.authenticate).toHaveBeenCalledExactlyOnceWith("access-jwt");
    expect(test.trading.getAnalytics).toHaveBeenCalledExactlyOnceWith("user-1", "PF-1", query);
  });

  it("encodes the public account in the shared analytics route helper", () => {
    expect(TRADER_TRADING_API.analytics("PF-1")).toBe("/api/v1/trading/accounts/PF-1/analytics");
    expect(TRADER_TRADING_API.analytics("PF/A B")).toBe(
      "/api/v1/trading/accounts/PF%2FA%20B/analytics",
    );
  });
});

describe("trader analytics HTTP boundary", () => {
  let app: INestApplication;
  let baseUrl: string;
  beforeAll(async () => {
    app = await NestFactory.create(HistoryHttpTestModule, { logger: false });
    app.setGlobalPrefix("api/v1");
    app.useGlobalFilters(new ApiErrorFilter());
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  });
  afterAll(async () => {
    if (app !== undefined) await app.close();
  });
  beforeEach(() => {
    httpAuth.authenticate.mockReset().mockResolvedValue({ subjectId: "user-1" });
    httpTrading.getAnalytics.mockReset().mockResolvedValue(ANALYTICS);
  });
  async function get(query = "", account = "PF-1", authenticated = true) {
    const response = await fetch(`${baseUrl}${TRADER_TRADING_API.analytics(account)}${query}`, {
      headers: authenticated ? { cookie: "pf_trader_access=access-jwt" } : {},
    });
    const body: unknown = await response.json();
    return { status: response.status, body };
  }

  it("serves authenticated analytics without CSRF or pagination in the standard envelope", async () => {
    expect(await get()).toEqual({
      status: 200,
      body: { data: ANALYTICS, meta: { requestId: "unknown" } },
    });
    expect(httpTrading.getAnalytics).toHaveBeenCalledExactlyOnceWith("user-1", "PF-1", {});
  });

  it("returns 401 without reading analytics for missing or invalid trader sessions", async () => {
    expect(await get("", "PF-1", false)).toMatchObject({
      status: 401,
      body: { error: { code: "AUTHENTICATION_REQUIRED" } },
    });
    expect(httpTrading.getAnalytics).not.toHaveBeenCalled();
    httpAuth.authenticate.mockRejectedValue(new Error("SESSION_INVALID"));
    expect(await get()).toMatchObject({
      status: 401,
      body: { error: { code: "SESSION_INVALID" } },
    });
    expect(httpTrading.getAnalytics).not.toHaveBeenCalled();
  });

  it.each(["PF-FOREIGN", "PF-MISSING"])("returns the same 404 for %s", async (account) => {
    httpTrading.getAnalytics.mockRejectedValue(new TradingAccountNotFoundError());
    expect(await get("", account)).toMatchObject({
      status: 404,
      body: { error: { code: "TRADING_ACCOUNT_NOT_FOUND" } },
    });
  });

  it.each([
    "symbol=EURUSD.PRO",
    "symbol=USTEC",
    "symbol=eurusd",
    "symbol=",
    "symbol=EURUSD&symbol=XAUUSD",
    "limit=25",
    "offset=0",
    "side=BUY",
    "search=gold",
    "from=2026-10-01",
    "from=2026-10-01T00:00:00",
    "from=2026-02-30T00:00:00Z",
    "from=",
    "to=invalid",
    "to=2026-10-01T00:00:00Z&to=2026-10-02T00:00:00Z",
    "from=2026-10-02T00:00:00Z&to=2026-10-01T00:00:00Z",
    "from=2026-10-01T00:00:00.000002Z&to=2026-10-01T00:00:00.000001Z",
    "from=2026-10-01T05:30:00.000002%2B05:30&to=2026-10-01T00:00:00.000001Z",
  ])("returns 400 before delegation for invalid strict query %s", async (query) => {
    expect(await get(`?${query}`)).toMatchObject({
      status: 400,
      body: { error: { code: "VALIDATION_FAILED" } },
    });
    expect(httpTrading.getAnalytics).not.toHaveBeenCalled();
  });

  it.each(["internal_uuid", "00000000-0000-4000-8000-000000000001", "PF-MISSING"])(
    "validates or resolves the public account parameter %s",
    async (account) => {
      httpTrading.getAnalytics.mockRejectedValue(new TradingAccountNotFoundError());
      const expectedStatus = account === "internal_uuid" ? 400 : 404;
      expect((await get("", account)).status).toBe(expectedStatus);
      if (expectedStatus === 400) expect(httpTrading.getAnalytics).not.toHaveBeenCalled();
    },
  );

  it("preserves ISO offsets and sub-millisecond bounds when forwarding valid filters", async () => {
    const filters = {
      symbol: "EURUSD",
      from: "2026-10-01T05:30:00.000001+05:30",
      to: "2026-10-01T00:00:00.0000010Z",
    };
    expect((await get(`?${new URLSearchParams(filters).toString()}`)).status).toBe(200);
    expect(httpTrading.getAnalytics).toHaveBeenCalledExactlyOnceWith("user-1", "PF-1", filters);
  });
});
