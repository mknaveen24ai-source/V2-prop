import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import { PASSWORD, rawRequest, state, surfaceClient } from "../lib/stack.mjs";

// Phase 04 edge (deploy/Caddyfile). The stack runs Caddy with ADMIN_ALLOWED_CIDRS =
// "127.0.0.1/32 ::1/128": the suite is the inside client, 127.0.0.2 an outside one.
const OUTSIDE = "127.0.0.2";
const hostOf = (surface) => new URL(state.origins[surface]).host;
const caddy = (surface) => state.urls[`caddy${surface[0].toUpperCase()}${surface.slice(1)}`];
const viaCaddy = (surface, options) =>
  rawRequest(caddy(surface), {
    ...options,
    headers: { host: hostOf(surface), ...options.headers },
  });

describe("[S-08] Admin and Support IP allowlist", () => {
  it.each(["admin", "support"])(
    "the %s host answers a client inside the allowlist",
    async (surface) => {
      for (const path of ["/", "/api/v1/health/live"]) {
        expect((await viaCaddy(surface, { path })).status, path).toBe(200);
      }
    },
  );

  it.each(["admin", "support"])(
    "the %s host refuses a client outside the allowlist, app and API alike",
    async (surface) => {
      for (const path of ["/", "/login", "/api/v1/health/live", `/api/v1/${surface}/auth/login`]) {
        const response = await viaCaddy(surface, { path, localAddress: OUTSIDE });
        expect(response.status, path).toBe(403);
        expect(response.text, path).toBe("");
      }
    },
  );

  it.each(["admin", "support"])(
    "a spoofed X-Forwarded-For does not let an outside client into the %s host",
    async (surface) => {
      const response = await viaCaddy(surface, {
        path: "/api/v1/health/live",
        localAddress: OUTSIDE,
        headers: { "x-forwarded-for": "127.0.0.1", "x-real-ip": "127.0.0.1" },
      });
      expect(response.status).toBe(403);
    },
  );

  // Review finding: the staff APIs must not be reachable around the allowlist via the trader host.
  it.each([
    "/api/v1/admin/auth/login",
    "/API/V1/ADMIN/auth/login",
    "/api/v1/admin",
    "/api/v1/support-agent/auth/login",
    "/api/v1/x/../support-agent/auth/login",
  ])("the trader host does not serve the staff API (%s)", async (path) => {
    const response = await viaCaddy("trader", {
      method: "POST",
      path,
      localAddress: OUTSIDE,
      headers: { origin: state.origins.admin },
      body: {},
    });
    expect(response.status).toBe(404);
    expect(response.json).toBeUndefined();
  });

  it.each(["trader", "marketing"])("the %s host is not restricted", async (surface) => {
    expect((await viaCaddy(surface, { path: "/", localAddress: OUTSIDE })).status).toBe(200);
  });
});

describe("[DV-04] real client IP through Caddy (API TRUSTED_PROXY_HOPS=1)", () => {
  // The per-IP register window keys on sha256 of the address the API resolved
  // (rateLimitFingerprint in apps/api/src/platform/security/redis-security.ts).
  const fingerprint = (ip) => createHash("sha256").update(`${ip.length}:${ip};`).digest("hex");
  const registerWindowExists = (ip) =>
    execFileSync("docker", [
      "exec",
      "pf-sec-redis",
      "redis-cli",
      "EXISTS",
      `rate:trader:register:ip:${fingerprint(ip)}`,
    ])
      .toString()
      .trim() === "1";

  it("the API keys per-IP limits on the client's address, not a client-sent X-Forwarded-For", async () => {
    const spoofed = "203.0.113.77";
    const client = surfaceClient("trader");
    const response = await client.post(
      "/api/v1/auth/register",
      {
        firstName: "Edge",
        lastName: "Client",
        email: `edge-${randomUUID()}@example.test`,
        country: "IN",
        password: PASSWORD,
        passwordConfirmation: PASSWORD,
        acceptTerms: true,
        acceptPrivacy: true,
        acceptRiskDisclosure: true,
        acceptMarketing: false,
      },
      { localAddress: OUTSIDE, headers: { "x-forwarded-for": spoofed, "x-real-ip": spoofed } },
    );
    expect(response.status).toBeLessThan(300);
    expect(registerWindowExists(OUTSIDE)).toBe(true);
    expect(registerWindowExists(spoofed)).toBe(false);
  });
});

