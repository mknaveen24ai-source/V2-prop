import { describe, expect, it, vi } from "vitest";
import { TradableQuoteUnavailableError } from "../../market-data/application/index.js";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import { EngineHotState, type HydratedPosition } from "../../runtime/domain/index.js";
import { PositionClosePersistenceError } from "../infrastructure/postgres-position-close-persistence.js";
import type { PositionCloseResult } from "../infrastructure/postgres-position-close-persistence.js";
import { PositionCloseError, type ClosePositionCommand } from "./position-close-service.js";
import {
  PositionProtectionService,
  ProtectionOwnerDivergenceError,
} from "./position-protection-service.js";
import { InMemoryProtectionTriggers } from "./protection-trigger.fixture.js";

const NOW = new Date("2026-09-20T12:00:00.000Z");
const KEY = "account-1:position-1";

function quote(bid: string, ask: string, overrides: Partial<AcceptedQuote> = {}): AcceptedQuote {
  return {
    symbol: "EURUSD",
    bid,
    ask,
    providerId: "feed",
    providerTimestamp: "2026-09-20T12:00:00.000Z",
    receivedTimestamp: "2026-09-20T12:00:00.010Z",
    feedInstanceId: "feed-1",
    rawSymbol: "EURUSD",
    normalizedSequence: 1n,
    qualityFlags: [],
    ...overrides,
  };
}

const STOP_TOUCH = quote("1.0900", "1.0902");
const TARGET_TOUCH = quote("1.1250", "1.1252");
const REBOUND = quote("1.1000", "1.1002", { normalizedSequence: 2n });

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

