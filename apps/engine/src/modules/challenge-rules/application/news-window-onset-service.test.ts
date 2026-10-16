import type * as DatabaseExports from "@propfirm/database";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  completeFundedNewsAccount,
  discoverFundedNewsAccounts,
  planFundedNewsAccount,
  pendingFundedNewsIntents,
  retryFundedNewsIntent,
  type DatabaseClient,
} from "@propfirm/database";
import type { EngineRuntime } from "../../runtime/application/index.js";
import { NewsWindowOnsetService } from "./news-window-onset-service.js";
vi.mock("@propfirm/database", async (original) => ({
  ...(await original<typeof DatabaseExports>()),
  completeFundedNewsAccount: vi.fn().mockResolvedValue(undefined),
  discoverFundedNewsAccounts: vi.fn(),
  planFundedNewsAccount: vi.fn(),
  pendingFundedNewsIntents: vi.fn(),
  retryFundedNewsIntent: vi.fn(),
}));
function harness() {
  const query = vi.fn((sql: string) =>
    Promise.resolve({
      rows: sql.includes("SELECT open_volume")
        ? [{ open_volume: "1", version: "4", status: "OPEN" }]
        : sql.includes("SELECT command_id")
          ? [{ command_id: "news:intent:4", volume: "1" }]
          : [{ at: new Date() }],
    }),
  );
  const close = vi.fn().mockResolvedValue({ executionId: "execution", remainingVolume: "0" });
  const cancelPending = vi.fn().mockResolvedValue({ outcome: "CANCELLED" });
  const runtime = {
    ownsRecoveryAuthority: true,
    rehydrateSerializedAccount: vi.fn().mockResolvedValue(undefined),
    executeNewsRecoveryAccountCommand: vi.fn((_id: string, op: () => Promise<unknown>) => op()),
    synchronizeMarketDataRequirements: vi.fn(),
    beginStopping: vi.fn(),
    hotState: {
      removePendingOrder: vi.fn(),
      removeAcceptedOrder: vi.fn(),
      removeTriggeredOrder: vi.fn(),
    },
  };
  return {
    service: new NewsWindowOnsetService(
      { query } as unknown as DatabaseClient,
      runtime as unknown as EngineRuntime,
      { close },
      { cancelPending },
    ),
    runtime,
    close,
    cancelPending,
    query,
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(discoverFundedNewsAccounts).mockResolvedValue(["funded"]);
  vi.mocked(planFundedNewsAccount).mockResolvedValue();
  vi.mocked(retryFundedNewsIntent).mockResolvedValue();
  vi.mocked(pendingFundedNewsIntents).mockResolvedValue([
    { id: "intent", order_id: null, position_id: "position" },
  ]);
});
describe("durable funded news onset", () => {
  it("persists admission restriction before close and never records a strike", async () => {
    const h = harness();
    await expect(h.service.poll()).resolves.toMatchObject({
      closedPositions: 1,
      failedOperations: 0,
    });
    expect(vi.mocked(planFundedNewsAccount).mock.invocationCallOrder[0]).toBeLessThan(
      h.close.mock.invocationCallOrder[0]!,
    );
    expect(h.close).toHaveBeenCalledWith({
      accountId: "funded",
      positionId: "position",
      clientCommandId: "news:intent:4",
      volume: "1",
      reason: "NEWS_WINDOW",
    });
    expect(h.runtime.beginStopping).not.toHaveBeenCalled();
    expect(completeFundedNewsAccount).toHaveBeenCalled();
  });
  it("cancels working entries and reconciles every hot working-order adapter", async () => {
    vi.mocked(pendingFundedNewsIntents).mockResolvedValue([
      { id: "intent", order_id: "order", position_id: null },
    ]);
    const h = harness();
    await expect(h.service.poll()).resolves.toMatchObject({ cancelledOrders: 1 });
    expect(h.cancelPending).toHaveBeenCalledWith("funded", "order", expect.any(Date), true);
    for (const remove of Object.values(h.runtime.hotState))
      expect(remove).toHaveBeenCalledWith("order", "funded");
  });
  it("retries an isolated quote/broker failure while another funded account closes", async () => {
    vi.mocked(discoverFundedNewsAccounts).mockResolvedValue(["bad", "healthy"]);
    const h = harness();
    h.close.mockImplementation((input: { accountId: string }) => {
      if (input.accountId === "bad")
        return Promise.reject(Object.assign(new Error("quote"), { code: "FEED_UNAVAILABLE" }));
      return Promise.resolve({});
    });
    await expect(h.service.poll()).resolves.toMatchObject({
      closedPositions: 1,
      failedOperations: 1,
    });
    expect(retryFundedNewsIntent).toHaveBeenCalledWith(
      expect.anything(),
      "intent",
      "FEED_UNAVAILABLE",
    );
    expect(h.runtime.beginStopping).not.toHaveBeenCalled();
  });
  it("does not dispatch after ownership loss", async () => {
    const h = harness();
    h.runtime.ownsRecoveryAuthority = false;
    await h.service.poll();
    expect(discoverFundedNewsAccounts).not.toHaveBeenCalled();
    expect(h.close).not.toHaveBeenCalled();
  });
  it("coalesces polls and drains an in-flight poll on stop", async () => {
    const h = harness();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.mocked(discoverFundedNewsAccounts).mockImplementation(async () => {
      await gate;
      return [];
    });
    const first = h.service.poll();
    expect(h.service.poll()).toBe(first);
    const stopping = h.service.stop();
    release();
    await stopping;
    expect(discoverFundedNewsAccounts).toHaveBeenCalledTimes(1);
  });
  it("does not block a healthy account behind a failed account planner", async () => {
    const h = harness();
    vi.mocked(discoverFundedNewsAccounts).mockResolvedValue(["bad", "healthy"]);
    vi.mocked(planFundedNewsAccount).mockImplementation((_db, id) =>
      id === "bad" ? Promise.reject(new Error("account failure")) : Promise.resolve(),
    );
    await expect(h.service.poll()).resolves.toMatchObject({
      closedPositions: 1,
      failedOperations: 1,
    });
    expect(h.runtime.beginStopping).not.toHaveBeenCalled();
  });
});
