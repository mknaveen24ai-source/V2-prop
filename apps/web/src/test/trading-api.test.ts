import type { ApiClient } from "../lib/api-client";
import { createApiClient } from "../lib/api-client";
import {
  cancelTraderOrder,
  closeTraderPosition,
  validatePositionCloseVolume,
  getTradingAccountSnapshot,
  issueRealtimeTicket,
  listTraderOrders,
  listTraderPositions,
  listTradingAccounts,
  listTradingSymbols,
  parseTraderOrder,
  parseSymbolCatalogEntry,
  placeTraderOrder,
} from "../lib/trading-api";
import { describe, expect, it, vi } from "vitest";

const ACCOUNT_ID = "PF-TRADING-ACCOUNT-1042";
const ORDER_ID = "10000000-0000-4000-8000-000000000001";

const account = Object.freeze({
  publicAccountId: ACCOUNT_ID,
  purpose: "CHALLENGE",
  status: "ACTIVE",
  currency: "USD",
  accountSize: "100000.00000000",
  context: {
    kind: "CHALLENGE",
    challengeId: "20000000-0000-4000-8000-000000000001",
    challengeType: "TWO_STEP",
    challengeStatus: "ACTIVE",
    phaseNumber: 1,
    attemptNumber: 1,
  },
  capabilities: {
    orderTypes: ["MARKET", "LIMIT", "STOP"],
    cancelPendingOrder: true,
    closePosition: true,
    partialClose: true,
  },
});

const symbol = Object.freeze({
  symbol: "EURUSD",
  assetClass: "FOREX",
  digits: 5,
  tickSize: "0.00001",
  enabled: true,
  orderTypes: ["MARKET", "LIMIT", "STOP"],
});

const snapshot = Object.freeze({
  publicAccountId: ACCOUNT_ID,
  purpose: "CHALLENGE",
  status: "ACTIVE",
  currency: "USD",
  accountSize: "100000.00000000",
  balance: "99999.12345678",
  realizedPnl: "-0.87654321",
  riskAvailability: "AVAILABLE",
  riskAsOf: "2026-09-18T08:00:00.000Z",
  equity: "100010.12345678",
  floatingPnl: "11.00000000",
  usedMargin: "120.00000000",
  freeMargin: "99890.12345678",
});

const order = Object.freeze({
  id: ORDER_ID,
  clientCommandId: "command-1",
  orderType: "MARKET",
  side: "BUY",
  symbol: "EURUSD",
  requestedVolume: "1.25000000",
  requestedPrice: null,
  stopLoss: null,
  takeProfit: null,
  status: "ACCEPTED",
  createdAt: "2026-09-18T08:01:00.000Z",
  activatedAt: "2026-09-18T08:01:00.000Z",
  triggeredAt: null,
  filledAt: null,
  cancelledAt: null,
  rejectedAt: null,
  rejectionCode: null,
  version: "1",
});

const position = Object.freeze({
  id: "30000000-0000-4000-8000-000000000001",
  symbol: "EURUSD",
  side: "BUY",
  initialVolume: "1.25000000",
  openVolume: "1.25000000",
  entryPrice: "1.12345678",
  requiredMargin: "120.00000000",
  stopLoss: null,
  takeProfit: "1.13000000",
  openedAt: "2026-09-18T08:02:00.000Z",
  status: "OPEN",
  version: "2",
});

function response(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    headers: { "content-type": "application/json" },
  });
}

function apiClient(fetchImplementation: typeof fetch): ApiClient {
  return createApiClient({
    baseUrl: "https://api.example.test",
    fetchImplementation,
    readCookies: () => "pf_csrf=trading-csrf-proof",
  });
}

function requestUrl(input: RequestInfo | URL | undefined): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (input instanceof Request) return input.url;
  throw new Error("Expected a request URL");
}

function requestJson(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as unknown;
}

