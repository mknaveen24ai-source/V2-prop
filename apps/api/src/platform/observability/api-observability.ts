import type { INestApplication } from "@nestjs/common";
import type { ApiConfig } from "@propfirm/config/server";
import { databaseOperationalMetrics, readOperationalSnapshot } from "@propfirm/database";
import {
  configureCrashFlushTimeout,
  createHttpMetrics,
  createMetricsRegistry,
  initErrorReporting,
  reportError,
  registerOperationalGauges,
  registerPoolMetrics,
  startInternalListener,
  type InternalListener,
} from "@propfirm/shared/observability/node";
import { RuntimeClients } from "../infrastructure/runtime-clients.js";

/** Error tracking (off without SENTRY_DSN) before the application is created. */
export async function initApiErrorReporting(config: ApiConfig): Promise<void> {
  configureCrashFlushTimeout(config.observability.crashFlushTimeoutMilliseconds);
  await initErrorReporting({
    dsn: config.observability.sentryDsn ?? undefined,
    release: config.observability.release,
    environment: config.observability.environment,
    service: "api",
  });
}

/**
 * O-01: HTTP latency/status by route template, DB pool use, event-loop lag, and the database-backed
 * operational gauges (outbox, reconciliation, risk holds, payouts, worker and backup heartbeats).
 * The listener is a separate port that compose never publishes and Caddy never proxies; if it
 * cannot bind, the API still starts (logged and reported). Call it
 * after `NestFactory.create` and before `app.listen`, so the middleware sees every request.
 */
export async function startApiObservability(
  app: INestApplication,
  config: ApiConfig,
): Promise<InternalListener | undefined> {
  const { database } = app.get(RuntimeClients);
  const registry = createMetricsRegistry("api");
  app.use(createHttpMetrics(registry));
  registerPoolMetrics(registry, { main: () => databaseOperationalMetrics(database.pool).pool });
  // One cached, time-limited read serves every scrape: Prometheus cannot saturate the pool.
  registerOperationalGauges(registry, () => readOperationalSnapshot(database), {
    cacheMilliseconds: 10_000,
    timeoutMilliseconds: 2_500,
  });
  try {
    return await startInternalListener({ registry, port: config.metricsPort });
  } catch (error: unknown) {
    // Observability must never take the API down: log, report, serve without metrics.
    reportError(error, { event: "metrics_listener_failed" });
    console.error(
      JSON.stringify({
        event: "metrics_listener_failed",
        service: "api",
        port: config.metricsPort,
      }),
    );
    return undefined;
  }
}
