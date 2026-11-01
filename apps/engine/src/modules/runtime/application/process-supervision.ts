import type { EngineRuntimePhase } from "./engine-runtime.js";

/**
 * R-01 option (b), D-14: ONE Engine process under a restarting supervisor
 * (`restart: unless-stopped`). Docker only acts when the process exits, so every state in which
 * this process can never again become the owner must end in a bounded graceful stop and a
 * non-zero exit. This class owns exactly those decisions and nothing else:
 *
 *  - ownership loss at run time (PG session drop, failover, heartbeat timeout)
 *  - ownership still held by someone else after the bounded acquire window
 *  - a boot that has not settled by the boot deadline (wedged)
 *
 * It deliberately never exits for WAITING_FOR_MARKET_DATA (feed outage), RECONCILIATION_FAILED or
 * RECOVERY_FAILED: those need a dependency or a human, a restart loop does not heal them, and
 * the RUNBOOK says not to restart repeatedly. A graceful stop closes the risk-continuity epoch
 * CLEAN when it can; a forced exit leaves it OPEN and the successor fail-closes (holds) every
 * account it cannot prove complete. That is strictly safer than a zombie STOPPING Engine.
 */
export interface EngineSupervisionSettings {
  /** How long `start()` keeps retrying `pg_try_advisory_lock` while another session holds it.
   * 0 = a single attempt. A genuine second Engine never gets ownership; this only rides out a
   * predecessor's lingering PG backend. */
  readonly ownershipAcquireWindowMilliseconds: number;
  readonly ownershipAcquireInitialBackoffMilliseconds: number;
  readonly ownershipAcquireMaxBackoffMilliseconds: number;
  /** `start()` must settle within this long of the HTTP listener coming up. 0 disables. The
   * measured boot is O(accounts): 61-80 s of UTC-boundary recovery at 18,039 accounts plus two
   * full hydrations, so the default leaves a wide margin for a healthy slow boot. */
  readonly bootDeadlineMilliseconds: number;
  /** Upper bound on the graceful stop before a forced exit. Kept below the compose
   * `stop_grace_period` (60 s) so a self-exit is never slower than an operator stop. */
  readonly exitGraceMilliseconds: number;
}

export const ENGINE_SUPERVISION_DEFAULTS: EngineSupervisionSettings = Object.freeze({
  ownershipAcquireWindowMilliseconds: 120_000,
  ownershipAcquireInitialBackoffMilliseconds: 250,
  ownershipAcquireMaxBackoffMilliseconds: 2_000,
  bootDeadlineMilliseconds: 300_000,
  exitGraceMilliseconds: 45_000,
});

export function resolveEngineSupervisionSettings(
  overrides: Partial<EngineSupervisionSettings> = {},
): EngineSupervisionSettings {
  const settings = { ...ENGINE_SUPERVISION_DEFAULTS, ...overrides };
  const wholeNumber = (name: string, value: number, minimum: number): void => {
    if (!Number.isSafeInteger(value) || value < minimum) {
      throw new RangeError(`Engine supervision ${name} must be an integer >= ${minimum}`);
    }
  };
  wholeNumber("ownershipAcquireWindowMilliseconds", settings.ownershipAcquireWindowMilliseconds, 0);
  wholeNumber(
    "ownershipAcquireInitialBackoffMilliseconds",
    settings.ownershipAcquireInitialBackoffMilliseconds,
    1,
  );
  wholeNumber(
    "ownershipAcquireMaxBackoffMilliseconds",
    settings.ownershipAcquireMaxBackoffMilliseconds,
    1,
  );
  wholeNumber("bootDeadlineMilliseconds", settings.bootDeadlineMilliseconds, 0);
  wholeNumber("exitGraceMilliseconds", settings.exitGraceMilliseconds, 1_000);
  if (
    settings.ownershipAcquireInitialBackoffMilliseconds >
    settings.ownershipAcquireMaxBackoffMilliseconds
  ) {
    throw new RangeError("Engine supervision initial backoff must not exceed the maximum backoff");
  }
  if (
    settings.bootDeadlineMilliseconds > 0 &&
    settings.bootDeadlineMilliseconds <= settings.ownershipAcquireWindowMilliseconds
  ) {
    throw new RangeError(
      "Engine supervision boot deadline must exceed the ownership acquire window",
    );
  }
  return Object.freeze(settings);
}

export type EngineExitReason = "OWNERSHIP_LOST" | "OWNERSHIP_UNRESOLVED" | "BOOT_DEADLINE_EXCEEDED";

