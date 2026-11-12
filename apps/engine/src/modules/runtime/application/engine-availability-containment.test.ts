import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createLaunchSymbolRegistry, MockMarketDataProvider } from "@propfirm/providers";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { describe, expect, it } from "vitest";
import { AcceptedTickPipeline, EngineMarketData } from "../../market-data/application/index.js";
import { QuoteStore } from "../../market-data/domain/index.js";
import { PositionCloseService } from "../../orders/application/position-close-service.js";
import { PositionProtectionService } from "../../orders/application/position-protection-service.js";
import { InMemoryProtectionTriggers } from "../../orders/application/protection-trigger.fixture.js";
import {
  PositionClosePersistenceError,
  type PositionCloseInput,
  type PositionCloseResult,
  type PostgresPositionClosePersistence,
} from "../../orders/infrastructure/postgres-position-close-persistence.js";
import { InMemoryRiskObligations } from "../../risk/application/risk-obligation.fixture.js";
import type { ClaimChallengeTerminalBreachInput } from "../../risk/application/ports.js";
import { LiveRiskService, UtcEvaluationCalendar } from "../../risk/index.js";
import { createHydratedAccountFixture } from "../domain/engine-hot-state.fixture.js";
import type { EngineOwnedAccountStatus, HydratedTradingAccount } from "../domain/index.js";
import { EngineRealtimeSnapshotSource } from "../../realtime/application/engine-realtime-snapshot-source.js";
import { createEngineHealthHandler } from "../presentation/engine-health-handler.js";
import { EngineRuntime, EngineRuntimeUnavailableError } from "./engine-runtime.js";

// Ported from PV-OPUS-MASTER-AUDIT-001 R1/R1-control/R3/R4. Real Engine classes are composed as
// main.ts wires them; only PostgreSQL is replaced by in-memory durable stores with the same
// replay and flat-proof contracts. PostgreSQL behavior is proven by the integration suites.

const START = new Date("2026-09-10T12:00:00.000Z");
const DAY = "2026-09-10";

interface PositionSpec {
  readonly id: string;
  readonly symbol: string;
  readonly entry: string;
  readonly stopLoss?: string;
}

function account(
  id: string,
  positions: readonly PositionSpec[],
  quarantined = false,
): HydratedTradingAccount {
  const base = createHydratedAccountFixture(id, DAY);
  return {
    ...base,
    balance: "100000",
    equitySnapshot: "100000",
    floatingPnlSnapshot: "0",
    realizedPnlSnapshot: "0",
    usedMarginSnapshot: "0",
    freeMarginSnapshot: "100000",
    pendingOrders: [],
    acceptedOrders: [],
    triggeredOrders: [],
    ruleSnapshot: { dailyLossPercent: "2", overallLossPercent: "4" },
    dailyRiskState: { ...base.dailyRiskState!, dailyFloor: "98000" },
    drawdownState: {
      ...base.drawdownState!,
      highestBalance: "100000",
      currentFloor: "96000",
      rulePercent: "4",
    },
    // A BLOCKED account day is the durable UTC-boundary quarantine; the account stays ACTIVE.
    ...(quarantined
      ? {
          dailyRiskAuthority: {
            startingDay: DAY,
            effectiveDay: DAY,
            status: "BLOCKED",
            historyIssue: { reason: "BOUNDARY_QUOTE_MISSING", day: DAY },
          },
        }
      : {}),
    positions: positions.map((spec) => ({
      id: spec.id,
      tradingAccountId: id,
      symbol: spec.symbol,
      side: "BUY" as const,
      openVolume: "1",
      initialVolume: "1",
      entryPrice: spec.entry,
      requiredMargin: "1000",
      stopLoss: spec.stopLoss ?? null,
      takeProfit: null,
      status: "OPEN" as const,
      version: 0n,
    })),
  };
}

/** Durable close store with the production replay contract keyed by (account, command). */
class InMemoryPositionCloses {
  readonly settled = new Map<string, PositionCloseResult>();
  readonly balances = new Map<string, string>();
  readonly lifecycle = new Map<string, { status: EngineOwnedAccountStatus; version: bigint }>();

  constructor(private readonly triggers: InMemoryProtectionTriggers) {}

  findReplay(accountId: string, clientCommandId: string): Promise<PositionCloseResult | undefined> {
    const previous = this.settled.get(`${accountId}:${clientCommandId}`);
    return Promise.resolve(previous === undefined ? undefined : { ...previous, replayed: true });
  }

  close(input: PositionCloseInput): Promise<PositionCloseResult> {
    const key = `${input.accountId}:${input.clientCommandId}`;
    const previous = this.settled.get(key);
    if (previous !== undefined) return Promise.resolve({ ...previous, replayed: true });
    const position = this.triggers.positions.get(input.positionId);
    if (
      position === undefined ||
      position.status !== "OPEN" ||
      position.version !== input.expectedPositionVersion ||
      !decimalFromString(position.openVolume).equals(input.expectedOpenVolume)
    )
      return Promise.reject(new PositionClosePersistenceError("POSITION_NOT_OPEN", "changed"));
    try {
      input.validateQuote?.();
    } catch {
      return Promise.reject(new PositionClosePersistenceError("FEED_UNAVAILABLE", "stale"));
    }
    const remaining = decimalFromString(position.openVolume).minus(input.volume);
    position.openVolume = decimalToString(remaining);
    position.version += 1n;
    if (remaining.equals(0)) position.status = "CLOSED";
    const balance = decimalToString(
      decimalFromString(this.balances.get(input.accountId) ?? "100000").plus(
        input.grossRealizedPnl,
      ),
    );
    this.balances.set(input.accountId, balance);
    const lifecycle = this.lifecycle.get(input.accountId);
    if (lifecycle !== undefined) lifecycle.version += 1n;
    const result: PositionCloseResult = {
      executionId: input.executionId,
      positionId: input.positionId,
      closedVolume: input.volume,
      remainingVolume: position.openVolume,
      positionVersion: position.version,
      balance,
      realizedPnl: decimalToString(decimalFromString(balance).minus("100000")),
      netRealizedPnl: input.grossRealizedPnl,
      openingRequiredMargin: "1000",
      dailyRiskState: null,
      replayed: false,
    };
    this.settled.set(key, result);
    return Promise.resolve(result);
  }

