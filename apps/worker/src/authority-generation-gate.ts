/**
 * PV-ROLLING-MODEL-002 Phase 9: the Worker runs only against the rolling owner generation. The
 * database row is the single authority; this module holds no state of its own beyond the last
 * observation reported to /health. It is database-free so it can be unit tested with a stub.
 */

export type AuthorityGateState = "LIVE" | "MISMATCH" | "UNKNOWN";

export const AUTHORITY_GENERATION_MISMATCH = "AUTHORITY_GENERATION_MISMATCH";

/** The cadence of the Worker's re-check (design §3). */
export const AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS = 30_000;

/** Consecutive unreadable observations tolerated before failing closed (2 x 30 s = 60 s). */
export const AUTHORITY_UNREADABLE_LIMIT = 2;

export interface AuthorityGateOptions {
  /** Resolves when the database is LIVE at the rolling generation, otherwise rejects. */
  readonly assertLive: () => Promise<unknown>;
  /** Called at most once, when the process must stop. */
  readonly onFailure: (reason: "MISMATCH" | "UNREADABLE") => void;
  readonly intervalMilliseconds?: number;
  readonly unreadableLimit?: number;
}

export interface AuthorityGate {
  state(): AuthorityGateState;
  stop(): void;
}

const isMismatch = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: unknown }).code === AUTHORITY_GENERATION_MISMATCH;

/**
 * Startup gate: resolves only when the generation is LIVE. A mismatch or an unreadable row reports
 * through `onFailure` (the caller exits 1) and the returned promise never resolves, so no worker
 * can start after a failed gate even if `onFailure` does not terminate synchronously.
 */
export async function requireAuthorityLive(options: AuthorityGateOptions): Promise<void> {
  try {
    await options.assertLive();
  } catch (error) {
    options.onFailure(isMismatch(error) ? "MISMATCH" : "UNREADABLE");
    return new Promise<never>(() => undefined);
  }
}

/**
 * The watchdog re-checks the generation. A mismatch stops the process immediately; an unreadable
 * row is tolerated for `unreadableLimit - 1` consecutive checks (a transient database blip must not
 * kill healthy workers) and then also fails closed.
 */
export function startAuthorityWatchdog(options: AuthorityGateOptions): AuthorityGate {
  const interval = options.intervalMilliseconds ?? AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS;
  const limit = options.unreadableLimit ?? AUTHORITY_UNREADABLE_LIMIT;
  let current: AuthorityGateState = "LIVE";
  let unreadable = 0;
  let checking = false;
  let failed = false;
  const fail = (reason: "MISMATCH" | "UNREADABLE"): void => {
    if (failed) return;
    failed = true;
    clearInterval(timer);
    options.onFailure(reason);
  };
  const check = async (): Promise<void> => {
    if (checking || failed) return;
    checking = true;
    try {
      await options.assertLive();
      current = "LIVE";
      unreadable = 0;
    } catch (error) {
      if (isMismatch(error)) {
        current = "MISMATCH";
        fail("MISMATCH");
      } else {
        unreadable += 1;
        current = "UNKNOWN";
        if (unreadable >= limit) fail("UNREADABLE");
      }
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(() => void check(), interval);
  timer.unref();
  return {
    state: () => current,
    stop: () => clearInterval(timer),
  };
}
