import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigurationError, LOCAL_PORTS } from "./environment.js";
import { loadApiConfig, loadEngineConfig, loadWorkerConfig } from "./server.js";
import type { RawEnvironment } from "./raw-environment.js";

// O-01 / R-02 / R-03 / R-05: observability settings, and the deployment files that carry them.
const BASE = {
  APP_ENV: "local",
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://propfirm_v2:local@localhost:5433/propfirm_v2",
  REDIS_URL: "redis://localhost:6380",
} satisfies RawEnvironment;
const DSN = "https://0123456789abcdef@o123456.ingest.sentry.io/4500000000";

function failingFields(load: () => unknown): string[] {
  try {
    load();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationError);
    return (error as Error).message.replace(/^Invalid \w+ configuration: /, "").split(", ");
  }
  return [];
}

describe("error tracking configuration (O-01)", () => {
  it("is off by default and when the DSN is blank, for every service", () => {
    for (const load of [loadApiConfig, loadEngineConfig, loadWorkerConfig]) {
      expect(load(BASE).observability).toEqual({
        sentryDsn: null,
        release: "development",
        environment: "local",
        crashFlushTimeoutMilliseconds: 2_000,
      });
      expect(load({ ...BASE, SENTRY_DSN: "   " }).observability.sentryDsn).toBeNull();
    }
  });

  it("takes the DSN, the release (falling back to APP_VERSION) and the crash flush bound", () => {
    const config = loadWorkerConfig({
      ...BASE,
      SENTRY_DSN: DSN,
      APP_VERSION: "prop-venturas:sha-abc1234",
      CRASH_FLUSH_TIMEOUT_MS: "3000",
    });
    expect(config.observability).toEqual({
      sentryDsn: DSN,
      release: "prop-venturas:sha-abc1234",
      environment: "local",
      crashFlushTimeoutMilliseconds: 3_000,
    });
    expect(
      loadApiConfig({ ...BASE, SENTRY_DSN: DSN, SENTRY_RELEASE: "r-9" }).observability.release,
    ).toBe("r-9");
  });

  it("rejects a malformed DSN or crash flush bound", () => {
    expect(failingFields(() => loadApiConfig({ ...BASE, SENTRY_DSN: "not a dsn" }))).toContain(
      "SENTRY_DSN",
    );
    expect(
      failingFields(() => loadEngineConfig({ ...BASE, CRASH_FLUSH_TIMEOUT_MS: "5" })),
    ).toContain("CRASH_FLUSH_TIMEOUT_MS");
  });

  it("requires an HTTPS DSN outside local and test (events leave the VPS)", () => {
    const plain = "http://0123456789abcdef@sentry.internal/2";
    expect(loadWorkerConfig({ ...BASE, SENTRY_DSN: plain }).observability.sentryDsn).toBe(plain);
    for (const load of [loadApiConfig, loadEngineConfig, loadWorkerConfig]) {
      expect(
        failingFields(() => load({ ...BASE, APP_ENV: "staging", SENTRY_DSN: plain })),
      ).toContain("SENTRY_DSN");
    }
  });
});

describe("metrics and Worker settings (O-01, R-03, R-05)", () => {
  it("gives each service its own internal port, distinct from its public one", () => {
    expect(loadApiConfig(BASE)).toMatchObject({
      port: LOCAL_PORTS.api,
      metricsPort: LOCAL_PORTS.apiMetrics,
    });
    expect(loadEngineConfig(BASE)).toMatchObject({
      port: LOCAL_PORTS.engine,
      metricsPort: LOCAL_PORTS.engineMetrics,
    });
    expect(loadWorkerConfig(BASE).health.port).toBe(LOCAL_PORTS.workerHealth);
    const ports = [
      LOCAL_PORTS.api,
      LOCAL_PORTS.engine,
      LOCAL_PORTS.apiMetrics,
      LOCAL_PORTS.engineMetrics,
      LOCAL_PORTS.workerHealth,
    ];
    expect(new Set(ports).size).toBe(ports.length);
  });

  it("refuses a metrics port that equals the service's public port", () => {
    expect(failingFields(() => loadApiConfig({ ...BASE, API_METRICS_PORT: "4000" }))).toContain(
      "API_METRICS_PORT",
    );
    expect(
      failingFields(() => loadApiConfig({ ...BASE, PORT: "4001", API_METRICS_PORT: "4001" })),
    ).toContain("API_METRICS_PORT");
    expect(
      failingFields(() => loadEngineConfig({ ...BASE, ENGINE_METRICS_PORT: "4100" })),
    ).toContain("ENGINE_METRICS_PORT");
  });

  it("defaults the Worker shutdown wait below the 30 s compose grace period and bounds it", () => {
    const worker = loadWorkerConfig(BASE);
    expect(worker.shutdownTimeoutMilliseconds).toBe(20_000);
    expect(worker.health.heartbeatMaxAgeSeconds).toBe(60);
    expect(
      failingFields(() => loadWorkerConfig({ ...BASE, WORKER_SHUTDOWN_TIMEOUT_MS: "999" })),
    ).toContain("WORKER_SHUTDOWN_TIMEOUT_MS");
    expect(
      failingFields(() => loadWorkerConfig({ ...BASE, WORKER_HEARTBEAT_MAX_AGE_SECONDS: "10" })),
    ).toContain("WORKER_HEARTBEAT_MAX_AGE_SECONDS");
  });
});