function harness(quotesAvailable = true) {
  const account = {
    ...createHydratedAccountFixture("account-1", "2026-09-20"),
    pendingOrders: [],
    positions: [position()],
  };
  const hotState = new EngineHotState({ accounts: [account], hydratedAt: NOW });
  const triggers = new InMemoryProtectionTriggers();
  triggers.positions.set("position-1", {
    accountId: "account-1",
    accountStatus: "ACTIVE",
    symbol: "EURUSD",
    side: "BUY",
    status: "OPEN",
    openVolume: "1",
    stopLoss: "1.0950",
    takeProfit: "1.1200",
    version: 4n,
  });
  let now = NOW.getTime();
  const failures: Error[] = [];
  const quotes = { available: quotesAvailable };
  const diagnostics: Readonly<Record<string, string>>[] = [];
  const close = vi.fn<
    (command: ClosePositionCommand, capability?: unknown) => Promise<PositionCloseResult>
  >((command) => {
    const failure = failures.shift();
    if (failure !== undefined) return Promise.reject(failure);
    // Durable settlement followed by hot reconciliation, as PositionCloseService performs.
    const durable = triggers.positions.get(command.positionId)!;
    durable.status = "CLOSED";
    durable.openVolume = "0";
    durable.version += 1n;
    hotState.removePosition(command.positionId, command.accountId);
    return Promise.resolve({
      executionId: "9c3f0c3e-6f2b-4c55-9d7d-6f5b4c2a1e10",
      positionId: command.positionId,
      closedVolume: command.volume,
      remainingVolume: "0",
      positionVersion: durable.version,
      balance: "100000",
      realizedPnl: "0",
      netRealizedPnl: "0",
      openingRequiredMargin: "100",
      dailyRiskState: null,
      replayed: false,
    });
  });
  // Exact owner restoration from durable truth, as EngineRuntime.restoreAccountOwnership does.
  const ownership = { hydrates: true };
  const mandatoryRecoveries: string[] = [];
  const runtime = {
    hotState,
    restoreAccountOwnership: vi.fn((accountId: string) => {
      if (!ownership.hydrates) return Promise.resolve(false);
      hotState.removeAccount(accountId);
      hotState.addAccount({
        ...account,
        positions: [...triggers.positions.entries()]
          .filter(([, durable]) => durable.accountId === accountId && durable.status === "OPEN")
          .map(([id, durable]) =>
            position({ id, openVolume: durable.openVolume, version: durable.version }),
          ),
      });
      return Promise.resolve(true);
    }),
    requireMandatoryRecovery: (reason: string) => {
      mandatoryRecoveries.push(reason);
    },
  };
  const quoteFault = { error: undefined as Error | undefined };
  const service = new PositionProtectionService(runtime, { close }, triggers, {
    clock: { now: () => new Date(now) },
    quotes: {
      requireTradableQuote: (symbol: string) => {
        if (quoteFault.error !== undefined) throw quoteFault.error;
        if (!quotes.available) throw new TradableQuoteUnavailableError(symbol, "QUOTE_STALE");
        return undefined;
      },
    },
    onDiagnostic: (event) => diagnostics.push(event),
  });
  return {
    close,
    diagnostics,
    failures,
    hotState,
    mandatoryRecoveries,
    ownership,
    quoteFault,
    quotes,
    runtime,
    service,
    triggers,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}

const unavailable = (reason: ConstructorParameters<typeof EngineRuntimeUnavailableError>[1]) =>
  new EngineRuntimeUnavailableError("runtime refused", reason);

describe("PositionProtectionService durable SL/TP obligations", () => {
  it("captures the trigger, then settles a stop with the stable position-version key", async () => {
    const test = harness();

    await expect(test.service.onAcceptedTick(STOP_TOUCH, "capability")).resolves.toEqual({
      candidates: 1,
      captured: 1,
      settled: 1,
      raced: 0,
      deferred: 0,
      restricted: 0,
    });
    expect(test.close).toHaveBeenCalledWith(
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
    expect(test.triggers.records.get(KEY)).toMatchObject({
      status: "COMPLETED",
      obligation: {
        evidence: {
          reason: "STOP_LOSS",
          triggeringPositionVersion: "4",
          protectionLevel: "1.0950",
          quote: { bid: "1.0900", feedInstanceId: "feed-1", normalizedSequence: "1" },
        },
      },
      resolution: { kind: "SETTLED", closeCommandId: "protection:position-1:4:STOP_LOSS" },
    });
    expect(test.service.statistics()).toMatchObject({ pendingObligations: 0, settled: 1 });
  });

  it("settles a take profit once with its own stable reason key", async () => {
    const test = harness();

    await expect(test.service.onAcceptedTick(TARGET_TOUCH, {})).resolves.toMatchObject({
      captured: 1,
      settled: 1,
    });
    expect(test.close.mock.calls[0]?.[0].clientCommandId).toBe(
      "protection:position-1:4:TAKE_PROFIT",
    );
    expect(test.triggers.pending()).toEqual([]);
  });

  it("keeps a RECONCILING refusal pending without throwing and settles once after a rebound", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      captured: 1,
      settled: 0,
      deferred: 1,
    });
    expect(test.triggers.pending()).toEqual([KEY]);

    // The price no longer touches the stop: the latched obligation still closes, at the
    // close service's fresh executable quote and actual execution time.
    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({
      candidates: 0,
      captured: 0,
      settled: 1,
    });
    expect(test.triggers.captureRequests).toHaveLength(1);
    expect(test.close).toHaveBeenCalledTimes(2);
    expect(test.close.mock.calls[1]?.[0]).toEqual({
      accountId: "account-1",
      positionId: "position-1",
      clientCommandId: "protection:position-1:4:STOP_LOSS",
      volume: "1",
      reason: "STOP_LOSS",
    });
    expect(test.triggers.pending()).toEqual([]);
  });

  it("holds one obligation for a quarantined account across repeated ticks", async () => {
    const test = harness();
    for (let tick = 0; tick < 5; tick += 1) test.failures.push(unavailable("ACCOUNT_QUARANTINED"));

    for (let tick = 0; tick < 5; tick += 1) {
      await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
        restricted: 1,
        settled: 0,
      });
    }
    expect(test.triggers.captureRequests).toHaveLength(1);
    expect(test.triggers.pending()).toEqual([KEY]);
    expect(test.service.statistics()).toMatchObject({
      pendingObligations: 1,
      restrictedAttempts: 5,
    });
  });

  it("defers on an unavailable current-feed quote and preserves the typed quote cause", async () => {
    const test = harness();
    const cause = new TradableQuoteUnavailableError("EURUSD", "MARKET_CLOSED");
    test.failures.push(new PositionCloseError("FEED_UNAVAILABLE", "closed", { cause }));

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      deferred: 1,
    });
    expect(test.triggers.pending()).toEqual([KEY]);
  });

  it("does not dispatch a close while its own executable quote is unavailable", async () => {
    const test = harness(false);

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      captured: 1,
      deferred: 1,
    });
    expect(test.close).not.toHaveBeenCalled();
    test.quotes.available = true;
    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({ settled: 1 });
  });

  it("never treats ACCOUNT_NOT_ACTIVE as proof that the position is flat", async () => {
    const test = harness();
    test.failures.push(new PositionCloseError("ACCOUNT_NOT_ACTIVE", "inactive"));

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      restricted: 1,
      raced: 0,
    });
    expect(test.triggers.pending()).toEqual([KEY]);
  });

  it("keeps a breach-processing account's obligation pending for terminal liquidation", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});
    test.hotState.updateAccountStatus("account-1", "BREACH_PROCESSING");

    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({
      restricted: 1,
    });
    expect(test.close).toHaveBeenCalledTimes(1);
    // Terminal liquidation flattens the position durably; only then the obligation resolves.
    const durable = test.triggers.positions.get("position-1")!;
    durable.status = "CLOSED";
    durable.openVolume = "0";
    test.hotState.removePosition("position-1", "account-1");
    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({ raced: 1 });
    expect(test.triggers.records.get(KEY)?.resolution).toMatchObject({ kind: "POSITION_FLAT" });
  });

  it("resolves a manual full-close race only after durable flat proof", async () => {
    const test = harness();
    test.failures.push(new PositionCloseError("POSITION_NOT_OPEN", "already closed"));
    const durable = test.triggers.positions.get("position-1")!;
    const originalClose = test.close.getMockImplementation()!;
    test.close.mockImplementationOnce((command, capability) => {
      durable.status = "CLOSED";
      durable.openVolume = "0";
      return originalClose(command, capability);
    });

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      raced: 1,
      settled: 0,
    });
    expect(test.triggers.pending()).toEqual([]);
  });

  it("never resolves a reported race while durable exposure stays open", async () => {
    const test = harness();
    test.failures.push(new PositionCloseError("POSITION_NOT_OPEN", "changed"));

    // Durable truth still shows open volume: the owner is restored and the close settles once.
    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      settled: 1,
      raced: 0,
    });
    expect(test.runtime.restoreAccountOwnership).toHaveBeenCalledTimes(1);
    expect(test.triggers.records.get(KEY)).toMatchObject({ resolution: { kind: "SETTLED" } });

    // Without a restorable owner the obligation stays pending and recovery is required.
    const unowned = harness();
    unowned.ownership.hydrates = false;
    unowned.failures.push(new PositionCloseError("POSITION_NOT_OPEN", "changed"));
    await expect(unowned.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      deferred: 1,
      raced: 0,
    });
    expect(unowned.triggers.pending()).toEqual([KEY]);
    expect(unowned.mandatoryRecoveries).toHaveLength(1);
  });

  it("closes only the remaining volume after a manual partial close", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});
    // A manual partial close settled durably and was reconciled into hot state.
    test.hotState.updatePosition(position({ openVolume: "0.4", version: 5n }));
    Object.assign(test.triggers.positions.get("position-1")!, { openVolume: "0.4", version: 5n });

    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({ settled: 1 });
    expect(test.close.mock.calls[1]?.[0]).toMatchObject({
      clientCommandId: "protection:position-1:5:STOP_LOSS",
      volume: "0.4",
    });
  });

  it("replays the same close identity after an ambiguous persistence failure", async () => {
    const test = harness();
    test.failures.push(new PositionCloseError("PERSISTENCE_FAILURE", "commit unknown"));

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      deferred: 1,
    });
    // Backoff applies after a database-touching failure.
    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({
      settled: 0,
      deferred: 0,
    });
    test.advance(1_000);
    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({ settled: 1 });
    expect(test.close.mock.calls.map(([command]) => command.clientCommandId)).toEqual([
      "protection:position-1:4:STOP_LOSS",
      "protection:position-1:4:STOP_LOSS",
    ]);
  });

  it.each([
    [
      "missing opening execution invariant",
      new PositionCloseError("PERSISTENCE_FAILURE", "invariant", {
        cause: new PositionClosePersistenceError("PERSISTENCE_FAILURE", "missing", {
          invariant: true,
        }),
      }),
    ],
    ["idempotency conflict", new PositionCloseError("IDEMPOTENCY_KEY_CONFLICT", "conflict")],
    ["invalid close", new PositionCloseError("INVALID_CLOSE", "invalid")],
    ["ownership loss", unavailable("OWNERSHIP_UNAVAILABLE")],
    ["unknown failure", new Error("hot state corrupted")],
  ])("escalates %s while the durable obligation stays pending", async (_name, failure) => {
    const test = harness();
    test.failures.push(failure);

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).rejects.toBe(failure);
    expect(test.triggers.pending()).toEqual([KEY]);
  });

  it("escalates when the trigger cannot be durably captured and dispatches nothing", async () => {
    const test = harness();
    test.triggers.captureFailure = new Error("database unavailable");

    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).rejects.toThrow(
      "database unavailable",
    );
    expect(test.close).not.toHaveBeenCalled();
  });

  it("does not capture or settle on an abnormal-spread or closed-market tick", async () => {
    const test = harness();

    await expect(
      test.service.onAcceptedTick({ ...STOP_TOUCH, qualityFlags: ["ABNORMAL_SPREAD"] }, {}),
    ).resolves.toMatchObject({ candidates: 0, captured: 0 });
    for (const marketState of ["CLOSED", "SUSPENDED"] as const) {
      await expect(
        test.service.onAcceptedTick({ ...STOP_TOUCH, marketState }, {}),
      ).resolves.toMatchObject({ candidates: 0, captured: 0 });
    }
    expect(test.triggers.captureRequests).toEqual([]);
    expect(test.close).not.toHaveBeenCalled();
  });

  it("deduplicates repeated touching ticks into one capture and one settlement", async () => {
    const test = harness();
    test.failures.push(unavailable("MARKET_DATA_UNAVAILABLE"));

    await test.service.onAcceptedTick(STOP_TOUCH, {});
    await test.service.onAcceptedTick({ ...STOP_TOUCH, normalizedSequence: 2n }, {});
    await test.service.onAcceptedTick({ ...STOP_TOUCH, normalizedSequence: 3n }, {});

    expect(test.triggers.captureRequests).toHaveLength(1);
    expect(test.close).toHaveBeenCalledTimes(2);
    expect([...test.triggers.records.values()].map((record) => record.status)).toEqual([
      "COMPLETED",
    ]);
  });

  it("restores pending obligations after restart and settles without a new touch", async () => {
    const first = harness();
    first.failures.push(unavailable("RUNTIME_RECONCILING"));
    await first.service.onAcceptedTick(STOP_TOUCH, {});
    expect(first.triggers.pending()).toEqual([KEY]);

    const restarted = new PositionProtectionService(
      { hotState: first.hotState },
      { close: first.close },
      first.triggers,
      { clock: { now: () => NOW } },
    );
    await restarted.load();
    expect(restarted.statistics().pendingObligations).toBe(1);
    await expect(restarted.drainAll()).resolves.toMatchObject({ settled: 1 });
    expect(first.triggers.captureRequests).toHaveLength(1);
    expect(first.triggers.pending()).toEqual([]);
  });

  it("restores a missing hot account from durable truth and settles exactly once", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});
    test.hotState.removeAccount("account-1");

    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({
      settled: 1,
    });
    expect(test.runtime.restoreAccountOwnership).toHaveBeenCalledTimes(1);
    expect(test.close).toHaveBeenCalledTimes(2);
    expect(test.close.mock.calls[1]?.[0]).toMatchObject({
      clientCommandId: "protection:position-1:4:STOP_LOSS",
    });
    expect(test.triggers.pending()).toEqual([]);
    expect(test.diagnostics).toContainEqual(
      expect.objectContaining({ event: "PROTECTION_OWNER_RESTORED", positionId: "position-1" }),
    );
    expect(test.service.statistics()).toMatchObject({ ownerRestorations: 1, ownerDivergences: 0 });
  });

  it("detects a durable-open position missing from a present hot account", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});
    test.hotState.removePosition("position-1", "account-1");

    await expect(test.service.drainAll()).resolves.toMatchObject({ settled: 1 });
    expect(test.runtime.restoreAccountOwnership).toHaveBeenCalledWith("account-1");
    expect(test.triggers.pending()).toEqual([]);
  });

  it("resolves a legitimate durable-flat race without restoring any owner", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});
    test.hotState.removeAccount("account-1");
    Object.assign(test.triggers.positions.get("position-1")!, {
      status: "CLOSED",
      openVolume: "0",
    });

    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({ raced: 1 });
    expect(test.runtime.restoreAccountOwnership).not.toHaveBeenCalled();
    expect(test.triggers.pending()).toEqual([]);
  });

  it("never defers silently when durable exposure has no Engine owner", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});
    test.hotState.removeAccount("account-1");
    test.ownership.hydrates = false;

    // Tick path: the obligation stays durable and ordinary admission is closed for recovery.
    await expect(test.service.onAcceptedTick(REBOUND, {})).resolves.toMatchObject({
      deferred: 1,
    });
    expect(test.mandatoryRecoveries).toEqual([
      "ProtectionOwnerDivergenceError: Durable protected position position-1 of account account-1 has no Engine owner",
    ]);
    expect(test.diagnostics).toContainEqual(
      expect.objectContaining({ event: "PROTECTION_OWNER_DIVERGENCE", positionId: "position-1" }),
    );
    // Mandatory recovery: the divergence rejects instead of reporting a recovered Engine.
    await expect(test.service.recover({})).rejects.toBeInstanceOf(ProtectionOwnerDivergenceError);
    expect(test.triggers.pending()).toEqual([KEY]);
    expect(test.close).toHaveBeenCalledTimes(1);

    // Once ownership can be restored, the next recovery settles once with the stable identity.
    test.ownership.hydrates = true;
    await expect(test.service.recover({})).resolves.toBeUndefined();
    expect(test.close).toHaveBeenCalledTimes(2);
    expect(test.triggers.pending()).toEqual([]);
  });

  it("settles nothing twice when a manual close wins during owner recovery", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});
    test.hotState.removeAccount("account-1");
    test.close.mockImplementationOnce(() => {
      // The trader's manual close commits first; the protective attempt finds no open volume.
      Object.assign(test.triggers.positions.get("position-1")!, {
        status: "CLOSED",
        openVolume: "0",
      });
      return Promise.reject(new PositionCloseError("POSITION_NOT_OPEN", "closed manually"));
    });

    await expect(test.service.recover({})).resolves.toBeUndefined();
    expect(test.runtime.restoreAccountOwnership).toHaveBeenCalledTimes(1);
    expect(test.triggers.records.get(KEY)).toMatchObject({
      status: "COMPLETED",
      resolution: { kind: "POSITION_FLAT" },
    });
    expect(test.service.statistics()).toMatchObject({ settled: 0, raced: 1 });
  });

  it("defers on typed quote unavailability but escalates an unexpected quote-authority fault", async () => {
    const test = harness();
    test.quotes.available = false;
    await expect(test.service.onAcceptedTick(STOP_TOUCH, {})).resolves.toMatchObject({
      deferred: 1,
    });
    // Mandatory recovery accepts a typed, owned deferral as safely contained.
    await expect(test.service.recover({})).resolves.toBeUndefined();
    expect(test.triggers.pending()).toEqual([KEY]);

    test.quoteFault.error = new TypeError("quote store corrupted");
    await expect(test.service.drainAll()).rejects.toThrow("quote store corrupted");
    await expect(test.service.recover({})).rejects.toThrow("quote store corrupted");
    expect(test.triggers.pending()).toEqual([KEY]);
    expect(test.close).not.toHaveBeenCalled();
  });

  it("fails mandatory recovery on shared-authority loss or an unknown commit, then replays once", async () => {
    const test = harness();
    test.failures.push(unavailable("RUNTIME_RECONCILING"));
    await test.service.onAcceptedTick(STOP_TOUCH, {});

    test.failures.push(unavailable("DATABASE_UNHEALTHY"));
    await expect(test.service.recover({})).rejects.toMatchObject({ reason: "DATABASE_UNHEALTHY" });
    test.failures.push(
      new PositionCloseError("PERSISTENCE_FAILURE", "commit outcome unknown", {
        cause: new Error("connection reset"),
      }),
    );
    await expect(test.service.recover({})).rejects.toMatchObject({ code: "PERSISTENCE_FAILURE" });
    expect(test.triggers.pending()).toEqual([KEY]);

    await expect(test.service.recover({})).resolves.toBeUndefined();
    const identities = test.close.mock.calls.map(([command]) => command.clientCommandId);
    expect(new Set(identities)).toEqual(new Set(["protection:position-1:4:STOP_LOSS"]));
    expect(test.triggers.pending()).toEqual([]);
    expect(test.service.statistics().settled).toBe(1);
  });
});