describe("trading REST client", () => {
  it("closes through the existing route with exact volume, idempotency, cookies and CSRF", async () => {
    const result = {
      executionId: "execution-1",
      positionId: position.id,
      closedVolume: "0.25000000",
      remainingVolume: "1.00000000",
      positionVersion: "3",
      replayed: false,
    };
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(response(result));
    await expect(
      closeTraderPosition(ACCOUNT_ID, position.id, "0.25000000", "close-1", apiClient(fetchSpy)),
    ).resolves.toEqual(result);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(requestUrl(url)).toBe(
      `https://api.example.test/api/v1/trading/accounts/${ACCOUNT_ID}/positions/${position.id}/close`,
    );
    expect(init).toMatchObject({ method: "POST", credentials: "include" });
    expect(requestJson(init)).toEqual({ volume: "0.25000000" });
    const headers = new Headers(init?.headers);
    expect(headers.get("idempotency-key")).toBe("close-1");
    expect(headers.get("x-csrf-token")).toBe("trading-csrf-proof");
  });

  it.each(["0", "-1", "1e-2", "0.000000001", "10000000000000000", "01.0", " 0.5"])(
    "rejects invalid close volume %s before fetching",
    async (volume) => {
      const fetchSpy = vi.fn<typeof fetch>();
      await expect(
        closeTraderPosition(ACCOUNT_ID, position.id, volume, "close-1", apiClient(fetchSpy)),
      ).rejects.toThrow("volume must be a positive canonical decimal string");
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("requires a close idempotency key and validates the response", async () => {
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ positionId: "wrong", replayed: false }));
    await expect(
      closeTraderPosition(ACCOUNT_ID, position.id, "1", "", apiClient(fetchSpy)),
    ).rejects.toThrow("Idempotency-Key");
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(
      closeTraderPosition(ACCOUNT_ID, position.id, "1", "close-1", apiClient(fetchSpy)),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("compares close volumes exactly at numeric(24,8) boundaries", () => {
    expect(
      validatePositionCloseVolume("9999999999999999.12345679", "9999999999999999.12345678"),
    ).toBe("Close volume must not exceed the current open volume.");
    expect(validatePositionCloseVolume("0.00000001", "0.00000001")).toBeNull();
    expect(validatePositionCloseVolume("0.50000000", "0.5")).toBeNull();
  });
  it("parses trading accounts from the authoritative envelope", async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(response([account]));
    await expect(listTradingAccounts(apiClient(fetchSpy))).resolves.toEqual([account]);
  });

  it("parses only canonical symbol catalog entries", async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(response([symbol]));
    await expect(listTradingSymbols(apiClient(fetchSpy))).resolves.toEqual([symbol]);

    fetchSpy.mockResolvedValueOnce(response([{ ...symbol, symbol: "EURUSD.PRO" }]));
    await expect(listTradingSymbols(apiClient(fetchSpy))).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it.each([
    ["EURUSD", 5, "0.00001"],
    ["USDJPY", 3, "0.001"],
    ["XAUUSD", 2, "0.01"],
    ["US30", 1, "0.1"],
    ["JP225", 0, "1"],
  ])("parses precision for %s without changing the tick string", (name, digits, tickSize) => {
    expect(parseSymbolCatalogEntry({ ...symbol, symbol: name, digits, tickSize })).toMatchObject({
      digits,
      tickSize,
    });
  });
  it("preserves exact padded tick strings", () => {
    expect(parseSymbolCatalogEntry({ ...symbol, tickSize: "0.00001000" }).tickSize).toBe(
      "0.00001000",
    );
  });
  it.each([
    { digits: undefined },
    { digits: "5" },
    { digits: -1 },
    { digits: 1.5 },
    { digits: 9 },
    { digits: NaN },
    { tickSize: undefined },
    { tickSize: 0.00001 },
    { tickSize: "0" },
    { tickSize: "0.00000000" },
    { tickSize: "-0.01" },
    { tickSize: "1e-5" },
    { tickSize: " 0.01" },
    { tickSize: "0.000000001" },
    { digits: 2, tickSize: "0.001" },
  ])("rejects invalid precision metadata %j", (invalid) => {
    expect(() => parseSymbolCatalogEntry({ ...symbol, ...invalid })).toThrow("invalid response");
  });

  it("preserves snapshot financial strings exactly", async () => {
    const exact = {
      ...snapshot,
      balance: "9999999999999999.12345678",
      equity: "9999999999999999.12345678",
    };
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(response(exact));

    await expect(getTradingAccountSnapshot(ACCOUNT_ID, apiClient(fetchSpy))).resolves.toEqual(
      exact,
    );
  });

  it("parses authoritative orders and positions", async () => {
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response([order]))
      .mockResolvedValueOnce(response([position]));
    const client = apiClient(fetchSpy);

    await expect(listTraderOrders(ACCOUNT_ID, {}, client)).resolves.toEqual([order]);
    await expect(listTraderPositions(ACCOUNT_ID, client)).resolves.toEqual([position]);
    expect(requestUrl(fetchSpy.mock.calls[0]?.[0])).toContain("limit=100");
  });

  it("rejects an order-list limit outside the locked 1..200 range", async () => {
    const fetchSpy = vi.fn<typeof fetch>();

    await expect(listTraderOrders(ACCOUNT_ID, { limit: 201 }, apiClient(fetchSpy))).rejects.toThrow(
      "limit must be an integer from 1 through 200",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects malformed order response fields", () => {
    expect(() => parseTraderOrder({ ...order, status: "DONE" })).toThrow(
      "The service returned an invalid response.",
    );
    expect(() => parseTraderOrder({ ...order, requestedVolume: 1.25 })).toThrow(
      "The service returned an invalid response.",
    );
  });

  it("omits requestedPrice for MARKET and sends Idempotency-Key with existing CSRF", async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(response(order));
    const client = apiClient(fetchSpy);

    await placeTraderOrder(
      ACCOUNT_ID,
      {
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "1.25000000",
        requestedPrice: "1.99999999",
      },
      "command-1",
      client,
    );

    const init = fetchSpy.mock.calls[0]?.[1];
    expect(requestJson(init)).toEqual({
      orderType: "MARKET",
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1.25000000",
    });
    const headers = new Headers(init?.headers);
    expect(headers.get("idempotency-key")).toBe("command-1");
    expect(headers.get("x-csrf-token")).toBe("trading-csrf-proof");
  });

  it.each(["LIMIT", "STOP"] as const)(
    "sends the required requestedPrice for %s",
    async (orderType) => {
      const fetchSpy = vi
        .fn<typeof fetch>()
        .mockResolvedValue(response({ ...order, orderType, requestedPrice: "1.12000000" }));

      await placeTraderOrder(
        ACCOUNT_ID,
        {
          orderType,
          side: "SELL",
          symbol: "EURUSD",
          requestedVolume: "2.00000000",
          requestedPrice: "1.12000000",
        },
        `command-${orderType}`,
        apiClient(fetchSpy),
      );

      expect(requestJson(fetchSpy.mock.calls[0]?.[1])).toMatchObject({
        orderType,
        requestedPrice: "1.12000000",
      });
    },
  );

  it("preserves optional stop-loss and take-profit strings", async () => {
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ ...order, stopLoss: "1.10000000", takeProfit: "1.20000000" }));

    await placeTraderOrder(
      ACCOUNT_ID,
      {
        orderType: "MARKET",
        side: "BUY",
        symbol: "EURUSD",
        requestedVolume: "0.01000000",
        stopLoss: "1.10000000",
        takeProfit: "1.20000000",
      },
      "command-risk-controls",
      apiClient(fetchSpy),
    );

    expect(requestJson(fetchSpy.mock.calls[0]?.[1])).toMatchObject({
      stopLoss: "1.10000000",
      takeProfit: "1.20000000",
    });
  });

  it("rejects invalid financial command strings before network submission", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const client = apiClient(fetchSpy);

    await expect(
      placeTraderOrder(
        ACCOUNT_ID,
        {
          orderType: "LIMIT",
          side: "BUY",
          symbol: "EURUSD",
          requestedVolume: "1.00000000",
          requestedPrice: "0",
        },
        "command-invalid-price",
        client,
      ),
    ).rejects.toThrow("requestedPrice must be a positive canonical decimal string");
    await expect(
      placeTraderOrder(
        ACCOUNT_ID,
        {
          orderType: "MARKET",
          side: "BUY",
          symbol: "EURUSD",
          requestedVolume: "1.00000000",
          stopLoss: "1e-2",
        },
        "command-invalid-stop",
        client,
      ),
    ).rejects.toThrow("stopLoss must be a positive canonical decimal string");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("calls the exact cancellation route as a CSRF-protected POST", async () => {
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ ...order, status: "CANCELLED" }));
    await cancelTraderOrder(ACCOUNT_ID, ORDER_ID, apiClient(fetchSpy));

    expect(fetchSpy).toHaveBeenCalledWith(
      `https://api.example.test/api/v1/trading/accounts/${ACCOUNT_ID}/orders/${ORDER_ID}/cancel`,
      expect.objectContaining({ method: "POST", credentials: "include" }),
    );
    expect(new Headers(fetchSpy.mock.calls[0]?.[1]?.headers).get("x-csrf-token")).toBe(
      "trading-csrf-proof",
    );
  });

  it("parses a single-use realtime ticket without persisting it", async () => {
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ ticket: "opaque-ticket-value", expiresIn: 30 }));
    await expect(issueRealtimeTicket(apiClient(fetchSpy))).resolves.toEqual({
      ticket: "opaque-ticket-value",
      expiresIn: 30,
    });
    expect(window.localStorage).toHaveLength(0);
    expect(window.sessionStorage).toHaveLength(0);
  });
});
