import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { EngineHotState } from "../../runtime/domain/engine-hot-state.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { EngineMarketData } from "../../market-data/application/index.js";
import type { LiveRiskService } from "../../risk/application/live-risk-service.js";
import {
  PositionClosePersistenceError,
  type PostgresPositionClosePersistence,
  type PositionCloseResult,
} from "../infrastructure/postgres-position-close-persistence.js";
import { TradableQuoteUnavailableError } from "../../market-data/application/index.js";
import {
  LIFECYCLE_LIQUIDATION_REASONS,
  PositionCloseError,
  PositionCloseService,
  type LifecycleLiquidationReason,
} from "./position-close-service.js";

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

// Phase 4 (P4D 5.1): server-internal lifecycle liquidation closes.
const LIFECYCLE_REASONS: readonly LifecycleLiquidationReason[] = [
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "ACCOUNT_TERMINATION",
];
const FENCE = { intentId: "intent-1", leaseToken: "lease-1", attemptId: "attempt-1" } as const;

function lifecycleHarness(
  options: {
    readonly status?: "ACTIVE" | "LOCKED" | "BREACH_PROCESSING" | "FAILED";
    readonly side?: "BUY" | "SELL";
    readonly replayed?: boolean;
    readonly quote?: "none" | "untimestamped";
    readonly persistenceError?: Error;
    readonly spread?: string;
    readonly slippage?: string;
  } = {},
) {
  const base = createHydratedAccountFixture(ACCOUNT_ID, DAY);
  const position = { ...base.positions[0]!, side: options.side ?? "BUY" };
  const account = {
    ...base,
    pendingOrders: [],
    positions: [position],
    status: (options.status ?? "ACTIVE") as "ACTIVE",
    version: 5n,
  };
  const hotState = new EngineHotState({ accounts: [account], hydratedAt: AT });
  const settled: PositionCloseResult = {
    executionId: "execution-1",
    positionId: position.id,
    closedVolume: "1",
    remainingVolume: "0.00000000",
    positionVersion: 1n,
    balance: "100000.00000000",
    realizedPnl: "0.00000000",
    netRealizedPnl: "0.00000000",
    openingRequiredMargin: "1000.00000000",
    dailyRiskState: null,
    replayed: options.replayed === true,
  };
  const run = <Result>(
    accountId: string,
    operation: (a: ReturnType<EngineHotState["requireAccount"]>) => Promise<Result>,
  ) => operation(hotState.requireAccount(accountId));
  const lanes = {
    executeAccountCommand: vi.fn(run),
    executeNewsRecoveryAccountCommand: vi.fn(run),
    executeFridayRecoveryAccountCommand: vi.fn(run),
    executeTerminalRecoveryAccountCommand: vi.fn(run),
    executeLifecycleRecoveryAccountCommand: vi.fn(run),
    executeAcceptedTickAccountCommand: vi.fn(
      (_capability: unknown, accountId: string, operation: Parameters<typeof run>[1]) =>
        run(accountId, operation),
    ),
  };
  const rehydrate = vi.fn(() => Promise.resolve());
  const rehydrateFriday = vi.fn(() => Promise.resolve());
  const runtime = {
    hotState,
    ...lanes,
    synchronizeMarketDataRequirements: vi.fn(),
    rehydrateSerializedAccount: rehydrate,
    rehydrateSerializedFridayRecovery: rehydrateFriday,
  } as unknown as EngineRuntime;
  const requireTradableQuote = vi.fn(() => {
    if (options.quote === "none")
      throw new TradableQuoteUnavailableError("EURUSD", "CURRENT_FEED_QUOTE_MISSING");
    return {
      symbol: "EURUSD",
      bid: "1.2",
      ask: "1.2002",
      providerId: "TEST",
      providerTimestamp: options.quote === "untimestamped" ? null : AT.toISOString(),
      receivedTimestamp: AT.toISOString(),
    };
  });
  const marketData = { requireTradableQuote } as unknown as EngineMarketData;
  const ensureDailyRiskForSettlement = vi.fn(() => Promise.resolve(account));
  const liveRisk = {
    ensureDailyRiskForSettlement,
    evaluateSettledAccount: vi.fn(() => Promise.resolve(undefined)),
  } as unknown as LiveRiskService;
  const close = vi.fn((input: unknown) =>
    input === undefined
      ? Promise.reject(new Error("missing input"))
      : options.persistenceError === undefined
        ? Promise.resolve(settled)
        : Promise.reject(options.persistenceError),
  );
  const persistence = {
    findReplay: () => Promise.resolve(options.replayed === true ? settled : undefined),
    close,
  } as unknown as PostgresPositionClosePersistence;
  const service = new PositionCloseService(
    runtime,
    marketData,
    liveRisk,
    persistence,
    {
      spreadMarkupPoints: options.spread ?? "0",
      adverseSlippagePoints: options.slippage ?? "0",
      commission: "0",
    },
    { now: () => AT },
  );
  const command = (reason: string, fence: boolean | typeof FENCE = true) =>
    ({
      accountId: ACCOUNT_ID,
      positionId: position.id,
      clientCommandId: `lifecycle-liquidation:i:${position.id}:1`,
      volume: "1",
      reason,
      ...(fence === false ? {} : { lifecycleFence: fence === true ? FENCE : fence }),
      occurredAt: AT,
    }) as unknown as Parameters<PositionCloseService["close"]>[0];
  return { service, command, lanes, close, rehydrate, rehydrateFriday, requireTradableQuote };
}

