import { describe, expect, it } from "vitest";
import { createHydratedAccountFixture } from "../domain/engine-hot-state.fixture.js";
import { EngineRuntime } from "./engine-runtime.js";
import type {
  EngineHydrationRepository,
  EngineMarketDataPort,
  EngineOwnershipPort,
} from "./ports.js";

// R-01 (b): a successor started right after a hard kill can see the predecessor's PG backend
// (and its session advisory lock) for a moment. `start()` may therefore retry
// `pg_try_advisory_lock` for a bounded window. It can never take the lock from a live owner
// because every attempt is the same non-stealing try-lock.

class RepositoryStub implements EngineHydrationRepository {
  loadCount = 0;
  load() {
    this.loadCount += 1;
    return Promise.resolve({
      accounts: [createHydratedAccountFixture("account-1")],
      hydratedAt: new Date(),
    });
  }
  ping() {
    return Promise.resolve(true);
  }
}

/** Reports `refusals` failed attempts, then acquires. */
class ScriptedOwnership implements EngineOwnershipPort {
  attempts = 0;
  releaseCount = 0;
  constructor(private readonly refusals: number) {}
  acquire() {
    this.attempts += 1;
    return Promise.resolve(this.attempts > this.refusals);
  }
  release() {
    this.releaseCount += 1;
    return Promise.resolve();
  }
  onLoss() {
    return () => undefined;
  }
}

class MarketDataStub implements EngineMarketDataPort {
  start() {
    return Promise.resolve();
  }
  updateRequiredSymbols() {}
  isReady() {
    return true;
  }
  reconcile() {
    return true;
  }
  onStateChange() {
    return () => undefined;
  }
  stopAccepting() {}
  stop() {
    return Promise.resolve();
  }
}

function acquireOptions(windowMilliseconds: number, onSleep?: (delay: number) => void) {
  const timeline = { now: 0, delays: [] as number[] };
  return {
    timeline,
    options: {
      ownershipAcquire: {
        windowMilliseconds,
        initialBackoffMilliseconds: 250,
        maxBackoffMilliseconds: 2_000,
        monotonicNow: () => timeline.now,
        sleep: (delay: number) => {
          timeline.delays.push(delay);
          timeline.now += delay;
          onSleep?.(delay);
          return Promise.resolve();
        },
      },
    },
  };
}

const CLOCK = { now: () => new Date("2026-09-02T12:00:00.000Z") };

function runtimeFor(
  ownership: EngineOwnershipPort,
  repository: RepositoryStub,
  options?: ConstructorParameters<typeof EngineRuntime>[6],
) {
  return new EngineRuntime(
    "engine-acquire",
    repository,
    ownership,
    new MarketDataStub(),
    CLOCK,
    undefined,
    options,
  );
}

describe("EngineRuntime bounded ownership acquisition", () => {
  it("retries with doubling backoff until the previous owner is gone, then hydrates once", async () => {
    const repository = new RepositoryStub();
    const ownership = new ScriptedOwnership(3);
    const { timeline, options } = acquireOptions(10_000);
    const runtime = runtimeFor(ownership, repository, options);

    expect(await runtime.start()).toMatchObject({ phase: "READY", ready: true });

    expect(ownership.attempts).toBe(4);
    expect(timeline.delays).toEqual([250, 500, 1_000]);
    // Nothing is hydrated before ownership: the loader runs once, after the successful attempt.
    expect(repository.loadCount).toBe(1);
    await runtime.stop();
    expect(ownership.releaseCount).toBe(1);
  });

  it("caps the backoff at the maximum and never sleeps past the window", async () => {
    const ownership = new ScriptedOwnership(Number.MAX_SAFE_INTEGER);
    const { timeline, options } = acquireOptions(5_000);
    const runtime = runtimeFor(ownership, new RepositoryStub(), options);

    expect(await runtime.start()).toMatchObject({ phase: "OWNERSHIP_UNRESOLVED", ready: false });

    expect(timeline.delays).toEqual([250, 500, 1_000, 2_000, 1_250]);
    expect(timeline.delays.reduce((total, delay) => total + delay, 0)).toBe(5_000);
    expect(ownership.attempts).toBe(timeline.delays.length + 1);
  });

  it("gives up after the window and loads nothing (a second Engine stays out)", async () => {
    const repository = new RepositoryStub();
    const ownership = new ScriptedOwnership(Number.MAX_SAFE_INTEGER);
    const { options } = acquireOptions(1_000);
    const runtime = runtimeFor(ownership, repository, options);

    const status = await runtime.start();

    expect(status).toMatchObject({
      phase: "OWNERSHIP_UNRESOLVED",
      ready: false,
      realtimeReady: false,
    });
    expect(repository.loadCount).toBe(0);
    expect(ownership.releaseCount).toBe(0);
    await runtime.stop();
    expect(ownership.releaseCount).toBe(0);
  });

  it("makes a single attempt without options or with a zero window (existing behaviour)", async () => {
    const withoutOptions = new ScriptedOwnership(1);
    expect(await runtimeFor(withoutOptions, new RepositoryStub()).start()).toMatchObject({
      phase: "OWNERSHIP_UNRESOLVED",
    });
    expect(withoutOptions.attempts).toBe(1);

    const zeroWindow = new ScriptedOwnership(1);
    const { timeline, options } = acquireOptions(0);
    expect(await runtimeFor(zeroWindow, new RepositoryStub(), options).start()).toMatchObject({
      phase: "OWNERSHIP_UNRESOLVED",
    });
    expect(zeroWindow.attempts).toBe(1);
    expect(timeline.delays).toEqual([]);
  });

  it("stops retrying as soon as a shutdown begins during the wait", async () => {
    const repository = new RepositoryStub();
    const ownership = new ScriptedOwnership(Number.MAX_SAFE_INTEGER);
    // eslint-disable-next-line prefer-const -- the sleep callback needs the runtime it is built into
    let runtime: EngineRuntime;
    const { options } = acquireOptions(60_000, () => {
      runtime.beginStopping();
    });
    runtime = runtimeFor(ownership, repository, options);

    expect(await runtime.start()).toMatchObject({ phase: "STOPPING", ready: false });

    expect(ownership.attempts).toBe(1);
    expect(repository.loadCount).toBe(0);
    await runtime.stop();
    expect(ownership.releaseCount).toBe(0);
  });

  it("does not swallow an acquire failure (database unreachable still fails the start)", async () => {
    const ownership: EngineOwnershipPort = {
      acquire: () => Promise.reject(new Error("connect ECONNREFUSED")),
      release: () => Promise.resolve(),
    };
    const { options } = acquireOptions(10_000);
    const runtime = runtimeFor(ownership, new RepositoryStub(), options);

    await expect(runtime.start()).rejects.toThrow("connect ECONNREFUSED");
    expect(runtime.status().phase).toBe("FAILED");
  });

  it.each([
    [{ windowMilliseconds: -1 }],
    [{ windowMilliseconds: 1.5 }],
    [{ initialBackoffMilliseconds: 0 }],
    [{ initialBackoffMilliseconds: 3_000, maxBackoffMilliseconds: 2_000 }],
  ])("rejects an invalid acquire policy %j", (invalid) => {
    expect(() =>
      runtimeFor(new ScriptedOwnership(0), new RepositoryStub(), {
        ownershipAcquire: {
          windowMilliseconds: 1_000,
          initialBackoffMilliseconds: 250,
          maxBackoffMilliseconds: 2_000,
          ...invalid,
        },
      }),
    ).toThrow(RangeError);
  });
});
