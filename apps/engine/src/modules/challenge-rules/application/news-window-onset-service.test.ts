import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import type { Clock } from "@propfirm/shared/time";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { HydratedPosition, HydratedTradingAccount } from "../../runtime/domain/index.js";
import { NewsWindowOnsetService } from "./news-window-onset-service.js";

const NOW = new Date("2026-09-20T11:57:00.000Z");

function position(id: string): HydratedPosition {
  return {
    id,
    tradingAccountId: "account-1",
    symbol: "EURUSD",
    side: "BUY",
    openVolume: "1",
    initialVolume: "1",
    entryPrice: "1.1",
    requiredMargin: "100",
    stopLoss: null,
    takeProfit: null,
    status: "OPEN",
    version: 0n,
  };
}

describe("NewsWindowOnsetService", () => {
  it("records affected open exposure at onset and locks a breached account", async () => {
    const updateAccountStatus = vi.fn();
    const account = {
      id: "account-1",
      status: "ACTIVE",
      positions: [position("position-1"), position("position-2")],
    } as unknown as HydratedTradingAccount;
    const runtime = {
      status: () => ({ ready: true }),
      hotState: {
        accountIds: ["account-1"],
        getAccount: () => account,
        updateAccountStatus,
      },
    } as unknown as EngineRuntime;
    const database = {
      query: () => Promise.resolve({ rows: [{ active: true }], rowCount: 1 }),
    } as unknown as DatabaseClient;
    const observe = vi
      .fn()
      .mockResolvedValueOnce({ disposition: "BREACH", violationNumber: 2, eventKey: "event-1" })
      .mockResolvedValueOnce({ disposition: "BREACH", violationNumber: 2, eventKey: "event-1" });
    const close = vi.fn().mockResolvedValue({});
    const service = new NewsWindowOnsetService(database, runtime, { observe }, { close }, {
      now: () => new Date(NOW),
    } satisfies Clock);

    await expect(service.poll()).resolves.toEqual({
      inspectedPositions: 2,
      restrictedAccounts: 1,
      breachedAccounts: 1,
      closedPositions: 2,
    });
    expect(observe).toHaveBeenCalledTimes(2);
    expect(observe).toHaveBeenCalledWith({
      accountId: "account-1",
      symbol: "EURUSD",
      actionType: "NEWS_WINDOW_ONSET",
      logicalActionId: "news-window-onset:position-1",
      occurredAt: NOW,
    });
    expect(updateAccountStatus).toHaveBeenCalledWith("account-1", "BREACH_PROCESSING");
    expect(close).toHaveBeenCalledWith({
      accountId: "account-1",
      positionId: "position-1",
      clientCommandId: "news-window:event-1:position-1",
      volume: "1",
      reason: "NEWS_WINDOW",
      occurredAt: NOW,
    });
  });

  it("does not inspect hot positions when no HIGH-impact window is active", async () => {
    const observe = vi.fn();
    const service = new NewsWindowOnsetService(
      {
        query: () => Promise.resolve({ rows: [{ active: false }], rowCount: 1 }),
      } as unknown as DatabaseClient,
      {
        status: () => ({ ready: true }),
        hotState: { accountIds: ["account-1"] },
      } as unknown as EngineRuntime,
      { observe },
      { close: vi.fn() },
      { now: () => new Date(NOW) } satisfies Clock,
    );
    await expect(service.poll()).resolves.toEqual({
      inspectedPositions: 0,
      restrictedAccounts: 0,
      breachedAccounts: 0,
      closedPositions: 0,
    });
    expect(observe).not.toHaveBeenCalled();
  });

  it("coalesces overlapping timer polls into one database query", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const query = vi.fn(async () => {
      await gate;
      return { rows: [{ active: false }], rowCount: 1 };
    });
    const service = new NewsWindowOnsetService(
      { query } as unknown as DatabaseClient,
      { status: () => ({ ready: true }), hotState: null } as unknown as EngineRuntime,
      { observe: vi.fn() },
      { close: vi.fn() },
      { now: () => new Date(NOW) } satisfies Clock,
    );

    const first = service.poll();
    const second = service.poll();
    expect(second).toBe(first);
    expect(query).toHaveBeenCalledTimes(1);
    release?.();
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);

    await service.poll();
    expect(query).toHaveBeenCalledTimes(2);
  });
});