  executionsFor(positionId: string): readonly PositionCloseResult[] {
    return [...this.settled.values()].filter((result) => result.positionId === positionId);
  }
}

function harness(
  templates: readonly HydratedTradingAccount[],
  dailyRiskRecovery?: {
    recover(): Promise<void>;
    quarantine(issues: unknown): Promise<void>;
    recoverAccount?(accountId: string): Promise<void>;
  },
  maximumPendingRiskObligations?: number,
) {
  let now = new Date(START);
  const clock = { now: () => new Date(now) };
  const provider = new MockMarketDataProvider();
  const registry = createLaunchSymbolRegistry();
  const symbols = registry.entries.map((entry) => entry.canonicalSymbol);
  const triggers = new InMemoryProtectionTriggers();
  for (const template of templates)
    for (const position of template.positions)
      triggers.positions.set(position.id, {
        accountId: template.id,
        accountStatus: template.status,
        symbol: position.symbol,
        side: position.side,
        status: "OPEN",
        openVolume: position.openVolume,
        stopLoss: position.stopLoss,
        takeProfit: position.takeProfit,
        version: position.version,
      });
  const closes = new InMemoryPositionCloses(triggers);
  const database = { healthy: true };
  for (const template of templates)
    closes.lifecycle.set(template.id, { status: template.status, version: template.version });
  // Hydration reflects durable truth, so a reconciliation reload cannot resurrect a close.
  const hydrate = () =>
    structuredClone(templates).map((template) => ({
      ...template,
      ...closes.lifecycle.get(template.id),
      balance: closes.balances.get(template.id) ?? template.balance,
      positions: template.positions.flatMap((position) => {
        const durable = triggers.positions.get(position.id)!;
        return durable.status === "OPEN"
          ? [{ ...position, openVolume: durable.openVolume, version: durable.version }]
          : [];
      }),
    }));
  const marketData = new EngineMarketData({
    provider,
    registry,
    configuredCanonicalSymbols: symbols,
    quoteStore: new QuoteStore({
      canonicalSymbols: symbols,
      staleAfterMillisecondsBySymbol: Object.fromEntries(symbols.map((symbol) => [symbol, 30_000])),
      futureToleranceMilliseconds: 5_000,
      maximumSpreadBasisPoints: "1000",
      maximumJumpBasisPoints: "1000",
    }),
    clock,
    initialRetryMilliseconds: 1_000,
    maximumRetryMilliseconds: 30_000,
    onAcceptedTick: (quote, capability): Promise<void> =>
      pipeline.onAcceptedTick(quote, capability),
  });
  const runtime = new EngineRuntime(
    "containment-test",
    {
      load: () => Promise.resolve({ accounts: hydrate(), hydratedAt: clock.now() }),
      ping: () => Promise.resolve(database.healthy),
    },
    { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
    marketData,
    clock,
    dailyRiskRecovery,
  );
  const breachClaims: ClaimChallengeTerminalBreachInput[] = [];
  const riskObligations = new InMemoryRiskObligations();
  const liveRisk = new LiveRiskService({
    runtime,
    marketData,
    brokerCalendar: new UtcEvaluationCalendar(),
    dailyRollover: {
      execute: () => Promise.reject(new Error("rollover is not expected in this composition")),
    },
    // Version-guarded durable claim, as the challenge persistence enforces it.
    breachClaim: {
      execute: (input) => {
        const lifecycle = closes.lifecycle.get(input.tradingAccountId)!;
        if (lifecycle.status !== "ACTIVE" || lifecycle.version !== input.lifecycleVersion)
          return Promise.reject(new Error("CHALLENGE_RISK_NOT_ELIGIBLE"));
        breachClaims.push(input);
        lifecycle.status = "BREACH_PROCESSING";
        lifecycle.version += 1n;
        return Promise.resolve({
          claimed: true,
          breach: {
            riskBreachId: input.riskBreachId,
            tradingAccountId: input.tradingAccountId,
            lifecycleVersion: input.lifecycleVersion,
            breachKey: `${input.tradingAccountId}:${input.lifecycleVersion}:TERMINAL`,
            ruleType: input.evaluation.type,
            status: "CLAIMED",
            evidence: input.evidence,
            detectedAt: input.detectedAt,
            finalizedAt: null,
          },
        });
      },
    },
    clock,
    createId: randomUUID,
    obligations: riskObligations,
    ...(maximumPendingRiskObligations === undefined ? {} : { maximumPendingRiskObligations }),
  });
  runtime.useAccountRiskFence(liveRisk);
  runtime.registerRecoveryParticipant(liveRisk);
  const close = new PositionCloseService(
    runtime,
    marketData,
    liveRisk,
    closes as unknown as PostgresPositionClosePersistence,
    { spreadMarkupPoints: "0", adverseSlippagePoints: "0", commission: "0" },
    clock,
  );
  const protection = new PositionProtectionService(runtime, close, triggers, {
    quotes: marketData,
    clock,
  });
  runtime.registerRecoveryParticipant(protection);
  const pipeline = new AcceptedTickPipeline({
    pendingTriggers: { onAcceptedTick: () => Promise.resolve() },
    executionRecovery: { recoverAcceptedTick: () => Promise.resolve() },
    positionProtection: protection,
    liveRisk,
    realtime: {
      publishAccountRisk: () => undefined,
      publishAccountStatus: () => undefined,
      publishRiskBreach: () => undefined,
      publishQuote: () => undefined,
    },
  });
  const emit = async (
    symbol: string,
    bid: string,
    ask: string,
    marketState?: "OPEN" | "CLOSED" | "SUSPENDED",
  ) => {
    let error: unknown;
    try {
      await provider.emitTick({
        symbol,
        rawSymbol: symbol,
        bid,
        ask,
        providerTimestamp: now.toISOString(),
        receivedTimestamp: now.toISOString(),
        ...(marketState === undefined ? {} : { marketState }),
      });
    } catch (caught: unknown) {
      error = caught;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    return error;
  };
  const healthy = () =>
    expect(marketData.status()).toMatchObject({
      accepting: true,
      processingHealthy: true,
      statistics: expect.objectContaining({ processingFailures: 0 }) as unknown,
    });
  return {
    breachClaims,
    close,
    closes,
    database,
    emit,
    healthy,
    liveRisk,
    marketData,
    protection,
    provider,
    riskObligations,
    runtime,
    triggers,
    advance: (milliseconds: number) => {
      now = new Date(now.getTime() + milliseconds);
    },
  };
}

const accountRefusal = (reason: string) =>
  expect.objectContaining({ reason, scope: "ACCOUNT" }) as unknown as Error;

async function startReady(
  test: ReturnType<typeof harness>,
  quotes: readonly (readonly [string, string, string])[],
) {
  await test.runtime.start();
  for (const [symbol, bid, ask] of quotes)
    expect(await test.emit(symbol, bid, ask)).toBeUndefined();
  await test.runtime.refreshReadiness();
  expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
}

describe("Engine availability containment (PV-BUG-001 regressions)", () => {
  it("R1: an unrelated stale symbol neither halts the Engine nor delays a healthy account's SL", async () => {
    const test = harness([
      account("eurusd-trader", [
        { id: "p-eur", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" },
      ]),
      account("us500-trader", [{ id: "p-spx", symbol: "US500", entry: "5000.00" }]),
    ]);
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["US500", "5000.00", "5000.50"],
    ]);

    test.advance(31_000);
    expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();
    await test.runtime.refreshReadiness();
    // PV-BUG-002: only the account that depends on US500 loses risk readiness.
    expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    expect(() => test.runtime.assertAccountReadyForNewExposure("eurusd-trader")).not.toThrow();
    expect(() => test.runtime.assertAccountReadyForNewExposure("us500-trader")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );

    // PV-BUG-001: the touch is latched durably and settles at once at the genuine EURUSD bid.
    expect(await test.emit("EURUSD", "1.09850", "1.09860")).toBeUndefined();
    test.healthy();
    expect(test.triggers.records.get("eurusd-trader:p-eur")).toMatchObject({
      status: "COMPLETED",
      obligation: {
        evidence: { reason: "STOP_LOSS", protectionLevel: "1.09900", quote: { bid: "1.0985" } },
      },
    });
    expect(test.closes.executionsFor("p-eur")).toHaveLength(1);
    expect(test.closes.balances.get("eurusd-trader")).toBe("99850");
    expect(test.liveRisk.statistics().observations).toBe(0);

    // The stale account recovers only through its own fresh current-feed quote.
    expect(await test.emit("US500", "4990.00", "4990.50")).toBeUndefined();
    expect(() => test.runtime.assertAccountReadyForNewExposure("us500-trader")).not.toThrow();
  });

  it("latches an SL whose close needs a stale conversion and settles at a fresh price later", async () => {
    const test = harness([
      account("gbp-cross", [
        { id: "p-cross", symbol: "EURGBP", entry: "0.86000", stopLoss: "0.85900" },
      ]),
    ]);
    await startReady(test, [
      ["EURGBP", "0.86000", "0.86010"],
      ["GBPUSD", "1.25000", "1.25010"],
    ]);
    test.advance(31_000);

    // The P&L conversion quote is stale: nothing can be settled, nothing is fabricated.
    expect(await test.emit("EURGBP", "0.85850", "0.85860")).toBeUndefined();
    test.healthy();
    expect(test.triggers.pending()).toEqual(["gbp-cross:p-cross"]);
    expect(test.closes.executionsFor("p-cross")).toEqual([]);
    expect(test.runtime.hotState!.requireAccount("gbp-cross").riskAvailability).toBe("UNAVAILABLE");

    // Rebound, then the conversion returns: the obligation closes once at the fresh bid.
    expect(await test.emit("EURGBP", "0.86100", "0.86110")).toBeUndefined();
    expect(test.triggers.pending()).toEqual(["gbp-cross:p-cross"]);
    expect(await test.emit("GBPUSD", "1.25000", "1.25010")).toBeUndefined();
    test.healthy();
    expect(test.triggers.pending()).toEqual([]);
    expect(test.closes.executionsFor("p-cross")).toHaveLength(1);
    // (0.86100 - 0.86000) * 100000 GBP converted at the GBPUSD bid 1.25 = +125 USD.
    expect(test.closes.balances.get("gbp-cross")).toBe("100125");
  });

  it("R1-control: the same SL touch settles immediately when its quotes are fresh", async () => {
    const test = harness([
      account("eurusd-trader", [
        { id: "p-eur", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" },
      ]),
    ]);
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);
    test.advance(31_000);

    expect(await test.emit("EURUSD", "1.09850", "1.09860")).toBeUndefined();
    test.healthy();
    expect(test.closes.executionsFor("p-eur")).toHaveLength(1);
    expect(test.closes.balances.get("eurusd-trader")).toBe("99850");
    expect(test.triggers.pending()).toEqual([]);
  });

  it("R4: an SL touch during RECONCILING is deferred and settles once after the pass", async () => {
    let releaseRecovery!: () => void;
    let recoveries = 0;
    const test = harness(
      [
        account("eurusd-trader", [
          { id: "p-eur", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" },
        ]),
      ],
      {
        recover: () =>
          ++recoveries === 1
            ? Promise.resolve()
            : new Promise<void>((resolve) => (releaseRecovery = resolve)),
        quarantine: () => Promise.resolve(),
      },
    );
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);
    const reconciliation = test.runtime.reconcileDailyBoundary();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(test.runtime.status().phase).toBe("RECONCILING");

    expect(await test.emit("EURUSD", "1.09850", "1.09860")).toBeUndefined();
    test.healthy();
    expect(test.triggers.pending()).toEqual(["eurusd-trader:p-eur"]);
    expect(test.closes.executionsFor("p-eur")).toEqual([]);

    releaseRecovery();
    await reconciliation;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    test.healthy();
    expect(test.closes.executionsFor("p-eur")).toHaveLength(1);
    expect(test.triggers.pending()).toEqual([]);
  });

  it("R3: a quarantined account keeps one durable SL obligation; healthy accounts continue", async () => {
    const test = harness([
      account("healthy", [{ id: "p-h", symbol: "EURUSD", entry: "1.10000" }]),
      account(
        "quarantined",
        [{ id: "p-q", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" }],
        true,
      ),
    ]);
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);
    expect(test.runtime.isAccountQuarantined("quarantined")).toBe(true);

    for (let tick = 0; tick < 4; tick += 1) {
      test.advance(1_000);
      expect(await test.emit("EURUSD", tick % 2 ? "1.09850" : "1.09840", "1.09860")).toBe(
        undefined,
      );
    }
    test.healthy();
    expect(test.triggers.captureRequests).toHaveLength(1);
    expect(test.triggers.pending()).toEqual(["quarantined:p-q"]);
    expect(test.closes.executionsFor("p-q")).toEqual([]);

    // Fresh quotes never clear quarantine, and the healthy account keeps trading authority.
    test.advance(60_000);
    expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();
    await test.runtime.refreshReadiness();
    expect(test.runtime.isAccountQuarantined("quarantined")).toBe(true);
    expect(test.runtime.status().ready).toBe(true);
    await expect(
      test.runtime.executeAccountCommand("healthy", () => Promise.resolve("accepted")),
    ).resolves.toBe("accepted");
    expect(() =>
      test.runtime.executeAccountCommand("quarantined", () => Promise.resolve("accepted")),
    ).toThrow("Account is quarantined pending authoritative reconciliation");
    expect(test.triggers.pending()).toEqual(["quarantined:p-q"]);
  });
});

describe("Deferred live-risk containment (PV-BUG-003 regressions)", () => {
  it("R2: a stale unrelated symbol creates no deferred risk work and never halts the Engine", async () => {
    const test = harness([
      account("a1", [{ id: "p1", symbol: "EURUSD", entry: "1.10000" }]),
      account("a2", [{ id: "p2", symbol: "EURUSD", entry: "1.10000" }]),
      account("spx", [{ id: "p3", symbol: "US500", entry: "5000.00" }]),
    ]);
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["US500", "5000.00", "5000.50"],
    ]);
    test.advance(31_000);
    const observedBefore = test.liveRisk.statistics().observations;

    for (let tick = 1; tick <= 200; tick += 1) {
      expect(await test.emit("EURUSD", "1.10000", tick % 2 ? "1.10010" : "1.10011")).toBe(
        undefined,
      );
    }
    test.healthy();
    // Pre-fix this grew 2, 4, 6, ... and halted at its cap; healthy accounts are now evaluated.
    expect(test.liveRisk.pendingRiskObligationCount).toBe(0);
    expect(test.liveRisk.statistics().observations - observedBefore).toBe(0);
    expect(test.runtime.hotState!.requireAccount("a1")).toMatchObject({
      riskAvailability: "AVAILABLE",
      equitySnapshot: "100000",
    });
    expect(test.breachClaims).toEqual([]);
  });

  it("claims a healthy account's breach immediately while an unrelated symbol is stale", async () => {
    const test = harness([
      account("a1", [{ id: "p1", symbol: "EURUSD", entry: "1.10000" }]),
      account("spx", [{ id: "p3", symbol: "US500", entry: "5000.00" }]),
    ]);
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["US500", "5000.00", "5000.50"],
    ]);
    test.advance(31_000);

    expect(await test.emit("EURUSD", "1.07900", "1.07910")).toBeUndefined();
    test.healthy();
    expect(test.breachClaims).toHaveLength(1);
    expect(test.riskObligations.statuses()).toEqual([]);
    expect(test.runtime.hotState!.requireAccount("a1").status).toBe("BREACH_PROCESSING");
  });

  it("bounds RECONCILING observations and claims the observed breach exactly once afterwards", async () => {
    let releaseRecovery!: () => void;
    let recoveries = 0;
    const test = harness(
      [
        account("a1", [{ id: "p1", symbol: "EURUSD", entry: "1.10000" }]),
        account("a2", [{ id: "p2", symbol: "XAUUSD", entry: "2000.00" }]),
      ],
      {
        recover: () =>
          ++recoveries === 1
            ? Promise.resolve()
            : new Promise<void>((resolve) => (releaseRecovery = resolve)),
        quarantine: () => Promise.resolve(),
      },
    );
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["XAUUSD", "2000.00", "2000.30"],
    ]);
    const reconciliation = test.runtime.reconcileDailyBoundary();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(test.runtime.status().phase).toBe("RECONCILING");

    for (let tick = 1; tick <= 100; tick += 1)
      expect(await test.emit("EURUSD", "1.10000", tick % 2 ? "1.10010" : "1.10011")).toBe(
        undefined,
      );
    expect(test.liveRisk.pendingRiskObligationCount).toBe(0);
    // Complete adverse snapshot: equity 97900 <= the 98000 daily floor.
    expect(await test.emit("EURUSD", "1.07900", "1.07910")).toBeUndefined();
    test.healthy();
    expect(test.liveRisk.pendingBreachClaim("a1")).toBe(true);
    expect(test.riskObligations.statuses()).toEqual(["IN_PROGRESS"]);
    expect(test.breachClaims).toEqual([]);
    // The healthy recovery quote cannot erase the earlier complete adverse observation.
    for (let tick = 1; tick <= 100; tick += 1)
      expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();
    expect(test.liveRisk.pendingRiskObligationCount).toBe(1);
    expect(test.riskObligations.statuses()).toEqual(["IN_PROGRESS"]);

    releaseRecovery();
    await reconciliation;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    expect(test.breachClaims).toHaveLength(1);
    expect(test.breachClaims[0]).toMatchObject({
      tradingAccountId: "a1",
      evidence: { observedEquity: "97900", brokerTradingDay: DAY },
    });
    expect(test.riskObligations.statuses()).toEqual(["COMPLETED"]);
    expect(test.runtime.hotState!.requireAccount("a2").status).toBe("ACTIVE");

    // Quote health never reverses a durable breach.
    expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();
    await test.runtime.refreshReadiness();
    expect(test.runtime.hotState!.requireAccount("a1").status).toBe("BREACH_PROCESSING");
    test.healthy();
  });
});

