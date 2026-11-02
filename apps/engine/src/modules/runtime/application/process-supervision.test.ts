import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENGINE_SUPERVISION_DEFAULTS,
  EngineProcessSupervisor,
  resolveEngineSupervisionSettings,
  type EngineSupervisionLogEvent,
} from "./process-supervision.js";
import type { EngineRuntimePhase } from "./engine-runtime.js";

// R-01 (b): `restart: unless-stopped` only acts when the process exits, so every state in which
// the Engine can never become the owner again must end in a bounded graceful stop and exit 1.
// Feed outages, failed reconciliation and failed mandatory recovery need a dependency or a
// human; a restart loop would not help them, so those must NEVER exit.

interface Harness {
  readonly supervisor: EngineProcessSupervisor;
  readonly events: string[];
  readonly logs: EngineSupervisionLogEvent[];
  readonly shutdown: ReturnType<typeof vi.fn>;
  readonly exit: ReturnType<typeof vi.fn>;
  phase: EngineRuntimePhase;
  resolveShutdown(): void;
  rejectShutdown(error: Error): void;
}

function harness(
  overrides: Partial<typeof ENGINE_SUPERVISION_DEFAULTS> = {},
  options: { readonly shutdownBehaviour?: "manual" | "immediate" } = {},
): Harness {
  const events: string[] = [];
  const logs: EngineSupervisionLogEvent[] = [];
  let resolve: (() => void) | undefined;
  let reject: ((error: Error) => void) | undefined;
  const shutdown = vi.fn(() => {
    events.push("shutdown");
    if (options.shutdownBehaviour === "immediate") return Promise.resolve();
    return new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
  });
  const exit = vi.fn((code: number) => {
    events.push(`exit:${code}`);
  });
  const state = { phase: "STARTING" as EngineRuntimePhase };
  const supervisor = new EngineProcessSupervisor(
    {
      phase: () => state.phase,
      shutdown,
      exit,
      log: (event) => logs.push(event),
    },
    resolveEngineSupervisionSettings({
      ownershipAcquireWindowMilliseconds: 1_000,
      bootDeadlineMilliseconds: 10_000,
      exitGraceMilliseconds: 5_000,
      ...overrides,
    }),
  );
  return {
    supervisor,
    events,
    logs,
    shutdown,
    exit,
    get phase() {
      return state.phase;
    },
    set phase(value: EngineRuntimePhase) {
      state.phase = value;
    },
    resolveShutdown: () => resolve?.(),
    rejectShutdown: (error) => reject?.(error),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("EngineProcessSupervisor ownership loss", () => {
  it("runs one graceful shutdown and only then exits 1", async () => {
    const h = harness();

    h.supervisor.ownershipLost(new Error("ownership connection lost"));

    expect(h.shutdown).toHaveBeenCalledTimes(1);
    expect(h.exit).not.toHaveBeenCalled();
    h.resolveShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.events).toEqual(["shutdown", "exit:1"]);
    expect(h.logs[0]).toMatchObject({
      event: "ENGINE_EXIT_REQUESTED",
      reason: "OWNERSHIP_LOST",
      detail: "ownership connection lost",
    });
  });

  it("forces exit 1 when the graceful stop exceeds the bound (a hung database must not park the process)", async () => {
    const h = harness({ exitGraceMilliseconds: 5_000 });

    h.supervisor.ownershipLost(new Error("lost"));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(h.exit).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledWith(1);
    expect(h.logs.map((log) => log.event)).toEqual(["ENGINE_EXIT_REQUESTED", "ENGINE_EXIT_FORCED"]);
    // A late shutdown completion must not exit a second time.
    h.resolveShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.exit).toHaveBeenCalledTimes(1);
  });

  it("still exits 1 when the graceful stop fails", async () => {
    const h = harness();

    h.supervisor.ownershipLost(new Error("lost"));
    h.rejectShutdown(new Error("continuity close failed"));
    await vi.advanceTimersByTimeAsync(0);

    expect(h.exit).toHaveBeenCalledWith(1);
    expect(h.exit).toHaveBeenCalledTimes(1);
    expect(h.logs.at(-1)).toMatchObject({ event: "ENGINE_EXIT", outcome: "SHUTDOWN_FAILED" });
  });

  it("does not shut down twice on repeated or mixed triggers", async () => {
    const h = harness();

    h.supervisor.ownershipLost(new Error("first"));
    h.supervisor.ownershipLost(new Error("second"));
    h.supervisor.bootSettled("OWNERSHIP_UNRESOLVED");
    h.resolveShutdown();
    await vi.advanceTimersByTimeAsync(0);

    expect(h.shutdown).toHaveBeenCalledTimes(1);
    expect(h.exit).toHaveBeenCalledTimes(1);
    expect(h.logs.filter((log) => log.event === "ENGINE_EXIT_REQUESTED")).toHaveLength(1);
  });

  it("leaves a signal-driven shutdown to the signal path", async () => {
    const h = harness();

    h.supervisor.signalReceived();
    h.supervisor.ownershipLost(new Error("lost during SIGTERM drain"));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(h.shutdown).not.toHaveBeenCalled();
    expect(h.exit).not.toHaveBeenCalled();
    expect(h.supervisor.exitRequested).toBe(false);
  });
});

