// Node-only observability: crash handlers, error reporting (Sentry) and Prometheus metrics.
// Servers import this as `@propfirm/shared/observability/node`; the SPAs never do.
import {
  DEFAULT_CRASH_FLUSH_TIMEOUT_MILLISECONDS,
  installCrashHandlers,
} from "./crash-handlers.js";
import { flushErrorReports, reportError } from "./error-reporter.js";

export {
  DEFAULT_CRASH_FLUSH_TIMEOUT_MILLISECONDS,
  installCrashHandlers,
} from "./crash-handlers.js";
export type { CrashContext, CrashHandlerOptions, CrashKind } from "./crash-handlers.js";
export {
  flushErrorReports,
  initErrorReporting,
  reportError,
  resetErrorReportingForTests,
} from "./error-reporter.js";
export type { ErrorReportingHandle } from "./error-reporter.js";
export {
  ROUTE_UNMATCHED,
  createHttpMetrics,
  createMetricsRegistry,
  registerGauges,
  registerOperationalGauges,
  registerPoolMetrics,
  routeTemplate,
  startInternalListener,
} from "./metrics.js";
export { registerHistogram } from "./histogram.js";
export type { HistogramHandle, HistogramSpec } from "./histogram.js";
export type { Registry as MetricsRegistry } from "@prometheus-io/client";
export type {
  GaugeSample,
  GaugeSpec,
  HttpMetricsMiddleware,
  InternalListener,
  InternalListenerOptions,
  InternalRoute,
  OperationalGaugeOptions,
  OperationalSnapshotLike,
  PoolStatistics,
  RoutedRequestLike,
} from "./metrics.js";

let crashFlushTimeoutMilliseconds = DEFAULT_CRASH_FLUSH_TIMEOUT_MILLISECONDS;

/** Sets the bound on the crash-time flush once configuration is loaded (`CRASH_FLUSH_TIMEOUT_MS`);
 * until then the 2 s default applies. */
export function configureCrashFlushTimeout(milliseconds: number): void {
  crashFlushTimeoutMilliseconds = milliseconds;
}

/** R-02: installs the crash handlers wired to the shared error reporter. Call it from the very
 * first import of a service's `main`, before configuration or any other module loads. */
export function installProcessCrashHandlers(service: string): () => void {
  return installCrashHandlers({
    service,
    report: (error, context) => reportError(error, { crash: context.kind }),
    flush: (timeoutMilliseconds) => flushErrorReports(timeoutMilliseconds),
    flushTimeoutMilliseconds: () => crashFlushTimeoutMilliseconds,
  });
}