describe("Market readiness isolation (PV-BUG-002 regressions)", () => {
  it("contains a missing conversion quote to the account that needs it", async () => {
    const test = harness([
      account("cross", [{ id: "p-x", symbol: "EURGBP", entry: "0.86000" }]),
      account("direct", [{ id: "p-d", symbol: "EURUSD", entry: "1.10000" }]),
    ]);
    await startReady(test, [
      ["EURGBP", "0.86000", "0.86010"],
      ["GBPUSD", "1.25000", "1.25010"],
      ["EURUSD", "1.10000", "1.10010"],
    ]);
    test.advance(31_000);
    expect(await test.emit("EURGBP", "0.86000", "0.86010")).toBeUndefined();
    expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();

    test.healthy();
    expect(test.runtime.hotState!.requireAccount("cross").riskAvailability).toBe("UNAVAILABLE");
    expect(test.runtime.hotState!.requireAccount("direct").riskAvailability).toBe("AVAILABLE");
    expect(() => test.runtime.assertAccountReadyForNewExposure("cross")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );
    expect(() => test.runtime.assertAccountReadyForNewExposure("direct")).not.toThrow();
    // A direct-USD account cannot open a cross without that cross's conversion either.
    expect(() => test.runtime.assertAccountReadyForNewExposure("direct", "EURGBP")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );

    expect(await test.emit("GBPUSD", "1.25000", "1.25010")).toBeUndefined();
    expect(test.runtime.hotState!.requireAccount("cross").riskAvailability).toBe("AVAILABLE");
    expect(() => test.runtime.assertAccountReadyForNewExposure("cross")).not.toThrow();
  });

  it.each(["CLOSED", "SUSPENDED"] as const)(
    "never executes or triggers on a fresh provider %s quote",
    async (marketState) => {
      const test = harness([
        account("trader", [
          { id: "p-eur", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" },
        ]),
      ]);
      await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);

      expect(await test.emit("EURUSD", "1.09800", "1.09810", marketState)).toBeUndefined();
      test.healthy();
      expect(test.marketData.symbolAvailability("EURUSD")).toBe("MARKET_CLOSED");
      expect(test.triggers.captureRequests).toEqual([]);
      expect(() => test.runtime.assertAccountReadyForNewExposure("trader")).toThrow(
        accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
      );
      await expect(
        test.close.close({
          accountId: "trader",
          positionId: "p-eur",
          clientCommandId: "manual-closed",
          volume: "1",
          reason: "MANUAL",
        }),
      ).rejects.toMatchObject({ code: "FEED_UNAVAILABLE" });
      expect(test.closes.executionsFor("p-eur")).toEqual([]);

      // A fresh OPEN quote restores the symbol; the stop then triggers on genuine evidence.
      test.advance(1_000);
      expect(await test.emit("EURUSD", "1.09850", "1.09860", "OPEN")).toBeUndefined();
      expect(test.marketData.symbolAvailability("EURUSD")).toBeNull();
      expect(test.closes.executionsFor("p-eur")).toHaveLength(1);
      expect(test.closes.balances.get("trader")).toBe("99850");
    },
  );

  it("never executes on an abnormal spread or on a prior feed instance after reconnect", async () => {
    const test = harness([
      account("trader", [{ id: "p-eur", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" }]),
    ]);
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);

    expect(await test.emit("EURUSD", "1.00000", "1.20000")).toBeUndefined();
    expect(test.marketData.symbolAvailability("EURUSD")).toBe("UNSAFE_SPREAD");
    expect(test.triggers.captureRequests).toEqual([]);
    expect(() => test.runtime.assertAccountReadyForNewExposure("trader")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );

    test.advance(1_000);
    expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();
    expect(test.marketData.symbolAvailability("EURUSD")).toBeNull();
    test.provider.simulateRecovering();
    test.provider.simulateReconnect();
    await test.runtime.refreshReadiness();
    // Shared authority resumes on the new feed identity; the old feed's quote is not executable.
    expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    expect(test.marketData.symbolAvailability("EURUSD")).toBe("CURRENT_FEED_QUOTE_MISSING");
    expect(() => test.runtime.assertAccountReadyForNewExposure("trader")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );
    test.advance(1_000);
    expect(await test.emit("EURUSD", "1.09850", "1.09860")).toBeUndefined();
    expect(test.closes.executionsFor("p-eur")).toHaveLength(1);
    test.healthy();
  });

  it("keeps a valid manual reduction available while another dependency is stale", async () => {
    const test = harness([
      account("mixed", [
        { id: "p-eur", symbol: "EURUSD", entry: "1.10000" },
        { id: "p-spx", symbol: "US500", entry: "5000.00" },
      ]),
    ]);
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["US500", "5000.00", "5000.50"],
    ]);
    test.advance(31_000);
    expect(await test.emit("EURUSD", "1.10100", "1.10110")).toBeUndefined();

    expect(() => test.runtime.assertAccountReadyForNewExposure("mixed")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );
    await expect(
      test.close.close({
        accountId: "mixed",
        positionId: "p-eur",
        clientCommandId: "manual-reduce",
        volume: "1",
        reason: "MANUAL",
      }),
    ).resolves.toMatchObject({ remainingVolume: "0", replayed: false });
    expect(test.closes.balances.get("mixed")).toBe("100100");
    // The settlement is not reported as failed because US500 is stale; risk stays unavailable.
    expect(test.runtime.hotState!.requireAccount("mixed").riskAvailability).toBe("UNAVAILABLE");
  });

  it("keeps shared database authority loss globally fail-closed without losing obligations", async () => {
    const test = harness([
      account("healthy", [{ id: "p-h", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" }]),
    ]);
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);

    test.database.healthy = false;
    await test.runtime.refreshReadiness();
    expect(() => test.runtime.executeAccountCommand("healthy", () => Promise.resolve())).toThrow(
      expect.objectContaining({
        reason: "DATABASE_UNHEALTHY",
        scope: "GLOBAL",
      }) as unknown,
    );
    expect(await test.emit("EURUSD", "1.09850", "1.09860")).toBeUndefined();
    expect(test.triggers.pending()).toEqual(["healthy:p-h"]);
    expect(test.closes.executionsFor("p-h")).toEqual([]);

    test.database.healthy = true;
    await test.runtime.refreshReadiness();
    expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    await test.protection.drainAll();
    expect(test.closes.executionsFor("p-h")).toHaveLength(1);
    test.healthy();
  });
});

describe("Live-risk quote authority (PV-FINAL-P0-001 regressions)", () => {
  function riskPair() {
    return harness([
      account("eur", [{ id: "p-eur", symbol: "EURUSD", entry: "1.10000" }]),
      account("gold", [{ id: "p-xau", symbol: "XAUUSD", entry: "2000.00" }]),
    ]);
  }

  function expectNoRiskDecision(
    test: ReturnType<typeof harness>,
    accountId: string,
    equitySnapshot = "100000",
  ) {
    expect(test.breachClaims).toEqual([]);
    expect(test.riskObligations.captures).toEqual([]);
    expect(test.liveRisk.pendingBreachClaim(accountId)).toBe(false);
    expect(test.runtime.hotState!.requireAccount(accountId)).toMatchObject({
      status: "ACTIVE",
      equitySnapshot,
      riskAvailability: "UNAVAILABLE",
    });
    expect(() => test.runtime.assertAccountReadyForNewExposure(accountId)).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );
  }

  it.each(["CLOSED", "SUSPENDED"] as const)(
    "a breach-decisive fresh %s quote neither prices equity nor claims a breach",
    async (marketState) => {
      const test = riskPair();
      await startReady(test, [
        ["EURUSD", "1.10000", "1.10010"],
        ["XAUUSD", "2000.00", "2000.30"],
      ]);

      // The independent reproduction: equity would be 94000, far below the 98000 floor.
      expect(await test.emit("EURUSD", "1.04000", "1.04010", marketState)).toBeUndefined();
      test.healthy();
      expectNoRiskDecision(test, "eur");

      // The unrelated healthy account keeps evaluating and keeps new-exposure authority.
      expect(await test.emit("XAUUSD", "2001.00", "2001.30")).toBeUndefined();
      expect(test.runtime.hotState!.requireAccount("gold").riskAvailability).toBe("AVAILABLE");
      expect(() => test.runtime.assertAccountReadyForNewExposure("gold")).not.toThrow();
      expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });

      // A fresh OPEN quote restores evaluation; a later genuine adverse quote still breaches.
      test.advance(1_000);
      expect(await test.emit("EURUSD", "1.10000", "1.10010", "OPEN")).toBeUndefined();
      expect(test.runtime.hotState!.requireAccount("eur")).toMatchObject({
        riskAvailability: "AVAILABLE",
        status: "ACTIVE",
      });
      expect(() => test.runtime.assertAccountReadyForNewExposure("eur")).not.toThrow();
      test.advance(1_000);
      expect(await test.emit("EURUSD", "1.07900", "1.07910", "OPEN")).toBeUndefined();
      test.healthy();
      expect(test.breachClaims).toHaveLength(1);
      expect(test.breachClaims[0]).toMatchObject({
        tradingAccountId: "eur",
        evidence: { observedEquity: "97900" },
      });
      expect(test.runtime.hotState!.requireAccount("eur").status).toBe("BREACH_PROCESSING");
    },
  );

  it("a closed conversion quote leaves a cross account unpriced while its instrument is open", async () => {
    const test = harness([
      account("cross", [{ id: "p-x", symbol: "EURGBP", entry: "0.86000" }]),
      account("direct", [{ id: "p-d", symbol: "EURUSD", entry: "1.10000" }]),
    ]);
    await startReady(test, [
      ["EURGBP", "0.86000", "0.86010"],
      ["GBPUSD", "1.25000", "1.25010"],
      ["EURUSD", "1.10000", "1.10010"],
    ]);

    // An open, executable move leaves the cross account priced just above its 98000 floor.
    expect(await test.emit("EURGBP", "0.84500", "0.84510", "OPEN")).toBeUndefined();
    expect(test.runtime.hotState!.requireAccount("cross")).toMatchObject({
      riskAvailability: "AVAILABLE",
      equitySnapshot: "98124.85",
    });
    // Breach-decisive only if the closed conversion were trusted: 1500 GBP at the 1.4001 ask = 2100.15 USD.
    expect(await test.emit("GBPUSD", "1.40000", "1.40010", "CLOSED")).toBeUndefined();
    test.healthy();
    expectNoRiskDecision(test, "cross", "98124.85");
    expect(test.runtime.hotState!.requireAccount("direct").riskAvailability).toBe("AVAILABLE");

    test.advance(1_000);
    expect(await test.emit("GBPUSD", "1.25000", "1.25010", "OPEN")).toBeUndefined();
    expect(test.runtime.hotState!.requireAccount("cross")).toMatchObject({
      riskAvailability: "AVAILABLE",
      equitySnapshot: "98124.85",
    });
    expect(test.breachClaims).toEqual([]);
  });

  it("an abnormal-spread quote is never risk evidence", async () => {
    const test = riskPair();
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["XAUUSD", "2000.00", "2000.30"],
    ]);
    // Bid 1.079 would breach; the 11% spread exceeds the 1000bp safety limit.
    expect(await test.emit("EURUSD", "1.07900", "1.20000")).toBeUndefined();
    test.healthy();
    expect(test.marketData.symbolAvailability("EURUSD")).toBe("UNSAFE_SPREAD");
    expectNoRiskDecision(test, "eur");
  });

  it("an old-feed or stale callback quote is never risk evidence, even under observation", async () => {
    const test = riskPair();
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["XAUUSD", "2000.00", "2000.30"],
    ]);
    const adverse = {
      symbol: "EURUSD",
      rawSymbol: "EURUSD",
      bid: "1.04000",
      ask: "1.04010",
      providerId: "mock",
      providerTimestamp: START.toISOString(),
      receivedTimestamp: START.toISOString(),
      normalizedSequence: 999n,
      qualityFlags: Object.freeze([]),
    };

    // Stale: the callback quote is older than the symbol's freshness window.
    test.advance(31_000);
    await test.liveRisk.onAcceptedTick(
      { ...adverse, feedInstanceId: test.provider.status().feedInstanceId! },
      {},
    );
    expectNoRiskDecision(test, "eur");

    // Old feed: a quote from the replaced feed instance, with a current timestamp.
    test.provider.simulateRecovering();
    test.provider.simulateReconnect();
    await test.runtime.refreshReadiness();
    await test.liveRisk.onAcceptedTick(
      {
        ...adverse,
        feedInstanceId: "replaced-feed",
        receivedTimestamp: new Date(START.getTime() + 31_000).toISOString(),
      },
      {},
    );
    expectNoRiskDecision(test, "eur");
    test.healthy();
  });
});