export type EngineSupervisionLogEvent = Readonly<
  | {
      event: "ENGINE_EXIT_REQUESTED";
      reason: EngineExitReason;
      phase: EngineRuntimePhase;
      detail?: string;
      deadlineMilliseconds?: number;
      exitGraceMilliseconds: number;
    }
  | { event: "ENGINE_EXIT_FORCED"; reason: EngineExitReason; exitGraceMilliseconds: number }
  | {
      event: "ENGINE_EXIT";
      reason: EngineExitReason;
      outcome: "SHUTDOWN_COMPLETE" | "SHUTDOWN_FAILED";
    }
>;

export interface EngineProcessSupervisorDependencies {
  readonly phase: () => EngineRuntimePhase;
  /** The Engine's idempotent graceful shutdown (`main.ts`). */
  readonly shutdown: () => Promise<void>;
  readonly exit: (code: number) => void;
  readonly log: (event: EngineSupervisionLogEvent) => void;
}

export class EngineProcessSupervisor {
  #exitRequested = false;
  #signalled = false;
  #bootSettled = false;
  #bootTimer: ReturnType<typeof setTimeout> | undefined;
  #exited = false;

  constructor(
    private readonly dependencies: EngineProcessSupervisorDependencies,
    private readonly settings: EngineSupervisionSettings = ENGINE_SUPERVISION_DEFAULTS,
  ) {}

  get exitRequested(): boolean {
    return this.#exitRequested;
  }

  /** A SIGINT/SIGTERM shutdown is already running; docker's `stop_grace_period` bounds it. */
  signalReceived(): void {
    this.#signalled = true;
    this.#clearBootTimer();
  }

  /** Call when the HTTP listener is up and `runtime.start()` begins. */
  armBootDeadline(): void {
    if (this.settings.bootDeadlineMilliseconds === 0 || this.#bootSettled) return;
    this.#clearBootTimer();
    this.#bootTimer = setTimeout(() => {
      this.#bootTimer = undefined;
      if (this.#bootSettled) return;
      this.#requestExit("BOOT_DEADLINE_EXCEEDED", {
        deadlineMilliseconds: this.settings.bootDeadlineMilliseconds,
      });
    }, this.settings.bootDeadlineMilliseconds);
  }

  /** Call when `runtime.start()` has resolved, with the phase it resolved in. */
  bootSettled(phase: EngineRuntimePhase): void {
    this.#bootSettled = true;
    this.#clearBootTimer();
    if (phase === "OWNERSHIP_UNRESOLVED") this.#requestExit("OWNERSHIP_UNRESOLVED", {});
  }

  /** Subscribe to `ownership.onLoss`. */
  ownershipLost(error: unknown): void {
    this.#requestExit("OWNERSHIP_LOST", {
      detail: error instanceof Error ? error.message : "ownership lost",
    });
  }

  #clearBootTimer(): void {
    if (this.#bootTimer !== undefined) clearTimeout(this.#bootTimer);
    this.#bootTimer = undefined;
  }

  #requestExit(
    reason: EngineExitReason,
    extra: { readonly detail?: string; readonly deadlineMilliseconds?: number },
  ): void {
    if (this.#exitRequested || this.#signalled) return;
    this.#exitRequested = true;
    this.#clearBootTimer();
    const { exitGraceMilliseconds } = this.settings;
    this.dependencies.log({
      event: "ENGINE_EXIT_REQUESTED",
      reason,
      phase: this.dependencies.phase(),
      exitGraceMilliseconds,
      ...(extra.detail === undefined ? {} : { detail: extra.detail }),
      ...(extra.deadlineMilliseconds === undefined
        ? {}
        : { deadlineMilliseconds: extra.deadlineMilliseconds }),
    });
    const forced = setTimeout(() => {
      this.dependencies.log({ event: "ENGINE_EXIT_FORCED", reason, exitGraceMilliseconds });
      this.#exit();
    }, exitGraceMilliseconds);
    const finish = (outcome: "SHUTDOWN_COMPLETE" | "SHUTDOWN_FAILED") => {
      clearTimeout(forced);
      if (this.#exited) return;
      this.dependencies.log({ event: "ENGINE_EXIT", reason, outcome });
      this.#exit();
    };
    let shutdown: Promise<void>;
    try {
      shutdown = this.dependencies.shutdown();
    } catch {
      finish("SHUTDOWN_FAILED");
      return;
    }
    shutdown.then(
      () => finish("SHUTDOWN_COMPLETE"),
      () => finish("SHUTDOWN_FAILED"),
    );
  }

  #exit(): void {
    if (this.#exited) return;
    this.#exited = true;
    this.dependencies.exit(1);
  }
}
