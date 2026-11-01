import { describe, expect, it, vi } from "vitest";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import type { BreachLiquidationSink } from "./breach-latency.js";
import { ChallengeBreachRecoveryService } from "./challenge-breach-recovery-service.js";

const CLOCK_START = Date.parse("2026-09-21T10:00:00.000Z");

function fixture(options: { detectedAt?: Date; closeMilliseconds?: number } = {}) {
  const clock = { nowMs: CLOCK_START };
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
  const backlog = {
    breach: {
      riskBreachId: "breach-1",
      tradingAccountId: "account-1",
      ...(options.detectedAt === undefined ? {} : { detectedAt: options.detectedAt }),
    },
  };
  const findRecoverable = vi.fn().mockResolvedValue([backlog]);
  const finalize = vi.fn().mockResolvedValue({ finalized: true });
  const close = vi.fn(() => {
    clock.nowMs += options.closeMilliseconds ?? 0;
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
  const makeService = (onLiquidated?: BreachLiquidationSink) =>
    new ChallengeBreachRecoveryService(
      runtime,
      { findRecoverable, finalize },
      { cancelOutstandingForTerminalBreach },
      { close } as never,
      { now: () => new Date(clock.nowMs) },
      undefined,
      onLiquidated,
    );
  return {
    clock,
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

describe("ChallengeBreachRecoveryService liquidation latency (FI-03)", () => {
  const DETECTED = new Date(CLOCK_START - 4_000);

  it("reports breach to flat once, from the durable detection time to the drained account", async () => {
    const f = fixture({ detectedAt: DETECTED, closeMilliseconds: 1_500 });
    const samples: Parameters<BreachLiquidationSink>[0][] = [];
    await f.makeService((sample) => samples.push(sample)).recover();
    expect(samples).toEqual([
      {
        riskBreachId: "breach-1",
        detectedAtMs: CLOCK_START - 4_000,
        flatAtMs: CLOCK_START + 1_500,
      },
    ]);
  });

  it("reports when exposure is flat even if finalization fails, and not again on the retry", async () => {
    const f = fixture({ detectedAt: DETECTED, closeMilliseconds: 500 });
    f.finalize.mockRejectedValueOnce(new Error("COMMIT_RESPONSE_LOST"));
    const sink = vi.fn();
    const service = f.makeService(sink);
    await service.recover();
    f.clock.nowMs += 2_000;
    await service.recover();
    expect(f.finalize).toHaveBeenCalledTimes(2);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ flatAtMs: CLOCK_START + 500 }));
  });

  it("reports nothing while liquidation is incomplete and one sample once it drains", async () => {
    const f = fixture({ detectedAt: DETECTED, closeMilliseconds: 250 });
    f.close.mockRejectedValueOnce(new Error("FEED_UNAVAILABLE"));
    const sink = vi.fn();
    const service = f.makeService(sink);
    await service.recover();
    expect(sink).not.toHaveBeenCalled();
    f.clock.nowMs += 2_000;
    await service.recover();
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ flatAtMs: CLOCK_START + 2_250 }));
  });

  it("reports nothing without a durable detection time, and a failing sink never blocks finalization", async () => {
    const withoutTime = fixture();
    const quiet = vi.fn();
    await withoutTime.makeService(quiet).recover();
    expect(quiet).not.toHaveBeenCalled();
    expect(withoutTime.finalize).toHaveBeenCalledTimes(1);

    const f = fixture({ detectedAt: DETECTED });
    await expect(
      f
        .makeService(() => {
          throw new Error("metrics sink exploded");
        })
        .recover(),
    ).resolves.toEqual({ attempted: 1, finalized: 1, retryable: 0 });
    expect(f.finalize).toHaveBeenCalledTimes(1);
  });
});
