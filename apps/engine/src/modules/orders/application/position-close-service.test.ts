import { describe, expect, it, vi } from "vitest";
import { EngineHotState } from "../../runtime/domain/engine-hot-state.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { EngineMarketData } from "../../market-data/application/index.js";
import type { LiveRiskService } from "../../risk/application/live-risk-service.js";
import type {
  PostgresPositionClosePersistence,
  PositionCloseResult,
} from "../infrastructure/postgres-position-close-persistence.js";
import { PositionCloseService } from "./position-close-service.js";

// FI-02 / D-61 (B): the settlement transaction may already have claimed the terminal breach. The
// service must mirror BREACH_PROCESSING into hot state at the durable version so the account stops
// trading and the post-commit evaluation cannot claim a second time.

const DAY = "2026-09-02";
const ACCOUNT_ID = "account-1";
const AT = new Date("2026-09-02T12:00:00.000Z");

function harness(settledOverrides: Partial<PositionCloseResult>) {
  const base = createHydratedAccountFixture(ACCOUNT_ID, DAY);
  const account = { ...base, pendingOrders: [], status: "ACTIVE" as const, version: 5n };
  const hotState = new EngineHotState({ accounts: [account], hydratedAt: AT });
  const position = account.positions[0]!;
  const settled: PositionCloseResult = {
    executionId: "execution-1",
    positionId: position.id,
    closedVolume: "1",
    remainingVolume: "0.00000000",
    positionVersion: 1n,
    balance: "112000.00000000",
    realizedPnl: "12000.00000000",
    netRealizedPnl: "12000.00000000",
    openingRequiredMargin: "1000.00000000",
    dailyRiskState: null,
    replayed: false,
    ...settledOverrides,
  };
  const rehydrate = vi.fn(() => Promise.resolve());
  const runtime = {
    hotState,
    executeAccountCommand: <Result>(
      accountId: string,
      operation: (account: ReturnType<EngineHotState["requireAccount"]>) => Promise<Result>,
    ) => operation(hotState.requireAccount(accountId)),
    synchronizeMarketDataRequirements: vi.fn(),
    rehydrateSerializedAccount: rehydrate,
  } as unknown as EngineRuntime;
  const marketData = {
    requireTradableQuote: () => ({
      symbol: "EURUSD",
      bid: "1.2",
      ask: "1.2002",
      providerId: "TEST",
      providerTimestamp: AT.toISOString(),
      receivedTimestamp: AT.toISOString(),
    }),
  } as unknown as EngineMarketData;
  const evaluateSettledAccount = vi.fn(() => Promise.resolve(undefined));
  const liveRisk = {
    ensureDailyRiskForSettlement: () => Promise.resolve(account),
    evaluateSettledAccount,
  } as unknown as LiveRiskService;
  const persistence = {
    findReplay: () => Promise.resolve(settled.replayed ? settled : undefined),
    close: () => Promise.resolve(settled),
  } as unknown as PostgresPositionClosePersistence;
  const service = new PositionCloseService(
    runtime,
    marketData,
    liveRisk,
    persistence,
    { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
    { now: () => AT },
  );
  const command = {
    accountId: ACCOUNT_ID,
    positionId: position.id,
    clientCommandId: "fi02-command",
    volume: "1",
    reason: "TAKE_PROFIT" as const,
    occurredAt: AT,
  };
  return { service, hotState, command, evaluateSettledAccount, rehydrate };
}

describe("PositionCloseService reconciles an in-transaction terminal breach (FI-02)", () => {
  it("moves hot state to BREACH_PROCESSING at the durable version after the claim", async () => {
    const { service, hotState, command, evaluateSettledAccount } = harness({
      terminalBreach: { riskBreachId: "breach-1", accountVersion: "7", claimed: true },
    });
    await service.close(command);
    const account = hotState.requireAccount(ACCOUNT_ID);
    expect(account.status).toBe("BREACH_PROCESSING");
    expect(account.version).toBe(7n);
    expect(account.balance).toBe("112000.00000000");
    expect(account.positions).toHaveLength(0);
    // The post-commit evaluation still runs; it sees a non-ACTIVE account and cannot claim again.
    expect(evaluateSettledAccount).toHaveBeenCalledTimes(1);
  });

  it.each([{}, { terminalBreach: null }])(
    "leaves an ordinary settlement ACTIVE (%o)",
    async (override) => {
      const { service, hotState, command } = harness(override);
      await service.close(command);
      expect(hotState.requireAccount(ACCOUNT_ID).status).toBe("ACTIVE");
    },
  );

  it("a replayed settlement rehydrates durable state instead of patching hot state", async () => {
    const { service, hotState, command, rehydrate } = harness({
      replayed: true,
      terminalBreach: { riskBreachId: "breach-1", accountVersion: "7", claimed: true },
    });
    await service.close(command);
    expect(rehydrate).toHaveBeenCalledWith(ACCOUNT_ID);
    expect(hotState.requireAccount(ACCOUNT_ID).status).toBe("ACTIVE");
  });
});
