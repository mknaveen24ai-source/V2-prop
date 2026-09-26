import { describe, expect, it, vi } from "vitest";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { HydratedPosition, HydratedTradingAccount } from "../../runtime/domain/index.js";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { PositionCloseError } from "./position-close-service.js";
import { PositionProtectionService } from "./position-protection-service.js";

const QUOTE: AcceptedQuote = {
  symbol: "EURUSD",
  bid: "1.0900",
  ask: "1.0902",
  providerId: "feed",
  providerTimestamp: "2026-09-20T12:00:00.000Z",
  receivedTimestamp: "2026-09-20T12:00:00.010Z",
  feedInstanceId: "feed-1",
  rawSymbol: "EURUSD",
  normalizedSequence: 1n,
  qualityFlags: [],
};

function position(overrides: Partial<HydratedPosition> = {}): HydratedPosition {
  return {
    id: "position-1",
    tradingAccountId: "account-1",
    symbol: "EURUSD",
    side: "BUY",
    openVolume: "1",
    initialVolume: "1",
    entryPrice: "1.1000",
    requiredMargin: "100",
    stopLoss: "1.0950",
    takeProfit: "1.1200",
    status: "OPEN",
    version: 4n,
    ...overrides,
  };
}

function runtime(positions: readonly HydratedPosition[]): EngineRuntime {
  const account = { id: "account-1", status: "ACTIVE", positions } as HydratedTradingAccount;
  return {
    hotState: {
      accountIdsForSymbol: () => ["account-1"],
      getAccount: () => account,
    },
  } as unknown as EngineRuntime;
}

describe("PositionProtectionService", () => {
  it("dispatches a full stop close with a stable position-version idempotency key", async () => {
    const close = vi.fn().mockResolvedValue({});
    const service = new PositionProtectionService(runtime([position()]), { close });

    await expect(service.onAcceptedTick(QUOTE, "capability")).resolves.toEqual({
      candidates: 1,
      settled: 1,
      raced: 0,
    });
    expect(close).toHaveBeenCalledWith(
      {
        accountId: "account-1",
        positionId: "position-1",
        clientCommandId: "protection:position-1:4:STOP_LOSS",
        volume: "1",
        reason: "STOP_LOSS",
        occurredAt: new Date("2026-09-20T12:00:00.000Z"),
      },
      "capability",
    );
  });

  it("treats a simultaneous manual-close winner as an idempotent race", async () => {
    const close = vi
      .fn()
      .mockRejectedValue(new PositionCloseError("POSITION_NOT_OPEN", "already closed"));
    const service = new PositionProtectionService(runtime([position()]), { close });
    await expect(service.onAcceptedTick(QUOTE, {})).resolves.toEqual({
      candidates: 1,
      settled: 0,
      raced: 1,
    });
  });

  it("does not settle protection on an abnormal-spread tick", async () => {
    const close = vi.fn();
    const service = new PositionProtectionService(runtime([position()]), { close });
    await expect(
      service.onAcceptedTick({ ...QUOTE, qualityFlags: ["ABNORMAL_SPREAD"] }, {}),
    ).resolves.toEqual({ candidates: 0, settled: 0, raced: 0 });
    expect(close).not.toHaveBeenCalled();
  });
});