describe("EngineProcessSupervisor unresolved ownership", () => {
  it("exits 1 when start() settles OWNERSHIP_UNRESOLVED after the acquire window", async () => {
    const h = harness({}, { shutdownBehaviour: "immediate" });

    h.supervisor.bootSettled("OWNERSHIP_UNRESOLVED");
    await vi.advanceTimersByTimeAsync(0);

    expect(h.events).toEqual(["shutdown", "exit:1"]);
    expect(h.logs[0]).toMatchObject({
      event: "ENGINE_EXIT_REQUESTED",
      reason: "OWNERSHIP_UNRESOLVED",
    });
  });

  it.each<EngineRuntimePhase>([
    "READY",
    "WAITING_FOR_MARKET_DATA",
    "RECONCILIATION_FAILED",
    "RECOVERY_FAILED",
    "STOPPING",
    "STOPPED",
  ])("never exits for a settled %s boot", async (phase) => {
    const h = harness({}, { shutdownBehaviour: "immediate" });

    h.supervisor.armBootDeadline();
    h.supervisor.bootSettled(phase);
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(h.shutdown).not.toHaveBeenCalled();
    expect(h.exit).not.toHaveBeenCalled();
  });
});

describe("EngineProcessSupervisor wedged boot", () => {
  it("exits 1 when start() has not settled by the boot deadline", async () => {
    const h = harness({ bootDeadlineMilliseconds: 10_000 }, { shutdownBehaviour: "immediate" });
    h.phase = "HYDRATING";

    h.supervisor.armBootDeadline();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(h.shutdown).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(h.events).toEqual(["shutdown", "exit:1"]);
    expect(h.logs[0]).toMatchObject({
      event: "ENGINE_EXIT_REQUESTED",
      reason: "BOOT_DEADLINE_EXCEEDED",
      phase: "HYDRATING",
      deadlineMilliseconds: 10_000,
    });
  });

  it("does not fire once the boot settled in time, even if a later pass is RECONCILING", async () => {
    const h = harness({ bootDeadlineMilliseconds: 10_000 }, { shutdownBehaviour: "immediate" });

    h.supervisor.armBootDeadline();
    await vi.advanceTimersByTimeAsync(4_000);
    h.supervisor.bootSettled("READY");
    h.phase = "RECONCILING"; // daily-boundary pass long after boot
    await vi.advanceTimersByTimeAsync(60_000);

    expect(h.shutdown).not.toHaveBeenCalled();
  });

  it("is disabled by a zero deadline", async () => {
    const h = harness({ bootDeadlineMilliseconds: 0 }, { shutdownBehaviour: "immediate" });

    h.supervisor.armBootDeadline();
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);

    expect(h.shutdown).not.toHaveBeenCalled();
  });

  it("does not fire after a signal started the shutdown", async () => {
    const h = harness({ bootDeadlineMilliseconds: 10_000 }, { shutdownBehaviour: "immediate" });

    h.supervisor.armBootDeadline();
    h.supervisor.signalReceived();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(h.shutdown).not.toHaveBeenCalled();
  });
});

describe("resolveEngineSupervisionSettings", () => {
  it("defaults leave room for the measured 18k-account boot (61-80 s, two hydrations) and for compose stop_grace_period", () => {
    const settings = resolveEngineSupervisionSettings();

    expect(settings).toEqual(ENGINE_SUPERVISION_DEFAULTS);
    expect(settings.ownershipAcquireWindowMilliseconds).toBe(120_000);
    expect(settings.bootDeadlineMilliseconds).toBe(300_000);
    expect(settings.exitGraceMilliseconds).toBe(45_000);
    expect(settings.bootDeadlineMilliseconds).toBeGreaterThan(
      settings.ownershipAcquireWindowMilliseconds,
    );
    expect(settings.exitGraceMilliseconds).toBeLessThan(60_000);
  });

  it.each([
    [{ ownershipAcquireWindowMilliseconds: -1 }],
    [{ ownershipAcquireWindowMilliseconds: 1.5 }],
    [{ bootDeadlineMilliseconds: -1 }],
    [{ exitGraceMilliseconds: 999 }],
    [{ ownershipAcquireInitialBackoffMilliseconds: 0 }],
    [
      {
        ownershipAcquireInitialBackoffMilliseconds: 5_000,
        ownershipAcquireMaxBackoffMilliseconds: 2_000,
      },
    ],
    // The acquire window is part of the boot: a deadline at or below it would kill the retry.
    [{ ownershipAcquireWindowMilliseconds: 120_000, bootDeadlineMilliseconds: 120_000 }],
  ])("rejects %j", (overrides) => {
    expect(() => resolveEngineSupervisionSettings(overrides)).toThrow(RangeError);
  });

  it("allows a zero acquire window (single attempt) and a disabled boot deadline", () => {
    expect(
      resolveEngineSupervisionSettings({
        ownershipAcquireWindowMilliseconds: 0,
        bootDeadlineMilliseconds: 0,
      }),
    ).toMatchObject({ ownershipAcquireWindowMilliseconds: 0, bootDeadlineMilliseconds: 0 });
  });
});