describe("[DV-04] request limits at the edge", () => {
  const plain = { "content-type": "application/octet-stream" };

  it("refuses an API body over 1 MB at the edge", async () => {
    const response = await viaCaddy("trader", {
      method: "POST",
      path: "/api/v1/auth/login",
      headers: plain,
      body: Buffer.alloc(1_100_000, 0x61),
    });
    expect(response.status).toBe(413);
    // Caddy's own refusal, not the API's JSON error, still with the hardening headers.
    expect(response.json).toBeUndefined();
    expect(response.headers["strict-transport-security"]).toContain("max-age=31536000");
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("marketing error responses keep the CSP and hardening headers", async () => {
    for (const [method, path, expected] of [
      ["GET", "/no-such-page", 404],
      ["POST", "/", 405],
    ]) {
      const response = await viaCaddy("marketing", { method, path });
      expect(response.status, method).toBe(expected);
      expect(response.headers["content-security-policy"], method).toContain("default-src");
      expect(response.headers["x-frame-options"], method).toBe("DENY");
    }
  });

  it("lets a KYC submission body up to the API's own limit through", async () => {
    const response = await viaCaddy("trader", {
      method: "POST",
      path: "/api/v1/kyc/00000000-0000-4000-8000-000000000000/submissions",
      headers: { "content-type": "application/json", origin: state.origins.trader },
      body: Buffer.alloc(5_000_000, 0x61),
    });
    // The API answers (no session, no CSRF token); the edge did not cut the body.
    expect(response.status).not.toBe(413);
    expect(response.json?.error?.code).toBeDefined();
  });

  it("closes a connection whose request headers do not arrive within 10 s", async () => {
    const started = Date.now();
    const closedAfter = await new Promise((resolve, reject) => {
      const socket = connect(new URL(caddy("trader")).port, "127.0.0.1", () =>
        socket.write(`GET / HTTP/1.1\r\nHost: ${hostOf("trader")}\r\n`),
      );
      socket.on("error", reject);
      socket.on("close", () => resolve(Date.now() - started));
      socket.resume();
    });
    expect(closedAfter).toBeGreaterThanOrEqual(9_000);
    expect(closedAfter).toBeLessThan(15_000);
  }, 20_000);
});

// O-01: Prometheus metrics live on their own internal ports (API_METRICS_PORT / ENGINE_METRICS_PORT /
// WORKER_HEALTH_PORT), never published and never routed by Caddy. The edge must not expose them
// on any host, under any path or Host-header trick.
describe("[O-01] metrics are unreachable through the edge", () => {
  const surfaces = ["trader", "admin", "support", "marketing"];
  const paths = [
    "/metrics",
    "/metrics/",
    "/METRICS",
    "//metrics",
    "/%6Detrics",
    "/api/v1/metrics",
    "/api/v1/health/metrics",
    "/api/v1/../metrics",
    "/internal/metrics",
    "/realtime/metrics",
    "/health",
  ];
  const exposesPrometheus = (response) =>
    /# HELP |# TYPE |nodejs_eventloop_lag_seconds|prop_venturas_|process_cpu_/.test(
      response.text,
    ) || /version=0\.0\.4|openmetrics/i.test(response.headers["content-type"] ?? "");

  it("the metrics listeners are live on loopback (so the checks below are not vacuous)", async () => {
    for (const base of [state.urls.apiMetrics, state.urls.engineMetrics]) {
      const response = await rawRequest(base, { path: "/metrics" });
      expect(response.status, base).toBe(200);
      expect(response.text, base).toContain("nodejs_eventloop_lag_seconds");
    }
    expect((await rawRequest(state.urls.apiMetrics, { path: "/metrics" })).text).toContain(
      "prop_venturas_http_request_duration_seconds",
    );
  });

  it.each(surfaces)("the %s host serves no metrics under any path", async (surface) => {
    for (const path of paths) {
      for (const localAddress of [undefined, OUTSIDE]) {
        const response = await viaCaddy(surface, { path, localAddress });
        expect(exposesPrometheus(response), `${surface} ${path} ${localAddress ?? "inside"}`).toBe(
          false,
        );
      }
    }
  });

  it("the API and Engine paths proxied by the edge never reach a metrics route", async () => {
    for (const path of ["/api/v1/metrics", "/api/v1/internal/metrics"]) {
      const response = await viaCaddy("trader", { path });
      expect([404, 401, 403]).toContain(response.status);
      expect(exposesPrometheus(response), path).toBe(false);
    }
    const realtime = await viaCaddy("trader", { path: "/realtime/metrics" });
    expect(exposesPrometheus(realtime)).toBe(false);
  });

  it("a request naming a metrics port as Host or upstream gets nothing from the edge", async () => {
    const ports = [
      new URL(state.urls.apiMetrics).port,
      new URL(state.urls.engineMetrics).port,
      "4001",
      "4101",
      "4200",
    ];
    for (const port of ports) {
      for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `api:${port}`]) {
        const response = await rawRequest(caddy("trader"), {
          path: "/metrics",
          headers: { host, "x-forwarded-host": host, "x-forwarded-port": port },
        });
        expect(exposesPrometheus(response), host).toBe(false);
      }
    }
  });
});
