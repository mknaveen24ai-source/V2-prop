import { describe, expect, it, vi } from "vitest";
import type { TraderAuthService } from "../../auth/trader/index.js";
import type { TradingHistoryService } from "../application/trading-history.service.js";
import { publicException } from "../../../platform/http/api-error.filter.js";
import { TradingHistoryController } from "./trading-history.controller.js";
import { historicalBarsQuerySchema, historicalSymbolSchema } from "./trading.schemas.js";

const request = { headers: { cookie: "pf_trader_access=jwt" }, requestId: "history-request" };
const data = {
  symbol: "EURUSD",
  interval: "1h",
  bars: [
    {
      openTime: "2026-09-18T07:00:00.000Z",
      open: "1.1234",
      high: "1.1245",
      low: "1.123",
      close: "1.1241",
      isOpen: false,
    },
  ],
};

describe("trading history route", () => {
  it("authenticates and returns the public envelope", async () => {
    const getBars = vi.fn().mockResolvedValue(data);
    const authenticate = vi.fn().mockResolvedValue({ subjectId: "trader-1" });
    const controller = new TradingHistoryController(
      { getBars } as unknown as TradingHistoryService,
      { authenticate } as unknown as TraderAuthService,
    );
    expect(await controller.bars("EURUSD", { interval: "1h", limit: 300 }, request)).toEqual({
      data,
      meta: { requestId: "history-request" },
    });
    expect(getBars).toHaveBeenCalledWith("trader-1", {
      symbol: "EURUSD",
      interval: "1h",
      limit: 300,
    });
    await expect(
      controller.bars("EURUSD", { interval: "1h", limit: 300 }, { headers: {} }),
    ).rejects.toThrow("AUTHENTICATION_REQUIRED");
  });

  it("strictly validates canonical symbols and interval/limit boundaries", () => {
    expect(historicalSymbolSchema.safeParse("NAS100").success).toBe(true);
    expect(historicalSymbolSchema.safeParse("USTEC").success).toBe(false);
    expect(historicalBarsQuerySchema.parse({})).toEqual({ interval: "1h", limit: 300 });
    for (const interval of ["1m", "5m", "15m", "30m", "1h", "4h", "1d"]) {
      expect(historicalBarsQuerySchema.safeParse({ interval, limit: "1000" }).success).toBe(true);
    }
    for (const query of [
      { limit: "0" },
      { limit: "1001" },
      { interval: "2h" },
      { from: "2026-01-01" },
      { to: "2026-01-02" },
    ]) {
      expect(historicalBarsQuerySchema.safeParse(query).success).toBe(false);
    }
  });

  it("maps provider timeout, failure, rate limit, and validation codes", () => {
    for (const [code, status] of [
      ["PROVIDER_TIMEOUT", 504],
      ["PROVIDER_UNAVAILABLE", 502],
      ["RATE_LIMITED", 429],
      ["VALIDATION_FAILED", 400],
    ] as const) {
      expect(publicException(Object.assign(new Error("Unavailable"), { code })).status).toBe(
        status,
      );
    }
  });
});
