/** One thing the Worker stops: a scheduler class or the operational reporter. */
export interface StoppableWorker {
  readonly name: string;
  /** Stops scheduling and resolves once in-flight work has finished. */
  stop(): void | Promise<void>;
}

export interface ShutdownPlan {
  readonly workers: readonly StoppableWorker[];
  /** Runs after the workers stopped (or the wait timed out): pool, listeners, error flush. */
  readonly closeResources: () => Promise<void>;
  /** R-03: how long to wait for in-flight jobs. Must stay below the compose stop_grace_period. */
  readonly timeoutMilliseconds: number;
  /**
   * Upper bound on `closeResources` (default 5000): pg's `pool.end()` waits for every client a
   * timed-out job still holds, which would otherwise run into the supervisor's SIGKILL.
   */
  readonly closeTimeoutMilliseconds?: number;
  readonly log?: (level: "info" | "warn" | "error", entry: Record<string, unknown>) => void;
}

export const DEFAULT_CLOSE_TIMEOUT_MILLISECONDS = 5_000;

const defaultLog: NonNullable<ShutdownPlan["log"]> = (level, entry) => {
  console[level](JSON.stringify(entry));
};

/**
 * R-03: graceful Worker stop. Stops every scheduler at once (no new job starts), waits for the
 * jobs already running up to `timeoutMilliseconds`, then closes the resources. Returns true when
 * every job finished and every resource closed; false when a job outlived the timeout (its
 * outbox lease expires and another run recovers it) or a close failed. Logs at `info` on the
 * clean path: a SIGTERM during a running job produces no warning or error line.
 */
export async function shutdownWorker(plan: ShutdownPlan): Promise<boolean> {
  const log = plan.log ?? defaultLog;
  const started = Date.now();
  const pending = new Set(plan.workers.map((worker) => worker.name));
  let clean = true;
  log("info", { event: "worker_shutdown_started", workers: plan.workers.length });

  const stopping = plan.workers.map(async (worker) => {
    try {
      await worker.stop();
    } catch {
      clean = false;
      log("error", { event: "worker_stop_failed", worker: worker.name });
    } finally {
      pending.delete(worker.name);
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    Promise.all(stopping).then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), plan.timeoutMilliseconds);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (timedOut) {
    clean = false;
    log("warn", {
      event: "worker_shutdown_timeout",
      timeoutMilliseconds: plan.timeoutMilliseconds,
      stillRunning: [...pending],
    });
  }

  const closeTimeout = plan.closeTimeoutMilliseconds ?? DEFAULT_CLOSE_TIMEOUT_MILLISECONDS;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const closed = await Promise.race([
      plan.closeResources().then(() => true),
      new Promise<boolean>((resolve) => {
        closeTimer = setTimeout(() => resolve(false), closeTimeout);
      }),
    ]);
    if (!closed) {
      clean = false;
      log("warn", { event: "worker_shutdown_close_timeout", timeoutMilliseconds: closeTimeout });
    }
  } catch {
    clean = false;
    log("error", { event: "worker_shutdown_close_failed" });
  } finally {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
  }
  log("info", { event: "worker_shutdown_completed", clean, milliseconds: Date.now() - started });
  return clean;
}