const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

describe("deployment files (O-01)", () => {
  const compose = read("docker-compose.prod.yml");
  const caddyfile = read("deploy/Caddyfile");
  const alerts = read("ops/alerts.yml");
  const alertTests = read("ops/alerts.test.yml");

  /** The block of one compose service (from its key to the next service or top-level key). */
  function service(name: string): string {
    const start = compose.indexOf(`\n  ${name}:\n`);
    expect(start, name).toBeGreaterThan(-1);
    const rest = compose.slice(start + 1);
    const end = rest.slice(1).search(/\n {2}\S|\n\S/);
    return end === -1 ? rest : rest.slice(0, end + 1);
  }

  it("publishes no metrics port: only the edge and the loopback-bound Grafana publish anything", () => {
    const published = [...compose.matchAll(/^ {4}ports:\n((?: {6}- .*\n)+)/gm)].map((m) => m[1]!);
    expect(published).toHaveLength(2);
    expect(service("edge")).toContain("ports:");
    expect(service("grafana")).toMatch(/- "127\.0\.0\.1:\$\{GRAFANA_PORT:-3030\}:3000"/);
    for (const name of ["api", "engine", "worker", "prometheus", "node-exporter"]) {
      expect(service(name), name).not.toMatch(/^ {4}ports:/m);
      expect(service(name), name).not.toMatch(/^ {4}expose:/m);
    }
    for (const port of ["4001", "4101", "4200", "9090", "9100"])
      expect(published.join("\n")).not.toContain(port);
  });

  it("fixes the metrics ports for the services (they are not an .env choice)", () => {
    expect(service("api")).toContain('API_METRICS_PORT: "4001"');
    expect(service("engine")).toContain('ENGINE_METRICS_PORT: "4101"');
    expect(service("worker")).toContain('WORKER_HEALTH_PORT: "4200"');
  });

  it("keeps the monitoring services behind the monitoring profile, hardened and internal", () => {
    for (const name of ["prometheus", "node-exporter", "grafana"]) {
      const block = service(name);
      expect(block, name).toMatch(/profiles:\n\s+- monitoring/);
      expect(block, name).toContain("<<: *hardening");
      expect(block, name).toMatch(/image: \S+@sha256:[0-9a-f]{64}/);
      expect(block, name).not.toContain("- public");
    }
  });

  it("makes Grafana refuse to start without an admin password, without breaking the base stack", () => {
    expect(service("grafana")).toContain("GF_SECURITY_ADMIN_PASSWORD: ${GRAFANA_ADMIN_PASSWORD:-}");
    expect(service("grafana")).toContain("set GRAFANA_ADMIN_PASSWORD in .env");
    expect(compose).not.toMatch(/GRAFANA_ADMIN_PASSWORD:\?/);
  });

  it("routes no metrics path or port through Caddy", () => {
    expect(caddyfile).not.toMatch(/metrics/i);
    for (const port of ["4001", "4101", "4200", "9090", "9100", "3000"])
      expect(caddyfile).not.toMatch(new RegExp(`:${port}\\b`));
  });

  it("allows an error-report origin in the CSP only through the validated environment value", () => {
    expect(
      caddyfile.match(/connect-src 'self' wss:\/\/\{host\}\{\$SPA_CSP_CONNECT_EXTRA\};/g),
    ).toHaveLength(1);
    expect(caddyfile).not.toMatch(/sentry\.io/i);
    const entrypoint = read("deploy/caddy/entrypoint.sh");
    expect(entrypoint).toContain("^https://[A-Za-z0-9]");
    expect(entrypoint).toMatch(/exit 1/);
  });

  it("has a promtool unit test for every alert, firing and not firing", () => {
    const names = [...alerts.matchAll(/^ {6}- alert: (\w+)$/gm)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThanOrEqual(11);
    for (const name of names) {
      const cases = [
        ...alertTests.matchAll(new RegExp(`alertname: ${name}\\n\\s+exp_alerts:( \\[\\])?`, "g")),
      ];
      expect(cases.length, `${name}: cases`).toBeGreaterThanOrEqual(2);
      expect(
        cases.some((c) => c[1] === " []"),
        `${name}: a non-firing case`,
      ).toBe(true);
      expect(
        cases.some((c) => c[1] !== " []"),
        `${name}: a firing case`,
      ).toBe(true);
    }
  });

  it("covers every alert the founder asked for", () => {
    for (const name of [
      "Api5xxRateHigh",
      "ApiLatencyP95High",
      "OutboxBacklogOld",
      "PaymentReconciliationFailures",
      "PayoutStuck",
      "EngineNotReady",
      "WorkerHeartbeatStale",
      "BackupNotRun26h",
      "DiskSpaceLow",
    ])
      expect(alerts).toContain(`- alert: ${name}`);
  });
});
