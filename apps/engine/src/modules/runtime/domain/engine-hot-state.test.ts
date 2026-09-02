import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture as account } from "./engine-hot-state.fixture.js";
import { EngineHotState, EngineHotStateError } from "./index.js";

describe("Engine hot state", () => {
  it("rebuilds account, position, pending-order and symbol indexes", () => {
    const state = new EngineHotState({
      accounts: [account("account-1"), account("account-2")],
      hydratedAt: new Date("2026-09-02T00:00:00.000Z"),
    });

    expect(state.accountCount).toBe(2);
    expect(state.positionCount).toBe(2);
    expect(state.pendingOrderCount).toBe(2);
    expect(state.symbols).toEqual(["EURUSD", "GBPUSD"]);
    expect(state.accountIdForPosition("position-account-1")).toBe("account-1");
    expect(state.accountIdForPendingOrder("order-account-2")).toBe("account-2");
    expect(state.accountIdsForSymbol("EURUSD")).toEqual(["account-1", "account-2"]);
  });

  it("rejects duplicate ownership and unknown account access", () => {
    try {
      new EngineHotState({
        accounts: [account("duplicate"), account("duplicate")],
        hydratedAt: new Date(),
      });
      expect.fail("duplicate ownership should fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(EngineHotStateError);
      expect((error as EngineHotStateError).code).toBe("DUPLICATE_ACCOUNT_OWNER");
    }

    const state = new EngineHotState({ accounts: [], hydratedAt: new Date() });
    try {
      state.requireAccount("missing");
      expect.fail("unknown account access should fail");
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(EngineHotStateError);
      expect((error as EngineHotStateError).code).toBe("ACCOUNT_NOT_OWNED");
    }
  });
});