describe("Account risk fence semantics", () => {
  async function fenced() {
    const test = harness([
      account("claim-pending", [{ id: "p1", symbol: "EURUSD", entry: "1.10000" }]),
      account("risk-unavailable", [{ id: "p2", symbol: "EURUSD", entry: "1.10000" }]),
      account("healthy", [{ id: "p3", symbol: "EURUSD", entry: "1.10000" }]),
    ]);
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);
    test.runtime.useAccountRiskFence({
      pendingBreachClaim: (accountId) => accountId === "claim-pending",
      newExposureRestriction: (accountId) =>
        accountId === "claim-pending"
          ? "RISK_OBLIGATION_PENDING"
          : accountId === "risk-unavailable"
            ? "ACCOUNT_RISK_UNAVAILABLE"
            : null,
    });
    return test;
  }

  const refusal = (reason: string) =>
    expect.objectContaining({ reason, scope: "ACCOUNT" }) as unknown as Error;

  it("a pending breach claim fences every version-changing command except its own claim", async () => {
    const test = await fenced();
    expect(() =>
      test.runtime.executeAccountCommand("claim-pending", () => Promise.resolve()),
    ).toThrow(refusal("RISK_OBLIGATION_PENDING"));
    expect(() =>
      test.runtime.executeFridayRecoveryAccountCommand("claim-pending", () => Promise.resolve()),
    ).toThrow(EngineRuntimeUnavailableError);
    await expect(
      test.runtime.executeRiskClaimAccountCommand("claim-pending", () =>
        Promise.resolve("claimed"),
      ),
    ).resolves.toBe("claimed");
    await expect(
      test.runtime.executeAccountCommand("healthy", () => Promise.resolve("ok")),
    ).resolves.toBe("ok");
  });

  it("unavailable risk evidence fences only risk-increasing admission", async () => {
    const test = await fenced();
    // Risk-reducing and maintenance commands remain available.
    await expect(
      test.runtime.executeAccountCommand("risk-unavailable", () => Promise.resolve("close")),
    ).resolves.toBe("close");
    expect(() => test.runtime.assertAccountReadyForNewExposure("risk-unavailable")).toThrow(
      refusal("ACCOUNT_RISK_UNAVAILABLE"),
    );
    // Order placement: exact replay is served, a new command is refused.
    await expect(
      test.runtime.executeReplaySafeAccountCommand("risk-unavailable", () =>
        Promise.resolve("replayed"),
      ),
    ).resolves.toBe("replayed");
    await expect(
      test.runtime.executeReplaySafeAccountCommand("risk-unavailable", (_account, assertReady) => {
        assertReady();
        return Promise.resolve("placed");
      }),
    ).rejects.toEqual(refusal("ACCOUNT_RISK_UNAVAILABLE"));
    expect(() => test.runtime.assertAccountReadyForNewExposure("healthy")).not.toThrow();
  });
});

