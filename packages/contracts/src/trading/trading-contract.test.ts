import { describe, expect, it } from "vitest";
import { TRADER_TRADING_API } from "./index.js";

describe("Day 43 trader trading routes", () => {
  it("publishes stable Day 44 paths without embedding credentials", () => {
    expect(TRADER_TRADING_API).toMatchObject({
      accounts: "/api/v1/trading/accounts",
      symbols: "/api/v1/trading/symbols",
      realtimeTicket: "/api/v1/realtime/ticket",
      websocket: "/realtime",
    });
    expect(TRADER_TRADING_API.orders("PF 1")).toBe("/api/v1/trading/accounts/PF%201/orders");
    expect(TRADER_TRADING_API.cancelOrder("PF-1", "order/1")).toBe(
      "/api/v1/trading/accounts/PF-1/orders/order%2F1/cancel",
    );
    expect(JSON.stringify(TRADER_TRADING_API)).not.toContain("token");
  });
});
