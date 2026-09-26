import { describe, expect, it, vi } from "vitest";
import type { Clock } from "@propfirm/shared/time";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import { ChallengeBreachRecoveryService } from "./challenge-breach-recovery-service.js";

describe("ChallengeBreachRecoveryService", () => {
  it("cancels outstanding orders, settles every position and finalizes once", async () => {
    let account = {
      id: "account-1",
      status: "BREACH_PROCESSING",
      balance: "5000.00000000",
      equitySnapshot: "5000.00000000",
      positions: [
        {
          id: "position-1",
          tradingAccountId: "account-1",
          openVolume: "1.00000000",
        },
      ],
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
    const runtime = {
      status: () => ({ ready: true }),
      hotState,
      synchronizeMarketDataRequirements: vi.fn(),
    } as unknown as EngineRuntime;
    const finalize = vi.fn().mockResolvedValue({ finalized: true });
    const positions = {
      close: vi.fn(() => {
        account = {
          ...account,
          positions: [],
          balance: "4975.00000000",
          equitySnapshot: "4975.00000000",
        };
        return Promise.resolve({});
      }),
    };
    const service = new ChallengeBreachRecoveryService(
      runtime,
      {
        findRecoverable: vi.fn().mockResolvedValue([
          {
            breach: {
              riskBreachId: "breach-1",
              tradingAccountId: "account-1",
            },
          },
        ]),
        finalize,
      },
      {
        cancelOutstandingForTerminalBreach: vi.fn().mockResolvedValue([
          { id: "pending-1", previousStatus: "PENDING" },
          { id: "accepted-1", previousStatus: "ACCEPTED" },
          { id: "triggered-1", previousStatus: "TRIGGERED" },
        ]),
      },
      positions as never,
      { now: () => new Date("2026-09-21T10:00:00.000Z") } satisfies Clock,
    );

    await expect(service.recover()).resolves.toEqual({ attempted: 1, finalized: 1, retryable: 0 });
    expect(positions.close).toHaveBeenCalledWith(
      expect.objectContaining({
        clientCommandId: "breach-liquidation:breach-1:position-1",
        reason: "BREACH_LIQUIDATION",
      }),
    );
    expect(finalize).toHaveBeenCalledWith(
      expect.objectContaining({
        finalBalance: "4975.00000000",
        finalEquity: "4975.00000000",
      }),
    );
    expect(hotState.removeAccount).toHaveBeenCalledWith("account-1");
  });
});