async function probe(runtime: EngineRuntime) {
  const server = createServer(
    createEngineHealthHandler(runtime, { serviceName: "engine", appVersion: "test" }),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port.toString()}/ready`);
    const live = await fetch(`http://127.0.0.1:${port.toString()}/live`);
    return {
      status: response.status,
      body: (await response.json()) as Record<string, unknown>,
      live: live.status,
    };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Truthful readiness contracts (PV-FINAL-P1-002 regressions)", () => {
  function pair() {
    return harness([
      account("eur", [{ id: "p-eur", symbol: "EURUSD", entry: "1.10000" }]),
      account("spx", [{ id: "p-spx", symbol: "US500", entry: "5000.00" }]),
    ]);
  }

  it("a no-quote startup is a recovered service, never full trading admission", async () => {
    const test = pair();
    await test.runtime.start();
    const ready = await probe(test.runtime);
    expect(ready).toMatchObject({
      status: 200,
      live: 200,
      body: {
        status: "ready",
        phase: "READY",
        contract: "engine-readiness/v2",
        readiness: {
          sharedAuthority: true,
          recovery: "COMPLETE",
          tradingAdmission: "UNAVAILABLE",
          executableSymbols: 0,
          unavailableRequiredSymbols: 2,
        },
      },
    });
    expect(() => test.runtime.assertAccountReadyForNewExposure("eur")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );
  });

  it("one unavailable instrument narrows admission to PARTIAL without halting a healthy account", async () => {
    const test = pair();
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["US500", "5000.00", "5000.50"],
    ]);
    test.advance(31_000);
    expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();

    const ready = await probe(test.runtime);
    expect(ready.status).toBe(200);
    expect(ready.body).toMatchObject({
      status: "ready",
      readiness: {
        tradingAdmission: "PARTIAL",
        unavailableRequiredSymbols: 1,
        riskRestrictedAccounts: 1,
      },
    });
    expect(test.runtime.readiness().unavailableRequiredSymbols).toEqual(["US500"]);
    expect(() => test.runtime.assertAccountReadyForNewExposure("eur")).not.toThrow();
    expect(() => test.runtime.assertAccountReadyForNewExposure("spx")).toThrow(
      accountRefusal("ACCOUNT_RISK_UNAVAILABLE"),
    );
    // Realtime keeps publishing the healthy account and marks only the affected one unavailable.
    const realtime = new EngineRealtimeSnapshotSource(test.runtime, test.marketData);
    expect(realtime.riskFreshness("eur").riskAvailability).toBe("AVAILABLE");
    expect(realtime.riskFreshness("spx").riskAvailability).toBe("UNAVAILABLE");
  });

  it("a mandatory recovery failure is 503 across health, admission and realtime", async () => {
    const test = pair();
    test.runtime.registerRecoveryParticipant({
      load: () => Promise.resolve(),
      recover: () => Promise.reject(new Error("fatal recovery drain failure")),
    });
    expect(await test.runtime.start()).toMatchObject({ phase: "RECOVERY_FAILED", ready: false });
    expect(await test.emit("EURUSD", "1.10000", "1.10010")).toBeUndefined();

    const ready = await probe(test.runtime);
    expect(ready).toMatchObject({
      status: 503,
      live: 200,
      body: {
        status: "not-ready",
        phase: "RECOVERY_FAILED",
        readiness: { recovery: "FAILED", tradingAdmission: "UNAVAILABLE" },
      },
    });
    expect(() => test.runtime.executeAccountCommand("eur", () => Promise.resolve())).toThrow(
      expect.objectContaining({ reason: "MANDATORY_RECOVERY_FAILED", scope: "GLOBAL" }) as Error,
    );
    expect(test.runtime.status().realtimeReady).toBe(false);
    const realtime = new EngineRealtimeSnapshotSource(test.runtime, test.marketData);
    expect(realtime.riskFreshness("eur").riskAvailability).toBe("UNAVAILABLE");
  });

  it("provider disconnect is 503; feed replacement and market reopening restore it truthfully", async () => {
    const test = pair();
    await startReady(test, [
      ["EURUSD", "1.10000", "1.10010"],
      ["US500", "5000.00", "5000.50"],
    ]);

    test.provider.simulateRecovering();
    await test.runtime.refreshReadiness();
    expect(await probe(test.runtime)).toMatchObject({
      status: 503,
      body: { phase: "WAITING_FOR_MARKET_DATA", readiness: { sharedAuthority: false } },
    });

    test.provider.simulateReconnect();
    await test.runtime.refreshReadiness();
    // New feed identity: service authority returns, no prior-feed quote is executable.
    expect(await probe(test.runtime)).toMatchObject({
      status: 200,
      body: { readiness: { tradingAdmission: "UNAVAILABLE", executableSymbols: 0 } },
    });

    test.advance(1_000);
    expect(await test.emit("EURUSD", "1.10000", "1.10010", "CLOSED")).toBeUndefined();
    expect(test.marketData.status().symbolStates["EURUSD"]).toBe("CLOSED");
    expect(test.runtime.readiness().executableSymbols).toBe(0);
    test.advance(1_000);
    expect(await test.emit("EURUSD", "1.10000", "1.10010", "OPEN")).toBeUndefined();
    expect(test.marketData.status().symbolStates["EURUSD"]).toBe("LIVE");
    expect(test.runtime.readiness()).toMatchObject({
      executableSymbols: 1,
      tradingAdmission: "PARTIAL",
    });
    expect(() => test.runtime.assertAccountReadyForNewExposure("eur")).not.toThrow();
  });
});

