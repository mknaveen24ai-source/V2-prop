import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Gauge, Histogram, Registry, collectDefaultMetrics } from "@prometheus-io/client";

/** Never a label value: unmatched routes, aborted requests and exotic methods share one bucket
 * each, so a scanner cannot grow the label set (bounded cardinality). */
export const ROUTE_UNMATCHED = "unmatched";
const KNOWN_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const MAX_ROUTE_LABEL_LENGTH = 120;
const LATENCY_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

/** O-01: a registry with the standard process metrics (event-loop lag, heap, GC, handles) and a
 * `service` label on every series. */
export function createMetricsRegistry(service: string): Registry {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry });
  return registry;
}

// --- HTTP latency and status by route template -------------------------------------------------

/** What Express adds to a request once a route matched. */
export interface RoutedRequestLike {
  readonly baseUrl?: string;
  readonly route?: { readonly path?: unknown };
}

export type HttpMetricsMiddleware = (
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
) => void;

/** The route template a request matched (`/api/v1/payouts/:id`), never the raw URL. */
export function routeTemplate(request: RoutedRequestLike): string {
  const path = request.route?.path;
  if (typeof path !== "string" || path.length === 0) return ROUTE_UNMATCHED;
  const template = `${request.baseUrl ?? ""}${path}`;
  return template.length > MAX_ROUTE_LABEL_LENGTH ? ROUTE_UNMATCHED : template;
}

/** Express/Nest middleware: observes every response once, labelled method + route template +
 * status code. Register it before the routes so it sees all traffic. */
export function createHttpMetrics(registry: Registry): HttpMetricsMiddleware {
  const duration = new Histogram({
    name: "prop_venturas_http_request_duration_seconds",
    help: "HTTP request latency by method, route template and status code.",
    labelNames: ["method", "route", "status"],
    buckets: LATENCY_BUCKETS_SECONDS,
    registers: [registry],
  });
  return (request, response, next) => {
    const started = process.hrtime.bigint();
    response.once("close", () => {
      const method = (request.method ?? "GET").toUpperCase();
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      duration.observe(
        {
          method: KNOWN_METHODS.has(method) ? method : "OTHER",
          route: routeTemplate(request as IncomingMessage & RoutedRequestLike),
          status: response.writableFinished ? String(response.statusCode) : "aborted",
        },
        seconds,
      );
    });
    next();
  };
}

// --- Scrape-time gauges ------------------------------------------------------------------------

export interface GaugeSample {
  readonly value: number;
  readonly labels?: Readonly<Record<string, string>>;
}

export interface GaugeSpec {
  readonly name: string;
  readonly help: string;
  readonly labelNames?: readonly string[];
  /** Evaluated on every scrape. A single number, or one sample per label set. */
  readonly collect: () =>
    number | readonly GaugeSample[] | Promise<number | readonly GaugeSample[]>;
}

/** Registers gauges that read their value when Prometheus scrapes, so nothing is polled in the
 * background and a stopped service exposes nothing stale. */
export function registerGauges(registry: Registry, specs: readonly GaugeSpec[]): void {
  for (const spec of specs) {
    const gauge = new Gauge({
      name: spec.name,
      help: spec.help,
      labelNames: [...(spec.labelNames ?? [])],
      registers: [registry],
      async collect() {
        this.reset();
        const result = await spec.collect();
        const samples: readonly GaugeSample[] =
          typeof result === "number" ? [{ value: result }] : result;
        // the client reports 0 for an unlabelled gauge with no sample; "unknown" is NaN.
        if (samples.length === 0 && (spec.labelNames ?? []).length === 0) this.set(Number.NaN);
        for (const sample of samples) {
          if (!Number.isFinite(sample.value)) continue;
          if (sample.labels === undefined) this.set(sample.value);
          else this.set({ ...sample.labels }, sample.value);
        }
      },
    });
    void gauge;
  }
}

export interface PoolStatistics {
  readonly maximum: number;
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
}

/** DB pool use: connections open, idle and callers waiting for one, per named pool. Waiting > 0
 * for long means the pool is saturated. Call once per registry with every pool. */
export function registerPoolMetrics(
  registry: Registry,
  pools: Readonly<Record<string, () => PoolStatistics>>,
): void {
  registerGauges(registry, [
    {
      name: "prop_venturas_db_pool_connections",
      help: "Database pool connections by state (total, idle, waiting).",
      labelNames: ["pool", "state"],
      collect: () =>
        Object.entries(pools).flatMap(([pool, read]) => {
          const statistics = read();
          return [
            { value: statistics.total, labels: { pool, state: "total" } },
            { value: statistics.idle, labels: { pool, state: "idle" } },
            { value: statistics.waiting, labels: { pool, state: "waiting" } },
          ];
        }),
    },
    {
      name: "prop_venturas_db_pool_max_connections",
      help: "Configured database pool size.",
      labelNames: ["pool"],
      collect: () =>
        Object.entries(pools).map(([pool, read]) => ({
          value: read().maximum,
          labels: { pool },
        })),
    },
  ]);
}

