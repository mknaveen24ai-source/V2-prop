import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ROUTE_UNMATCHED,
  createHttpMetrics,
  createMetricsRegistry,
  registerOperationalGauges,
  registerPoolMetrics,
  startInternalListener,
  type InternalListener,
  type OperationalSnapshotLike,
} from "./metrics.js";

const snapshot: OperationalSnapshotLike = {
  backlog: { pending_orders: 3, unresolved_close_intents: 0 },
  outbox: { pending: 4, retrying: 1, oldestPendingAgeSeconds: 321.5, unconsumed: 9 },
  paymentReconciliation: { failures24Hours: 2 },
  payoutReconciliation: { mismatches: 1, sourceUnavailable: 3 },
  riskHolds: { active: 5, oldestAgeSeconds: 77 },
  payouts: [
    { status: "REQUESTED", count: 2, oldestAgeSeconds: 100 },
    { status: "PROCESSING", count: 1, oldestAgeSeconds: 4000 },
  ],
  heartbeats: [
    {
      name: "WORKER_PROCESS",
      status: "COMPLETED",
      ageSeconds: 7,
      lastCompletedAtEpochSeconds: 1_760_000_000,
    },
    {
      name: "DATABASE_BACKUP",
      status: "FAILED",
      ageSeconds: 90_000,
      lastCompletedAtEpochSeconds: 1_759_900_000,
    },
    {
      name: "NEVER_COMPLETED",
      status: "PROCESSING",
      ageSeconds: 1,
      lastCompletedAtEpochSeconds: null,
    },
  ],
};

const listeners: InternalListener[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(listeners.splice(0).map((listener) => listener.close()));
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
});

async function listen(registry: ReturnType<typeof createMetricsRegistry>, routes = {}) {
  const listener = await startInternalListener({ registry, port: 0, host: "127.0.0.1", routes });
  listeners.push(listener);
  return `http://127.0.0.1:${listener.port}`;
}

describe("metrics registry", () => {
  it("exposes event-loop lag and process metrics labelled with the service", async () => {
    const text = await createMetricsRegistry("engine").metrics();
    expect(text).toMatch(/nodejs_eventloop_lag_seconds\{service="engine"\}/);
    expect(text).toMatch(/process_cpu_user_seconds_total\{service="engine"\}/);
  });
});

describe("HTTP latency and status by route template", () => {
  it("labels with the route template, never the raw URL, and bounds unmatched traffic", async () => {
    const registry = createMetricsRegistry("api");
    const middleware = createHttpMetrics(registry);
    const server = createServer((request: IncomingMessage, response) => {
      middleware(request, response, () => {
        if (request.url?.startsWith("/api/v1/payouts/")) {
          Object.assign(request, { route: { path: "/api/v1/payouts/:id" }, baseUrl: "" });
          response.statusCode = request.url.endsWith("fail") ? 503 : 200;
        } else response.statusCode = 404;
        response.end("x");
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const id of ["1", "2", "3"]) await fetch(`${base}/api/v1/payouts/${id}`);
    await fetch(`${base}/api/v1/payouts/9/fail`);
    for (let index = 0; index < 40; index += 1) await fetch(`${base}/scan/${index}.php`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const text = await registry.metrics();
    expect(text).toMatch(
      /prop_venturas_http_request_duration_seconds_count\{[^}]*method="GET"[^}]*route="\/api\/v1\/payouts\/:id"[^}]*status="200"[^}]*\} 3/,
    );
    expect(text).toMatch(/route="\/api\/v1\/payouts\/:id"[^}]*status="503"/);
    expect(text).not.toMatch(/payouts\/1"/);
    expect(text).not.toContain("scan/");
    const unmatched = text
      .split("\n")
      .filter((line) => line.startsWith("prop_venturas_http_request_duration_seconds_count"))
      .filter((line) => line.includes(`route="${ROUTE_UNMATCHED}"`));
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]).toMatch(/status="404"[^}]*\} 40$/);
  });
});

describe("DB pool metrics", () => {
  it("reports total, idle and waiting connections and the configured maximum", async () => {
    const registry = createMetricsRegistry("api");
    registerPoolMetrics(registry, {
      main: () => ({ maximum: 10, total: 6, idle: 2, waiting: 1 }),
      health: () => ({ maximum: 1, total: 1, idle: 1, waiting: 0 }),
    });
    const text = await registry.metrics();
    expect(text).toContain(
      'prop_venturas_db_pool_connections{pool="main",state="total",service="api"} 6',
    );
    expect(text).toContain(
      'prop_venturas_db_pool_connections{pool="main",state="idle",service="api"} 2',
    );
    expect(text).toContain(
      'prop_venturas_db_pool_connections{pool="main",state="waiting",service="api"} 1',
    );
    expect(text).toContain('prop_venturas_db_pool_max_connections{pool="main",service="api"} 10');
    expect(text).toContain(
      'prop_venturas_db_pool_connections{pool="health",state="idle",service="api"} 1',
    );
    expect(text).toContain('prop_venturas_db_pool_max_connections{pool="health",service="api"} 1');
  });
});

