import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { EngineRuntime } from "../application/index.js";
import { createEngineHealthHandler } from "./engine-health-handler.js";

function marketData(ready: boolean) {
  return {
    start: () => Promise.resolve(),
    updateRequiredSymbols: () => undefined,
    isReady: () => ready,
    reconcile: () => ready,
    onStateChange: () => () => undefined,
    stopAccepting: () => undefined,
    stop: () => Promise.resolve(),
  };
}

describe("Engine health endpoints", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server?.listening === true) {
      await new Promise<void>((resolve, reject) => {
        server?.close((error) => (error === undefined ? resolve() : reject(error)));
      });
    }
  });

  async function serve(runtime: EngineRuntime): Promise<string> {
    server = createServer(
      createEngineHealthHandler(runtime, { serviceName: "engine", appVersion: "day29" }),
    );
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    return `http://127.0.0.1:${address.port}`;
  }

  it("keeps liveness separate while unresolved ownership makes readiness unavailable", async () => {
    const runtime = new EngineRuntime(
      "engine-loser",
      {
        load: () => Promise.reject(new Error("must not hydrate")),
        ping: () => Promise.resolve(true),
      },
      { acquire: () => Promise.resolve(false), release: () => Promise.resolve() },
      marketData(false),
    );
    await runtime.start();
    const baseUrl = await serve(runtime);

    const live = await fetch(`${baseUrl}/live`);
    const ready = await fetch(`${baseUrl}/ready`);
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ service: "engine", status: "alive" });
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({
      service: "engine",
      status: "not-ready",
      phase: "OWNERSHIP_UNRESOLVED",
    });
  });

  it("reports ready and exposes only minimum version metadata", async () => {
    const runtime = new EngineRuntime(
      "engine-ready",
      {
        load: () => Promise.resolve({ accounts: [], hydratedAt: new Date() }),
        ping: () => Promise.resolve(true),
      },
      { acquire: () => Promise.resolve(true), release: () => Promise.resolve() },
      marketData(true),
    );
    await runtime.start();
    const baseUrl = await serve(runtime);

    const ready = await fetch(`${baseUrl}/ready`);
    const version = await fetch(`${baseUrl}/version`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({ status: "ready", phase: "READY" });
    expect(await version.json()).toEqual({ service: "engine", version: "day29" });
  });
});