// --- Database-backed operational gauges --------------------------------------------------------

/** Structural twin of `OperationalSnapshot` in `@propfirm/database` (shared must not depend on it). */
export interface OperationalSnapshotLike {
  readonly backlog: Readonly<Record<string, number>>;
  readonly outbox: Readonly<{
    pending: number;
    retrying: number;
    oldestPendingAgeSeconds: number;
    unconsumed: number;
  }>;
  readonly paymentReconciliation: Readonly<{ failures24Hours: number }>;
  readonly payoutReconciliation: Readonly<{ mismatches: number; sourceUnavailable: number }>;
  readonly riskHolds: Readonly<{ active: number; oldestAgeSeconds: number }>;
  readonly payouts: readonly Readonly<{
    status: string;
    count: number;
    oldestAgeSeconds: number;
  }>[];
  readonly heartbeats: readonly Readonly<{
    name: string;
    status: string;
    ageSeconds: number;
    lastCompletedAtEpochSeconds: number | null;
  }>[];
}

export interface OperationalGaugeOptions {
  /** One database read serves every gauge of a scrape and any scrape inside this window. */
  readonly cacheMilliseconds?: number;
  /** A read slower than this counts as failed; the gauges report nothing and `..._up` is 0. */
  readonly timeoutMilliseconds?: number;
  readonly now?: () => number;
}

function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("OPERATIONAL_SNAPSHOT_TIMEOUT")), milliseconds);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Registers the business gauges (outbox, reconciliation, risk holds, payouts, worker and backup
 * heartbeats). They are read on scrape through one cached, time-limited database call, so a
 * scrape never queues behind traffic and Prometheus cannot saturate the pool. When the read
 * fails the gauges stay empty and `prop_venturas_operational_snapshot_up` is 0 (never stale numbers).
 */
export function registerOperationalGauges(
  registry: Registry,
  read: () => Promise<OperationalSnapshotLike>,
  options: OperationalGaugeOptions = {},
): void {
  const cacheMilliseconds = options.cacheMilliseconds ?? 10_000;
  const timeoutMilliseconds = options.timeoutMilliseconds ?? 2_500;
  const now = options.now ?? Date.now;
  let cached:
    { readonly at: number; readonly result: Promise<OperationalSnapshotLike | null> } | undefined;
  let lastSuccessSeconds = 0;

  const snapshot = (): Promise<OperationalSnapshotLike | null> => {
    const current = now();
    if (cached === undefined || current - cached.at >= cacheMilliseconds) {
      const result = withTimeout(read(), timeoutMilliseconds).then(
        (value) => {
          lastSuccessSeconds = now() / 1000;
          return value;
        },
        () => null,
      );
      cached = { at: current, result };
    }
    return cached.result;
  };
  /** Gauge value from the snapshot; no samples at all when the read failed. */
  const from = async (
    extract: (value: OperationalSnapshotLike) => number | readonly GaugeSample[],
    empty: readonly GaugeSample[],
  ): Promise<number | readonly GaugeSample[]> => {
    const value = await snapshot();
    return value === null ? empty : extract(value);
  };

  registerGauges(registry, [
    {
      name: "prop_venturas_operational_snapshot_up",
      help: "1 when the database-backed operational metrics were read on this scrape, else 0.",
      collect: async () => ((await snapshot()) === null ? 0 : 1),
    },
    {
      name: "prop_venturas_operational_snapshot_last_success_timestamp_seconds",
      help: "Unix time of the last successful operational snapshot read.",
      collect: async () => {
        await snapshot();
        return lastSuccessSeconds;
      },
    },
    {
      name: "prop_venturas_outbox_pending_messages",
      help: "Due, unpublished outbox messages of event types a service consumes.",
      collect: () => from((value) => value.outbox.pending, []),
    },
    {
      name: "prop_venturas_outbox_retrying_messages",
      help: "Unpublished consumed outbox messages that have failed at least once.",
      collect: () => from((value) => value.outbox.retrying, []),
    },
    {
      name: "prop_venturas_outbox_oldest_pending_age_seconds",
      help: "Age of the oldest due, unpublished consumed outbox message (0 when none).",
      collect: () => from((value) => value.outbox.oldestPendingAgeSeconds, []),
    },
    {
      name: "prop_venturas_outbox_unconsumed_messages",
      help: "Unpublished outbox messages of event types no service consumes (informational).",
      collect: () => from((value) => value.outbox.unconsumed, []),
    },
    {
      name: "prop_venturas_payment_reconciliation_failures_24h",
      help: "Failed payment reconciliation attempts in the last 24 hours.",
      collect: () => from((value) => value.paymentReconciliation.failures24Hours, []),
    },
    {
      name: "prop_venturas_payout_reconciliation_mismatches",
      help: "PAID payouts whose on-chain check contradicted the record and whose risk flag is still open (P-02).",
      collect: () => from((value) => value.payoutReconciliation.mismatches, []),
    },
    {
      name: "prop_venturas_payout_reconciliation_source_unavailable",
      help: "Paid payout transfers whose on-chain check is waiting on a failing chain data source.",
      collect: () => from((value) => value.payoutReconciliation.sourceUnavailable, []),
    },
    {
      name: "prop_venturas_account_risk_holds_active",
      help: "Account risk holds pending reconciliation (trading is blocked on these accounts).",
      collect: () => from((value) => value.riskHolds.active, []),
    },
    {
      name: "prop_venturas_account_risk_holds_oldest_age_seconds",
      help: "Age of the oldest pending account risk hold (0 when none).",
      collect: () => from((value) => value.riskHolds.oldestAgeSeconds, []),
    },
    {
      name: "prop_venturas_payout_requests",
      help: "Open payout requests by status.",
      labelNames: ["status"],
      collect: () =>
        from(
          (value) =>
            value.payouts.map((payout) => ({
              value: payout.count,
              labels: { status: payout.status },
            })),
          [],
        ),
    },
    {
      name: "prop_venturas_payout_oldest_age_seconds",
      help: "Age of the oldest open payout request by status (0 when none).",
      labelNames: ["status"],
      collect: () =>
        from(
          (value) =>
            value.payouts.map((payout) => ({
              value: payout.oldestAgeSeconds,
              labels: { status: payout.status },
            })),
          [],
        ),
    },
    {
      name: "prop_venturas_backlog_items",
      help: "Operational backlog counters by kind (orders, news intents, close intents, ...).",
      labelNames: ["kind"],
      collect: () =>
        from(
          (value) =>
            Object.entries(value.backlog).map(([kind, count]) => ({
              value: count,
              labels: { kind },
            })),
          [],
        ),
    },
    {
      name: "prop_venturas_worker_heartbeat_age_seconds",
      help: "Seconds since each worker_heartbeats row was last seen (WORKER_PROCESS, DATABASE_BACKUP, ...).",
      labelNames: ["name"],
      collect: () =>
        from(
          (value) =>
            value.heartbeats.map((heartbeat) => ({
              value: heartbeat.ageSeconds,
              labels: { name: heartbeat.name },
            })),
          [],
        ),
    },
    {
      name: "prop_venturas_worker_heartbeat_last_success_timestamp_seconds",
      help: "Unix time each heartbeat last completed successfully (DATABASE_BACKUP: last good backup).",
      labelNames: ["name"],
      collect: () =>
        from(
          (value) =>
            value.heartbeats.flatMap((heartbeat) =>
              heartbeat.lastCompletedAtEpochSeconds === null
                ? []
                : [
                    {
                      value: heartbeat.lastCompletedAtEpochSeconds,
                      labels: { name: heartbeat.name },
                    },
                  ],
            ),
          [],
        ),
    },
    {
      name: "prop_venturas_worker_heartbeat_failed",
      help: "1 while a heartbeat row reports status FAILED.",
      labelNames: ["name"],
      collect: () =>
        from(
          (value) =>
            value.heartbeats.map((heartbeat) => ({
              value: heartbeat.status === "FAILED" ? 1 : 0,
              labels: { name: heartbeat.name },
            })),
          [],
        ),
    },
  ]);
}