describe("database-backed operational gauges", () => {
  it("exposes outbox, reconciliation, risk holds, payouts and heartbeat ages", async () => {
    const registry = createMetricsRegistry("api");
    registerOperationalGauges(registry, () => Promise.resolve(snapshot));
    const text = await registry.metrics();
    for (const line of [
      'prop_venturas_operational_snapshot_up{service="api"} 1',
      'prop_venturas_outbox_pending_messages{service="api"} 4',
      'prop_venturas_outbox_oldest_pending_age_seconds{service="api"} 321.5',
      'prop_venturas_payment_reconciliation_failures_24h{service="api"} 2',
      'prop_venturas_payout_reconciliation_mismatches{service="api"} 1',
      'prop_venturas_payout_reconciliation_source_unavailable{service="api"} 3',
      'prop_venturas_account_risk_holds_active{service="api"} 5',
      'prop_venturas_payout_requests{status="PROCESSING",service="api"} 1',
      'prop_venturas_payout_oldest_age_seconds{status="PROCESSING",service="api"} 4000',
      'prop_venturas_backlog_items{kind="pending_orders",service="api"} 3',
      'prop_venturas_worker_heartbeat_age_seconds{name="WORKER_PROCESS",service="api"} 7',
      'prop_venturas_worker_heartbeat_last_success_timestamp_seconds{name="DATABASE_BACKUP",service="api"} 1759900000',
      'prop_venturas_worker_heartbeat_failed{name="DATABASE_BACKUP",service="api"} 1',
      'prop_venturas_worker_heartbeat_failed{name="WORKER_PROCESS",service="api"} 0',
    ]) {
      expect(text).toContain(line);
    }
    // A heartbeat that never completed has an age but no last-success time.
    expect(text).not.toContain('last_success_timestamp_seconds{name="NEVER_COMPLETED"');
  });

  it("reads the database once per cache window, however many gauges and scrapes ask", async () => {
    const registry = createMetricsRegistry("api");
    const read = vi.fn(() => Promise.resolve(snapshot));
    let clock = 1_000_000;
    registerOperationalGauges(registry, read, { cacheMilliseconds: 10_000, now: () => clock });
    await registry.metrics();
    await registry.metrics();
    expect(read).toHaveBeenCalledTimes(1);
    clock += 10_000;
    await registry.metrics();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shows no numbers (and up=0) when the read fails, instead of stale ones", async () => {
    const registry = createMetricsRegistry("api");
    registerOperationalGauges(registry, () => Promise.reject(new Error("db down")), {
      cacheMilliseconds: 1,
    });
    const text = await registry.metrics();
    expect(text).toContain('prop_venturas_operational_snapshot_up{service="api"} 0');
    // Unknown, not zero: prom-client prints NaN as `Nan`, which Prometheus parses as NaN.
    expect(text).toMatch(/^prop_venturas_outbox_pending_messages\{service="api"\} nan$/im);
    expect(text).toMatch(
      /^prop_venturas_outbox_oldest_pending_age_seconds\{service="api"\} nan$/im,
    );
    expect(text).not.toMatch(/^prop_venturas_worker_heartbeat_age_seconds\{/m);
  });

  it("gives up on a hung database read after the timeout", async () => {
    const registry = createMetricsRegistry("api");
    registerOperationalGauges(registry, () => new Promise(() => undefined), {
      timeoutMilliseconds: 50,
    });
    const started = Date.now();
    const text = await registry.metrics();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(text).toContain('prop_venturas_operational_snapshot_up{service="api"} 0');
  });
});

describe("internal listener", () => {
  it("serves GET /metrics and the given routes, and nothing else", async () => {
    const registry = createMetricsRegistry("worker");
    const base = await listen(registry, {
      "/health": (_request: IncomingMessage, response: ServerResponse) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"status":"ok"}');
      },
    });
    const metrics = await fetch(`${base}/metrics`);
    expect(metrics.status).toBe(200);
    expect(metrics.headers.get("content-type")).toContain("text/plain");
    expect(await metrics.text()).toContain("nodejs_eventloop_lag_seconds");
    expect(await (await fetch(`${base}/health`)).json()).toEqual({ status: "ok" });
    for (const path of [
      "/",
      "/api/v1/health/ready",
      "/metrics/extra",
      "/%6Detrics",
      "/internal/v1",
    ]) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(404);
    }
    expect((await fetch(`${base}/metrics`, { method: "POST" })).status).toBe(405);
    expect((await fetch(`${base}/other`, { method: "POST" })).status).toBe(404);
  });

  it("answers 500 without leaking the error when a route fails", async () => {
    const registry = createMetricsRegistry("worker");
    const base = await listen(registry, {
      "/health": () => Promise.reject(new Error("secret internals")),
    });
    const response = await fetch(`${base}/health`);
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
  });
});
