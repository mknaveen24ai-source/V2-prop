import { describe, expect, it, vi } from "vitest";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import { ChallengeBreachRecoveryService } from "./challenge-breach-recovery-service.js";

function fixture() {
  let account = {
    id: "account-1",
    status: "BREACH_PROCESSING",
    balance: "5000.00000000",
    equitySnapshot: "5000.00000000",
    positions: [{ id: "position-1", openVolume: "1" }],
    pendingOrders: [{ id: "pending-1" }],
    acceptedOrders: [{ id: "accepted-1" }],
    triggeredOrders: [{ id: "triggered-1" }],
  } as unknown as HydratedTradingAccount;
  const hotState = {
    getAccount: () => account,
    requireAccount: () => account,
    removePendingOrder: vi.fn(() => {
      account = { ...account, pendingOrders: [] };
    }),
    removeAcceptedOrder: vi.fn(() => {
      account = { ...account, acceptedOrders: [] };
    }),
    removeTriggeredOrder: vi.fn(() => {
      account = { ...account, triggeredOrders: [] };
    }),
    removeAccount: vi.fn(),
  };
  const synchronizeTerminalAccount = vi.fn().mockResolvedValue(true);
  const runtime = {
    status: () => ({ ready: false }),
    terminalRecoveryAvailable: true,
    synchronizeTerminalAccount,
    hotState,
    synchronizeMarketDataRequirements: vi.fn(),
  } as unknown as EngineRuntime;
  const backlog = { breach: { riskBreachId: "breach-1", tradingAccountId: "account-1" } };
  const findRecoverable = vi.fn().mockResolvedValue([backlog]);
  const finalize = vi.fn().mockResolvedValue({ finalized: true });
  const close = vi.fn(() => {
    account = {
      ...account,
      positions: [],
      balance: "4975.00000000",
      equitySnapshot: "4975.00000000",
    };
    return Promise.resolve({});
  });
  const cancelOutstandingForTerminalBreach = vi.fn().mockResolvedValue([
    { id: "pending-1", previousStatus: "PENDING" },
    { id: "accepted-1", previousStatus: "ACCEPTED" },
    { id: "triggered-1", previousStatus: "TRIGGERED" },
  ]);
  const makeService = () =>
    new ChallengeBreachRecoveryService(
      runtime,
      { findRecoverable, finalize },
      { cancelOutstandingForTerminalBreach },
      { close } as never,
      { now: () => new Date("2026-09-21T10:00:00.000Z") },
    );
  return {
    makeService,
    synchronizeTerminalAccount,
    hotState,
    close,
    finalize,
    findRecoverable,
    cancelOutstandingForTerminalBreach,
  };
}

describe("ChallengeBreachRecoveryService", () => {
  it("synchronizes a durable external claim, cancels every order state and finalizes genuine settlement", async () => {
    const f = fixture();
    await expect(f.makeService().recover()).resolves.toEqual({
      attempted: 1,
      finalized: 1,
      retryable: 0,
    });
    expect(f.synchronizeTerminalAccount).toHaveBeenCalledWith("account-1");
    expect(f.close).toHaveBeenCalledWith(
      expect.objectContaining({
        clientCommandId: "breach-liquidation:breach-1:position-1",
        reason: "BREACH_LIQUIDATION",
      }),
    );
    expect(f.finalize).toHaveBeenCalledWith(
      expect.objectContaining({ finalBalance: "4975.00000000", finalEquity: "4975.00000000" }),
    );
    expect(f.hotState.removeAccount).toHaveBeenCalledWith("account-1");
  });

  it("retains restricted exposure through unavailable prices and resumes with the identical close key", async () => {
    const f = fixture();
    f.close.mockRejectedValueOnce(new Error("FEED_UNAVAILABLE"));
    const service = f.makeService();
    await expect(service.recover()).resolves.toEqual({ attempted: 1, finalized: 0, retryable: 1 });
    expect(f.finalize).not.toHaveBeenCalled();
    expect(f.hotState.removeAccount).not.toHaveBeenCalled();
    await expect(service.recover()).resolves.toEqual({ attempted: 1, finalized: 1, retryable: 0 });
    expect(f.close.mock.calls[0]).toEqual(f.close.mock.calls[1]);
  });

  it("restarts after settlement without issuing a second liquidation when finalization response is lost", async () => {
    const f = fixture();
    f.finalize.mockRejectedValueOnce(new Error("COMMIT_RESPONSE_LOST"));
    await expect(f.makeService().recover()).resolves.toMatchObject({ finalized: 0, retryable: 1 });
    await expect(f.makeService().recover()).resolves.toMatchObject({ finalized: 1, retryable: 0 });
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.finalize).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight recovery and refuses unverified terminal authority", async () => {
    const f = fixture();
    f.synchronizeTerminalAccount.mockResolvedValue(false);
    const service = f.makeService();
    const first = service.recover();
    expect(service.recover()).toBe(first);
    await expect(first).resolves.toEqual({ attempted: 1, finalized: 0, retryable: 1 });
    expect(f.cancelOutstandingForTerminalBreach).not.toHaveBeenCalled();
    expect(f.close).not.toHaveBeenCalled();
    expect(f.finalize).not.toHaveBeenCalled();
  });
});