describe("PositionCloseService lifecycle liquidation lane (P4D 5.1)", () => {
  it("exports exactly the three lifecycle reasons", () => {
    expect([...LIFECYCLE_LIQUIDATION_REASONS].sort()).toEqual([...LIFECYCLE_REASONS].sort());
  });

  it.each(LIFECYCLE_REASONS)(
    "CS-1 %s selects the lifecycle lane and no other lane",
    async (reason) => {
      const h = lifecycleHarness();
      await h.service.close(h.command(reason));
      expect(h.lanes.executeLifecycleRecoveryAccountCommand).toHaveBeenCalledTimes(1);
      expect(h.lanes.executeAccountCommand).not.toHaveBeenCalled();
      expect(h.lanes.executeNewsRecoveryAccountCommand).not.toHaveBeenCalled();
      expect(h.lanes.executeFridayRecoveryAccountCommand).not.toHaveBeenCalled();
      expect(h.lanes.executeTerminalRecoveryAccountCommand).not.toHaveBeenCalled();
      expect(h.close).toHaveBeenCalledWith(
        expect.objectContaining({ reason, lifecycleFence: FENCE }),
      );
    },
  );

  it.each(["MANUAL", "FRIDAY_SESSION_CLOSE", "BREACH_LIQUIDATION", "NEWS_WINDOW"] as const)(
    "CS-1 the %s reason never selects the lifecycle lane",
    async (reason) => {
      const h = lifecycleHarness({ status: "ACTIVE" });
      await h.service.close({ ...h.command(reason, false) });
      expect(h.lanes.executeLifecycleRecoveryAccountCommand).not.toHaveBeenCalled();
      expect(h.close).toHaveBeenCalledWith(expect.not.objectContaining({ lifecycleFence: FENCE }));
    },
  );

  it("CS-2 a lifecycle reason without a fence is INVALID_CLOSE", () => {
    const h = lifecycleHarness();
    expect(() => h.service.close(h.command("ACCOUNT_TERMINATION", false))).toThrow(
      expect.objectContaining({ code: "INVALID_CLOSE" }),
    );
    expect(h.close).not.toHaveBeenCalled();
  });

  it("CS-2 a fence with MANUAL (or no reason) is INVALID_CLOSE", () => {
    const h = lifecycleHarness();
    expect(() => h.service.close(h.command("MANUAL"))).toThrow(
      expect.objectContaining({ code: "INVALID_CLOSE" }),
    );
    const noReason: Record<string, unknown> = { ...h.command("MANUAL") };
    delete noReason["reason"];
    expect(() =>
      h.service.close(noReason as unknown as Parameters<PositionCloseService["close"]>[0]),
    ).toThrow(expect.objectContaining({ code: "INVALID_CLOSE" }));
    expect(h.close).not.toHaveBeenCalled();
  });

  it.each(LIFECYCLE_REASONS)(
    "CS-2 %s together with an accepted-tick capability is INVALID_CLOSE",
    (reason) => {
      const h = lifecycleHarness();
      expect(() => h.service.close(h.command(reason), { tick: true })).toThrow(
        expect.objectContaining({ code: "INVALID_CLOSE" }),
      );
      expect(h.lanes.executeAcceptedTickAccountCommand).not.toHaveBeenCalled();
      expect(h.close).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["ACTIVE", true],
    ["LOCKED", true],
    ["BREACH_PROCESSING", false],
    ["FAILED", false],
  ] as const)("CS-3 status %s admitted=%s", async (status, admitted) => {
    const h = lifecycleHarness({ status });
    const result = h.service.close(h.command("ACCOUNT_TERMINATION"));
    if (admitted) {
      await expect(result).resolves.toMatchObject({ executionId: "execution-1" });
    } else {
      await expect(result).rejects.toMatchObject({ code: "ACCOUNT_NOT_ACTIVE" });
      expect(h.close).not.toHaveBeenCalled();
    }
  });

  it("CS-3 LOCKED stays refused for ordinary reasons", async () => {
    const h = lifecycleHarness({ status: "LOCKED" });
    await expect(h.service.close(h.command("MANUAL", false))).rejects.toMatchObject({
      code: "ACCOUNT_NOT_ACTIVE",
    });
  });

  it.each(
    (["BUY", "SELL"] as const).flatMap((side) =>
      LIFECYCLE_REASONS.map((reason) => [side, reason] as const),
    ),
  )("CS-4 a %s position closes on the same price as MANUAL for %s", async (side, reason) => {
    const lifecycle = lifecycleHarness({ side, spread: "0.00002", slippage: "0.00001" });
    const manual = lifecycleHarness({ side, spread: "0.00002", slippage: "0.00001" });
    await lifecycle.service.close(lifecycle.command(reason));
    await manual.service.close(manual.command("MANUAL", false));
    const a = lifecycle.close.mock.calls[0]![0] as Record<string, unknown>;
    const b = manual.close.mock.calls[0]![0] as Record<string, unknown>;
    for (const key of [
      "executionPrice",
      "baseExecutionPrice",
      "effectiveBid",
      "effectiveAsk",
      "grossRealizedPnl",
      "spreadMarkupPoints",
      "slippagePoints",
    ])
      expect(a[key]).toBe(b[key]);
    // Spread markup and adverse slippage are applied: a BUY closes below the bid, a SELL above the ask.
    const price = Number(a["executionPrice"]);
    if (side === "BUY") expect(price).toBeLessThan(1.2);
    else expect(price).toBeGreaterThan(1.2002);
  });

  it.each(["none", "untimestamped"] as const)(
    "CS-5 quote %s throws FEED_UNAVAILABLE and persistence is not called",
    async (quote) => {
      const h = lifecycleHarness({ quote });
      await expect(h.service.close(h.command("SUBSCRIPTION_EXPIRY"))).rejects.toMatchObject({
        code: "FEED_UNAVAILABLE",
      });
      expect(h.close).not.toHaveBeenCalled();
    },
  );

  it.each(LIFECYCLE_REASONS)(
    "CS-6 a replayed %s result reconciles through the terminal lane",
    async (reason) => {
      const h = lifecycleHarness({ replayed: true });
      await expect(h.service.close(h.command(reason))).resolves.toMatchObject({
        replayed: true,
      });
      expect(h.rehydrateFriday).toHaveBeenCalledWith(ACCOUNT_ID);
      expect(h.rehydrate).not.toHaveBeenCalled();
      expect(h.close).not.toHaveBeenCalled();
    },
  );

  it("CS-7 LIFECYCLE_AUTHORITY_LOST from persistence keeps its code", async () => {
    const h = lifecycleHarness({
      persistenceError: new PositionClosePersistenceError("LIFECYCLE_AUTHORITY_LOST", "lost"),
    });
    const error: unknown = await h.service
      .close(h.command("EVALUATION_QUALIFICATION"))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PositionCloseError);
    expect(error).toMatchObject({ code: "LIFECYCLE_AUTHORITY_LOST" });
  });

  it("static: no presentation or realtime handler can name a lifecycle reason or fence", () => {
    const modules = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const files: string[] = [];
    const walk = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith(".ts") && !path.endsWith(".test.ts")) files.push(path);
      }
    };
    for (const module of readdirSync(modules)) {
      const presentation = join(modules, module, "presentation");
      try {
        if (statSync(presentation).isDirectory()) walk(presentation);
      } catch {
        // module without a presentation layer
      }
    }
    walk(join(modules, "realtime"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(
        /SUBSCRIPTION_EXPIRY|EVALUATION_QUALIFICATION|ACCOUNT_TERMINATION|lifecycleFence|LIFECYCLE_LIQUIDATION_REASONS/,
      );
    }
  });
});
