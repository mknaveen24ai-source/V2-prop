/**
 * R-09: per-replica job-loop health. Every worker loop is started through `startLoop`, which
 * registers it here and wires its `onTick`; the loop reports each completed run. /health then
 * fails when any registered loop has not ticked within its own interval times a margin, so a
 * wedged or dead loop is visible even while the shared database heartbeat is fresh.
 */
import { registerGauges, type MetricsRegistry } from "@propfirm/shared/observability/node";

/** Stale after this many intervals without a tick. */
export const LOOP_STALE_INTERVAL_MARGIN = 5;
/** Floor, so 1 s loops survive a short database or network stall without a restart. */
export const LOOP_STALE_FLOOR_MILLISECONDS = 30_000;

export interface LoopHealthEntry {
  readonly name: string;
  readonly ageSeconds: number;
  readonly maxAgeSeconds: number;
  readonly stale: boolean;
}

interface LoopState {
  readonly name: string;
  readonly maxAgeMilliseconds: number;
  lastTickAt: number;
}

export class LoopHealth {
  readonly #loops = new Map<string, LoopState>();

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /** Registers a loop (its clock starts now, so startup is not stale) and returns its tick. */
  register(name: string, intervalMilliseconds: number, graceMilliseconds = 0): () => void {
    if (this.#loops.has(name)) throw new Error(`Loop ${name} is already registered`);
    const state: LoopState = {
      name,
      maxAgeMilliseconds:
        Math.max(intervalMilliseconds * LOOP_STALE_INTERVAL_MARGIN, LOOP_STALE_FLOOR_MILLISECONDS) +
        graceMilliseconds,
      lastTickAt: this.clock(),
    };
    this.#loops.set(name, state);
    return () => {
      state.lastTickAt = this.clock();
    };
  }

  snapshot(): readonly LoopHealthEntry[] {
    const now = this.clock();
    return [...this.#loops.values()].map((loop) => {
      const age = now - loop.lastTickAt;
      return {
        name: loop.name,
        ageSeconds: Math.round(age / 100) / 10,
        maxAgeSeconds: Math.round(loop.maxAgeMilliseconds / 100) / 10,
        stale: age > loop.maxAgeMilliseconds,
      };
    });
  }
}

/** A worker that reports each completed run through `onTick` and can be started. */
export interface TickingLoop {
  onTick: () => void;
  start(): void;
}

/** The only way main starts a job loop: registers it, wires its tick, then starts it. */
export function startLoop<T extends TickingLoop>(
  health: LoopHealth,
  options: {
    readonly name: string;
    readonly intervalMilliseconds: number;
    /** Extra allowance for one run that legitimately takes long (e.g. an API call timeout). */
    readonly graceMilliseconds?: number;
    readonly worker: T;
  },
): T {
  options.worker.onTick = health.register(
    options.name,
    options.intervalMilliseconds,
    options.graceMilliseconds,
  );
  options.worker.start();
  return options.worker;
}

/** R-09B: 1 for each loop past its limit, 0 otherwise, read when Prometheus scrapes. */
export function registerLoopHealthGauges(registry: MetricsRegistry, health: LoopHealth): void {
  registerGauges(registry, [
    {
      name: "prop_venturas_worker_job_loop_stale",
      help: "1 when a Worker job loop has not completed a run within its limit (the JOB_LOOP_STALE health reason), else 0.",
      labelNames: ["loop"],
      collect: () =>
        health
          .snapshot()
          .map((loop) => ({ value: loop.stale ? 1 : 0, labels: { loop: loop.name } })),
    },
  ]);
}
