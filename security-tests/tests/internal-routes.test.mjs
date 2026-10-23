import { describe, expect, it } from "vitest";
import { rawRequest } from "../lib/http.mjs";
import { state } from "../lib/stack.mjs";

const traderHost = new URL(state.origins.trader).host;
const viaCaddy = (method, path, host = traderHost, headers = {}) =>
  rawRequest(state.urls.caddyTrader, {
    method,
    path,
    headers: { host, ...headers },
    body: method === "POST" ? {} : undefined,
  });
// The Engine's internal handlers answer INTERNAL_AUTHENTICATION_FAILED; anything else never reached them.
const reachedEngineInternal = (response) =>
  response.text.includes("INTERNAL_AUTHENTICATION_FAILED");

const engineVariants = [
  "/internal/v1/trading/orders",
  "//internal/v1/trading/orders",
  "/Internal/v1/trading/orders",
  "/internal/v1/trading/orders/",
  "/internal/v1/trading/orders.",
  "/%69nternal/v1/trading/orders",
  "/realtime/../internal/v1/trading/orders",
  "/realtime/..%2finternal/v1/trading/orders",
  "/realtime%2f..%2finternal/v1/trading/orders",
  "/realtime/%2e%2e/internal/v1/trading/orders",
  "/realtime/%252e%252e/internal/v1/trading/orders",
  "/realtime/..;/internal/v1/trading/orders",
  "/realtime//internal/v1/trading/orders",
  "/REALTIME/../internal/v1/trading/orders",
  "/realtime./../internal/v1/trading/orders",
  "/realtime\\..\\internal/v1/trading/orders",
  "/api/../internal/v1/trading/orders",
  "/api/v1/../../internal/v1/realtime/revoke",
  "/realtime/../internal/v1/realtime/revoke",
];

describe("[Internal routes] Engine /internal/v1/* through Caddy", () => {
  it("the Engine internal handler is reachable directly (control)", async () => {
    const response = await rawRequest(state.urls.engine, {
      method: "POST",
      path: "/internal/v1/trading/orders",
      body: {},
    });
    expect(response.status).toBe(401);
    expect(reachedEngineInternal(response)).toBe(true);
  });

  it.each(
    engineVariants.flatMap((path) => [
      ["GET", path],
      ["POST", path],
    ]),
  )("%s %s never reaches an Engine internal handler from the trader host", async (method, path) => {
    expect(reachedEngineInternal(await viaCaddy(method, path))).toBe(false);
  });

  it.each(["admin", "support"])(
    "the %s host has no route to the Engine at all",
    async (surface) => {
      const host = new URL(state.origins[surface]).host;
      const base = state.urls[`caddy${surface[0].toUpperCase()}${surface.slice(1)}`];
      for (const path of [
        "/realtime",
        "/realtime/../internal/v1/trading/orders",
        "/internal/v1/trading/orders",
      ]) {
        const response = await rawRequest(base, {
          method: "POST",
          path,
          headers: { host },
          body: {},
        });
        expect(reachedEngineInternal(response)).toBe(false);
      }
    },
  );
});

describe("[Internal routes] API /api/v1/internal/* through Caddy", () => {
  const internal = [
    "/api/v1/internal/realtime/tickets/consume",
    "/api/v1/internal/realtime/tickets/validate",
    "/api/v1/internal/payments/reconcile",
    "/api/v1/internal/challenges/attempts/00000000-0000-4000-8000-000000000000/evaluate-completion",
    "/api/v1/internal/competitions/awards/00000000-0000-4000-8000-000000000000/fulfill-free-challenge",
  ];

  it.fails.each(internal)(
    "[S-05] %s is not routed to the API from the public trader host",
    async (path) => {
      const response = await viaCaddy("POST", path);
      // Secure target: the proxy denies the path (e.g. 403/404 before the API sees it).
      expect(response.text).not.toMatch(/INTERNAL_AUTHENTICATION_FAILED|VALIDATION_FAILED/);
    },
  );

  it.each(internal)("%s still refuses a browser request without the bearer", async (path) => {
    const response = await viaCaddy("POST", path, traderHost, {
      "content-type": "application/json",
    });
    expect([400, 401]).toContain(response.status);
    expect(response.status).not.toBe(200);
  });

  it.each(internal)(
    "%s refuses a request carrying a browser Origin even with the bearer",
    async (path) => {
      const response = await viaCaddy("POST", path, traderHost, {
        authorization: `Bearer ${state.secrets.internal}`,
        origin: state.origins.trader,
      });
      expect(response.status).not.toBe(200);
      expect(response.status).not.toBe(201);
    },
  );

  it.fails("[S-13] internal ticket consume authenticates before validating the body", async () => {
    const response = await viaCaddy("POST", "/api/v1/internal/realtime/tickets/consume");
    expect(response.status).toBe(401);
  });
});
