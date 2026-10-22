import { describe, expect, it, vi } from "vitest";
import { EngineRuntime } from "../../runtime/application/index.js";
import {
  EngineRiskContinuity,
  type RiskContinuityPersistencePort,
} from "./risk-continuity-service.js";

function harness(options: { unpersisted?: number; authority?: boolean } = {}) {
  let now = 10_000;
  const calls: string[] = [];
  const persistence = {
    open: vi.fn((epochId: string) => {
      calls.push("continuity.open");
      return Promise.resolve({
        epochId,
        predecessorEpochId: "previous",
        predecessorState: "UNCLEAN" as const,
        heldAccounts: 3,
      });
    }),
    checkpoint: vi.fn().mockResolvedValue(true),
    closeClean: vi.fn().mockResolvedValue(true),
  } satisfies RiskContinuityPersistencePort;
  const proof = { unpersistedBreachClaims: options.unpersisted ?? 0 };
  const lost = vi.fn();
  const continuity = new EngineRiskContinuity({
    persistence,
    proof: { statistics: () => proof },
    clock: { now: () => new Date(now) },
    engineInstanceId: "engine-a",
    createId: () => "epoch-1",
    authority: () => options.authority ?? true,
    onAuthorityLost: lost,
    onDiagnostic: () => undefined,
    checkpointMilliseconds: 60_000,
  });
  return {
    continuity,
    persistence,
    proof,
    lost,
    calls,
    advance: (milliseconds: number) => (now += milliseconds),
  };
}

describe("EngineRiskContinuity (CTO-PV1-004)", () => {
  it("opens the tenure and reports what the predecessor left contained", async () => {
    const test = harness();
    await test.continuity.open();
    expect(test.persistence.open).toHaveBeenCalledWith("epoch-1", "engine-a");
    expect(test.continuity.status()).toMatchObject({
      state: "OPEN",
      epochId: "epoch-1",
      predecessorState: "UNCLEAN",
      heldAccountsAtOpen: 3,
    });
    test.continuity.stopCheckpoints();
  });

  it("never advances the proven horizon past the oldest observation still in flight", async () => {
    const test = harness();
    await test.continuity.open();
    let finish!: () => void;
    const inFlight = test.continuity.track(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    test.advance(750);
    await test.continuity.checkpoint();
    expect(test.persistence.checkpoint).toHaveBeenLastCalledWith("epoch-1", 750);
    finish();
    await inFlight;
    await test.continuity.checkpoint();
    expect(test.persistence.checkpoint).toHaveBeenLastCalledWith("epoch-1", 0);
    test.continuity.stopCheckpoints();
  });

  it("latches a failed observation: the horizon freezes and the tenure cannot close clean", async () => {
    const test = harness();
    await test.continuity.open();
    await expect(
      test.continuity.track(() => Promise.reject(new Error("capture failed"))),
    ).rejects.toThrow("capture failed");
    expect(test.continuity.status()).toMatchObject({
      state: "UNPROVEN",
      unprovenSince: new Date(10_000).toISOString(),
    });
    test.persistence.checkpoint.mockClear();
    await test.continuity.checkpoint();
    expect(test.persistence.checkpoint).not.toHaveBeenCalled();
    // A later successful observation does not un-latch it.
    await test.continuity.track(() => Promise.resolve());
    await test.continuity.close();
    expect(test.persistence.closeClean).not.toHaveBeenCalled();
    expect(test.continuity.status().state).toBe("LEFT_OPEN");
  });

  it("does not checkpoint or close while risk evidence exists only in memory", async () => {
    const test = harness({ unpersisted: 1 });
    await test.continuity.open();
    await test.continuity.checkpoint();
    expect(test.persistence.checkpoint).not.toHaveBeenCalled();
    await test.continuity.close();
    expect(test.persistence.closeClean).not.toHaveBeenCalled();
    expect(test.continuity.status().state).toBe("LEFT_OPEN");
  });

  it("does not checkpoint without ownership authority", async () => {
    const test = harness({ authority: false });
    await test.continuity.open();
    await test.continuity.checkpoint();
    expect(test.persistence.checkpoint).not.toHaveBeenCalled();
    test.continuity.stopCheckpoints();
  });

  it("closes clean only with positive proof recorded by the database", async () => {
    const test = harness();
    await test.continuity.open();
    await test.continuity.track(() => Promise.resolve());
    await test.continuity.close();
    expect(test.persistence.closeClean).toHaveBeenCalledWith(
      "epoch-1",
      0,
      expect.objectContaining({ unpersistedBreachClaims: 0, inFlightObservations: 0 }),
    );
    expect(test.continuity.status().state).toBe("CLOSED_CLEAN");
  });

  it("treats a contained tenure as lost authority and never claims it clean", async () => {
    const test = harness();
    await test.continuity.open();
    test.persistence.checkpoint.mockResolvedValueOnce(false);
    await test.continuity.checkpoint();
    expect(test.continuity.status().state).toBe("LOST");
    expect(test.lost).toHaveBeenCalledTimes(1);
    await test.continuity.close();
    expect(test.persistence.closeClean).not.toHaveBeenCalled();
  });

  it("keeps the epoch open when the clean-close write fails", async () => {
    const test = harness();
    await test.continuity.open();
    test.persistence.closeClean.mockRejectedValueOnce(new Error("database lost"));
    await expect(test.continuity.close()).rejects.toThrow("database lost");
    expect(test.continuity.status().state).toBe("LEFT_OPEN");
  });

  it("is opened by the runtime after ownership and before hydration or market data", async () => {
    const test = harness();
    const marketData = {
      start: vi.fn(() => {
        test.calls.push("marketData.start");
        return Promise.resolve();
      }),
      updateRequiredSymbols: vi.fn(),
      isReady: () => true,
      reconcile: () => true,
      onStateChange: () => () => undefined,
      stopAccepting: vi.fn(),
      stop: vi.fn().mockResolvedValue(undefined),
    };
    const runtime = new EngineRuntime(
      "engine-a",
      {
        load: () => {
          test.calls.push("hydrate");
          return Promise.resolve({ accounts: [], hydratedAt: new Date(10_000) });
        },
        ping: () => Promise.resolve(true),
      },
      {
        acquire: () => {
          test.calls.push("ownership.acquire");
          return Promise.resolve(true);
        },
        release: () => {
          test.calls.push("ownership.release");
          return Promise.resolve();
        },
      },
      marketData,
      { now: () => new Date(10_000) },
    );
    runtime.useRiskContinuity(test.continuity);
    await runtime.start();
    await runtime.stop();
    expect(test.calls).toEqual([
      "ownership.acquire",
      "continuity.open",
      "hydrate",
      "marketData.start",
      "ownership.release",
    ]);
    expect(test.persistence.closeClean).toHaveBeenCalledTimes(1);
  });
});