// --- Internal listener -------------------------------------------------------------------------

export type InternalRoute = (
  request: IncomingMessage,
  response: ServerResponse,
) => void | Promise<void>;

export interface InternalListenerOptions {
  readonly registry: Registry;
  readonly port: number;
  /** Interface to bind. Containers bind all interfaces; the compose network keeps it internal. */
  readonly host?: string;
  /** Extra exact-path GET routes served beside `/metrics` (the Worker's `/health`). */
  readonly routes?: Readonly<Record<string, InternalRoute>>;
}

export interface InternalListener {
  readonly port: number;
  close(): Promise<void>;
}

function pathOf(request: IncomingMessage): string {
  try {
    return new URL(request.url ?? "/", "http://internal.invalid").pathname;
  } catch {
    return "/";
  }
}

/**
 * The metrics (and, for the Worker, health) listener. It is a separate port from the service's
 * public one, serves exactly `GET /metrics` plus the routes it is given, and is never published
 * by compose nor proxied by Caddy. Everything else is 404, other methods 405.
 */
export function startInternalListener(options: InternalListenerOptions): Promise<InternalListener> {
  const routes: Record<string, InternalRoute> = {
    "/metrics": async (_request, response) => {
      const body = await options.registry.metrics();
      response.writeHead(200, { "content-type": options.registry.contentType });
      response.end(body);
    },
    ...options.routes,
  };
  const server: Server = createServer((request, response) => {
    const handler = Object.hasOwn(routes, pathOf(request)) ? routes[pathOf(request)] : undefined;
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(handler === undefined ? 404 : 405, { allow: "GET, HEAD" });
      response.end();
      return;
    }
    if (handler === undefined) {
      response.writeHead(404);
      response.end();
      return;
    }
    Promise.resolve(handler(request, response)).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  server.unref();
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host ?? "0.0.0.0", () => {
      server.off("error", reject);
      const address = server.address();
      resolve({
        port: typeof address === "object" && address !== null ? address.port : options.port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
