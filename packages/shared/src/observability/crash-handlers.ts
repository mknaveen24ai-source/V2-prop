import { scrubString } from "./scrub.js";

export type CrashKind = "uncaughtException" | "unhandledRejection";

export interface CrashContext {
  readonly service: string;
  readonly kind: CrashKind;
}

export interface CrashHandlerOptions {
  /** The deployable unit, e.g. `api`. Appears in the log line and on the error report. */
  readonly service: string;
  /** Reports the failure (Sentry, normally). May return a promise; a throw never blocks the exit. */
  readonly report: (error: unknown, context: CrashContext) => void | Promise<void>;
  /** Waits for queued reports to leave the process, for at most `timeoutMilliseconds`. */
  readonly flush: (timeoutMilliseconds: number) => Promise<unknown>;
  /** Upper bound on the wait for `flush`; the process exits after it either way. Default 2000. */
  readonly flushTimeoutMilliseconds?: number | (() => number);
  /** Test seams: defaults are `process`, `process.exit` and `console.error`. */
  readonly target?: CrashTarget;
  readonly exit?: (code: number) => void;
  readonly log?: (line: string) => void;
}

/** The slice of `process` the handlers need. */
export interface CrashTarget {
  on(event: CrashKind, listener: (error: unknown) => void): unknown;
  off(event: CrashKind, listener: (error: unknown) => void): unknown;
}

export const DEFAULT_CRASH_FLUSH_TIMEOUT_MILLISECONDS = 2_000;

function describe(error: unknown): Record<string, string> {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: scrubString(error.message),
      ...(error.stack === undefined ? {} : { stack: scrubString(error.stack).slice(0, 4_000) }),
    };
  }
  return { name: "NonErrorThrown", message: scrubString(String(error)).slice(0, 500) };
}

/**
 * R-02: the only handler of `uncaughtException` and `unhandledRejection` in a service. A process
 * in either state has unknown invariants, so it never limps on: it writes one structured log
 * line, reports the error, waits (bounded) for the report to leave, and exits 1 so the
 * supervisor restarts it. One deadline (`flushTimeoutMilliseconds`) bounds the report and the
 * flush together, so neither a hanging reporter nor a hanging flush keeps the process alive. A
 * further failure while shutting down is logged (at most three lines) and does not cut the first
 * report's flush short; the deadline still ends the process.
 * Returns a function that removes the handlers (tests).
 */
const MAX_SECONDARY_LOG_LINES = 3;

export function installCrashHandlers(options: CrashHandlerOptions): () => void {
  const target = options.target ?? process;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const log = options.log ?? ((line: string) => console.error(line));
  const configuredTimeout =
    options.flushTimeoutMilliseconds ?? DEFAULT_CRASH_FLUSH_TIMEOUT_MILLISECONDS;
  let crashing = false;
  let secondaryLines = 0;

  const handle = (kind: CrashKind) => (error: unknown) => {
    if (crashing) {
      if (secondaryLines < MAX_SECONDARY_LOG_LINES) {
        secondaryLines += 1;
        try {
          log(
            JSON.stringify({
              event: "process_crash_secondary",
              service: options.service,
              kind,
              error: describe(error),
            }),
          );
        } catch {
          // Logging must never prevent the exit.
        }
      }
      return;
    }
    crashing = true;
    const flushTimeout =
      typeof configuredTimeout === "function" ? configuredTimeout() : configuredTimeout;
    try {
      log(
        JSON.stringify({
          event: "process_crash",
          service: options.service,
          kind,
          error: describe(error),
        }),
      );
    } catch {
      // Logging must never prevent the exit.
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, flushTimeout);
    });
    const deliver = async () => {
      try {
        await options.report(error, { service: options.service, kind });
      } catch {
        // A failing reporter must never prevent the exit.
      }
      try {
        await options.flush(flushTimeout);
      } catch {
        // Same.
      }
    };
    void Promise.race([deliver(), deadline]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      exit(1);
    });
  };

  const onException = handle("uncaughtException");
  const onRejection = handle("unhandledRejection");
  target.on("uncaughtException", onException);
  target.on("unhandledRejection", onRejection);
  return () => {
    target.off("uncaughtException", onException);
    target.off("unhandledRejection", onRejection);
  };
}
