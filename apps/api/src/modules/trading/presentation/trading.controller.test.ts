import { describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import type { EngineTradingClient } from "../infrastructure/engine-trading.client.js";
import type { TraderAuthService } from "../../auth/trader/index.js";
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
    listAccounts: vi.fn(),
    listSymbols: vi.fn(),
    snapshot: vi.fn(),
    place: vi.fn().mockResolvedValue({ id: "order-1", status: "ACCEPTED" }),
    listOrders: vi.fn(),
    cancel: vi.fn(),
    listPositions: vi.fn(),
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
