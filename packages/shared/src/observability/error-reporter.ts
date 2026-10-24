import type * as Sentry from "@sentry/node";
import type { ErrorTrackingEnvironment } from "./sentry-options.js";
import { buildSentryOptions } from "./sentry-options.js";
import { DEFAULT_CRASH_FLUSH_TIMEOUT_MILLISECONDS } from "./crash-handlers.js";

type SentryNode = typeof Sentry;

/** Integrations that would act on their own: process-level crash handlers (R-02's helper owns
 * those), local variables and source lines in stack frames (data we do not want to ship), and
 * console breadcrumbs. */
const EXCLUDED_INTEGRATIONS = new Set([
  "OnUncaughtException",
  "OnUnhandledRejection",
  "LocalVariablesAsync",
  "LocalVariables",
  "ContextLines",
  "Console",
]);

let sentry: SentryNode | undefined;

export interface ErrorReportingHandle {
  /** False when no DSN is configured: nothing was initialised and nothing will be sent. */
  readonly enabled: boolean;
}

/**
 * O-01: starts error tracking for a server process when `dsn` is set; otherwise does nothing at
 * all (the SDK is not even imported, so there is no init and no network). Idempotent.
 * `loadSdk` is a test seam.
 */
export async function initErrorReporting(
  environment: ErrorTrackingEnvironment,
  loadSdk: () => Promise<SentryNode> = () => import("@sentry/node"),
): Promise<ErrorReportingHandle> {
  if (sentry !== undefined) return { enabled: true };
  const options = buildSentryOptions(environment);
  if (options === undefined) return { enabled: false };
  const sdk = await loadSdk();
  sdk.init({
    ...options,
    // The process is single-purpose and its errors are all we want: no automatic
    // OpenTelemetry instrumentation of http, pg or fetch, no tracing, no profiling.
    skipOpenTelemetrySetup: true,
    serverName: environment.service,
    integrations: (defaults) =>
      defaults.filter((integration) => !EXCLUDED_INTEGRATIONS.has(integration.name)),
  });
  sentry = sdk;
  return { enabled: true };
}

/** Reports an error with at most a few short tags (never request data). No-op while disabled. */
export function reportError(error: unknown, tags: Readonly<Record<string, string>> = {}): void {
  if (sentry === undefined) return;
  try {
    sentry.captureException(error, { tags: { ...tags } });
  } catch {
    // Error reporting must never throw into the code path that is already failing.
  }
}

/** Waits (bounded) for queued reports to be delivered. Resolves true when nothing was pending. */
export async function flushErrorReports(
  timeoutMilliseconds = DEFAULT_CRASH_FLUSH_TIMEOUT_MILLISECONDS,
): Promise<boolean> {
  if (sentry === undefined) return true;
  try {
    return await sentry.flush(timeoutMilliseconds);
  } catch {
    return false;
  }
}

/** Test seam: forget the process-wide SDK handle. */
export function resetErrorReportingForTests(): void {
  sentry = undefined;
}