describe("Per-account reconciliation in the real composition (R-07)", () => {
  function quarantinedPair() {
    const templates: HydratedTradingAccount[] = [
      account("healthy", [{ id: "p-h", symbol: "EURUSD", entry: "1.10000" }]),
      account(
        "quarantined",
        [{ id: "p-q", symbol: "EURUSD", entry: "1.10000", stopLoss: "1.09900" }],
        true,
      ),
    ];
    const calls = { recover: 0, recoverAccount: [] as string[], quarantine: 0 };
    let repair = false;
    const test = harness(templates, {
      recover: () => {
        calls.recover += 1;
        return Promise.resolve();
      },
      quarantine: () => {
        calls.quarantine += 1;
        return Promise.resolve();
      },
      // The port repairs durable day authority only when the test says the evidence exists.
      recoverAccount: (accountId) => {
        calls.recoverAccount.push(accountId);
        if (repair && accountId === "quarantined")
          templates[1] = {
            ...templates[1]!,
            dailyRiskAuthority: {
              startingDay: DAY,
              effectiveDay: DAY,
              status: "OPEN",
              historyIssue: null,
            },
          };
        return Promise.resolve();
      },
    });
    return {
      test,
      calls,
      allowRepair: () => {
        repair = true;
      },
    };
  }

  it("T4 a still-bad account stays refused while /ready stays 200 with PARTIAL admission", async () => {
    const { test, calls } = quarantinedPair();
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);
    await test.runtime.reconcileAccountIssues();
    expect(calls).toMatchObject({ recover: 1, recoverAccount: ["quarantined"] });
    expect(test.runtime.isAccountQuarantined("quarantined")).toBe(true);
    expect(await probe(test.runtime)).toMatchObject({
      status: 200,
      body: {
        status: "ready",
        phase: "READY",
        readiness: { tradingAdmission: "PARTIAL", quarantinedAccounts: 1 },
      },
    });
    await expect(
      test.runtime.executeAccountCommand("healthy", () => Promise.resolve("accepted")),
    ).resolves.toBe("accepted");
    expect(() =>
      test.runtime.executeAccountCommand("quarantined", () => Promise.resolve("accepted")),
    ).toThrow(accountRefusal("ACCOUNT_QUARANTINED"));
  });

  it("T8 a deferred SL on a quarantined account settles exactly once after its repair", async () => {
    const { test, calls, allowRepair } = quarantinedPair();
    await startReady(test, [["EURUSD", "1.10000", "1.10010"]]);
    test.advance(1_000);
    expect(await test.emit("EURUSD", "1.09850", "1.09860")).toBeUndefined();
    test.healthy();
    expect(test.triggers.pending()).toEqual(["quarantined:p-q"]);
    expect(test.closes.executionsFor("p-q")).toEqual([]);

    allowRepair();
    await test.runtime.reconcileAccountIssues();
    expect(test.runtime.isAccountQuarantined("quarantined")).toBe(false);
    expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
    expect(calls.recover).toBe(1);

    for (let tick = 0; tick < 3; tick += 1) {
      test.advance(1_000);
      expect(await test.emit("EURUSD", "1.09850", "1.09860")).toBeUndefined();
    }
    test.healthy();
    expect(test.closes.executionsFor("p-q")).toHaveLength(1);
    expect(test.triggers.pending()).toEqual([]);
    expect(test.runtime.status()).toMatchObject({ phase: "READY", ready: true });
  });
});
