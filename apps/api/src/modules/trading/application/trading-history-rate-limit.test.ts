import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { TradingHistoryService } from "./trading-history.service.js";

const payload = { symbol: "EURUSD", interval: "1h", bars: [] };
const query = { symbol: "EURUSD", interval: "1h", limit: 2 } as const;

beforeEach(() => {
  Object.assign(process.env, {
    APP_ENV: "test",
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://test:test@127.0.0.1:5433/test",
    REDIS_URL: "redis://127.0.0.1:6380",
    TRADING_HISTORY_RATE_LIMIT_MAX_ATTEMPTS: "2",
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(payload))));
});

describe("historical chart Redis rate limit", () => {
  it("counts per authenticated subject even on cache hits", async () => {
    const counts = new Map<string, number>();
    const evalMock = vi.fn((_script: string, options: { keys: string[] }) => {
      const key = options.keys[0] ?? "";
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return Promise.resolve([count, 60]);
    });
    const service = new TradingHistoryService({
      redis: { eval: evalMock },
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as RuntimeClients);
    await service.getBars("trader-1", query);
    await service.getBars("trader-1", query);
    await expect(service.getBars("trader-1", query)).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    await service.getBars("trader-2", query);
    expect(counts.size).toBe(2);
    expect(evalMock).toHaveBeenCalledTimes(4);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fails closed when Redis coordination fails", async () => {
    const service = new TradingHistoryService({
      redis: { eval: vi.fn().mockRejectedValue(new Error("Redis down")) },
      connect: vi.fn().mockResolvedValue(undefined),
    } as unknown as RuntimeClients);
    await expect(service.getBars("trader-1", query)).rejects.toMatchObject({
      code: "SECURITY_COORDINATION_UNAVAILABLE",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("R-06: serves the first request on a cold process by connecting Redis before the rate limit", async () => {
    let open = false;
    // Like node-redis, a command on a client that is not open fails instead of running.
    const evalMock = vi.fn(() =>
      open ? Promise.resolve([1, 60]) : Promise.reject(new Error("The client is closed")),
    );
    const connect = vi.fn(() => {
      open = true;
      return Promise.resolve();
    });
    const service = new TradingHistoryService({
      redis: {
        get isOpen() {
          return open;
        },
        eval: evalMock,
      },
      connect,
    } as unknown as RuntimeClients);
    await expect(service.getBars("trader-cold", query)).resolves.toMatchObject({
      symbol: "EURUSD",
    });
    expect(connect).toHaveBeenCalledOnce();
    expect(evalMock).toHaveBeenCalledOnce();
    expect(connect.mock.invocationCallOrder[0]).toBeLessThan(
      evalMock.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("R-06: stays fail closed when Redis cannot be connected", async () => {
    const evalMock = vi.fn(() => Promise.reject(new Error("The client is closed")));
    const service = new TradingHistoryService({
      redis: { isOpen: false, eval: evalMock },
      connect: vi
        .fn()
        .mockRejectedValue(
          Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        ),
    } as unknown as RuntimeClients);
    await expect(service.getBars("trader-down", query)).rejects.toMatchObject({
      code: "ECONNREFUSED",
    });
    expect(evalMock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
