import "reflect-metadata";
import { Controller, Get, HttpException, Post, type ExecutionContext } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../infrastructure/runtime-clients.js";
import {
  AuthorityBootGate,
  AuthorityGenerationGuard,
  AuthorityGenerationMonitor,
} from "./authority-generation.guard.js";
import {
  AUTHORITY_EXEMPT_ROUTES,
  classifyRoute,
  routeKeyOf,
} from "./authority-route-classification.js";

@Controller("auth")
class FixtureAuthController {
  @Post("login")
  login() {
    return "ok";
  }
}

@Controller("billing")
class FixtureBillingController {
  @Post("quotes")
  quote() {
    return "ok";
  }
  @Get("dashboard")
  read() {
    return "ok";
  }
}

const row = (phase: string, generation: number) => ({
  generation,
  phase,
  manifest_sha256: null,
  watermark: null,
  frozen_at: null,
  switched_at: null,
  version: "1",
});

function harness(initial: () => Promise<{ rows: unknown[] }>) {
  let clock = 1_000;
  const query = vi.fn(initial);
  const clients = { database: { query } } as unknown as RuntimeClients;
  const monitor = new AuthorityGenerationMonitor(clients, { now: () => clock });
  const guard = new AuthorityGenerationGuard(monitor);
  return {
    query,
    monitor,
    guard,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function context(method: string, controller: object, handler: unknown): ExecutionContext {
  return {
    getType: () => "http",
    getClass: () => controller,
    getHandler: () => handler,
    switchToHttp: () => ({ getRequest: () => ({ method }) }),
  } as unknown as ExecutionContext;
}

const proto = (controller: new () => object) => controller.prototype as Record<string, unknown>;

async function refusal(promise: Promise<unknown>): Promise<HttpException> {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(HttpException);
  return error as HttpException;
}

describe("route classification", () => {
  it("builds the same key the pinned list uses and defaults every unlisted mutation to GUARDED", () => {
    expect(routeKeyOf(FixtureAuthController, proto(FixtureAuthController)["login"])).toBe(
      "POST /auth/login",
    );
    expect(classifyRoute("POST /auth/login")).toBe("EXEMPT");
    expect(classifyRoute("POST /billing/quotes")).toBe("GUARDED");
    expect(classifyRoute("POST /anything/new")).toBe("GUARDED");
    expect(classifyRoute("GET /billing/dashboard")).toBe("EXEMPT");
    expect(routeKeyOf(FixtureAuthController, "not a handler")).toBeNull();
    for (const reason of Object.values(AUTHORITY_EXEMPT_ROUTES))
      expect(reason.length).toBeGreaterThan(20);
  });
});

describe("authority generation guard", () => {
  const billing = proto(FixtureBillingController);
  const auth = proto(FixtureAuthController);

  it.each([
    ["PREPARING", 0],
    ["FROZEN", 0],
  ] as const)(
    "refuses a guarded mutation with 503 at %s but never a read or an exempt route",
    async (phase, generation) => {
      const { guard, query } = harness(() => Promise.resolve({ rows: [row(phase, generation)] }));
      const refused = await refusal(
        guard.canActivate(context("POST", FixtureBillingController, billing["quote"])),
      );
      expect(refused.getStatus()).toBe(503);
      expect(refused.getResponse()).toMatchObject({ code: "AUTHORITY_GENERATION_MISMATCH" });
      const queriesAfterRefusal = query.mock.calls.length;
      await expect(
        guard.canActivate(context("GET", FixtureBillingController, billing["read"])),
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(context("POST", FixtureAuthController, auth["login"])),
      ).resolves.toBe(true);
      // Reads and exempt routes never touch the generation row.
      expect(query.mock.calls.length).toBe(queriesAfterRefusal);
    },
  );

  it("allows a guarded mutation at LIVE generation 1 and refuses LIVE of another generation", async () => {
    const live = harness(() => Promise.resolve({ rows: [row("LIVE", 1)] }));
    await expect(
      live.guard.canActivate(context("POST", FixtureBillingController, billing["quote"])),
    ).resolves.toBe(true);
    const other = harness(() => Promise.resolve({ rows: [row("LIVE", 2)] }));
    expect(
      (
        await refusal(
          other.guard.canActivate(context("POST", FixtureBillingController, billing["quote"])),
        )
      ).getStatus(),
    ).toBe(503);
  });

  it("caches the row for 5 seconds and coalesces concurrent reads", async () => {
    const { guard, query, advance } = harness(() => Promise.resolve({ rows: [row("LIVE", 1)] }));
    const call = () =>
      guard.canActivate(context("POST", FixtureBillingController, billing["quote"]));
    await Promise.all([call(), call(), call()]);
    expect(query).toHaveBeenCalledTimes(1);
    advance(4_999);
    await call();
    expect(query).toHaveBeenCalledTimes(1);
    advance(1);
    await call();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("trusts the last LIVE verdict for 30 seconds while the row is unreadable, then fails closed", async () => {
    let failing = false;
    const { guard, advance } = harness(() =>
      failing
        ? Promise.reject(new Error("connection refused"))
        : Promise.resolve({ rows: [row("LIVE", 1)] }),
    );
    const call = () =>
      guard.canActivate(context("POST", FixtureBillingController, billing["quote"]));
    await expect(call()).resolves.toBe(true);
    failing = true;
    advance(6_000);
    await expect(call()).resolves.toBe(true);
    advance(23_999);
    await expect(call()).resolves.toBe(true);
    advance(1);
    expect((await refusal(call())).getStatus()).toBe(503);
  });

  it("fails closed immediately when the row was never readable", async () => {
    const { guard } = harness(() => Promise.reject(new Error("boom")));
    const refused = await refusal(
      guard.canActivate(context("POST", FixtureBillingController, billing["quote"])),
    );
    expect(refused.getResponse()).toMatchObject({ code: "AUTHORITY_GENERATION_MISMATCH" });
    expect(JSON.stringify(refused.getResponse())).not.toMatch(/boom|connection/);
  });

  it("ignores non-HTTP contexts", async () => {
    const { guard, query } = harness(() => Promise.resolve({ rows: [row("PREPARING", 0)] }));
    await expect(
      guard.canActivate({ getType: () => "rpc" } as unknown as ExecutionContext),
    ).resolves.toBe(true);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("authority boot gate", () => {
  const gate = (state: ReturnType<typeof row> | Error) =>
    new AuthorityBootGate({
      database: {
        query: () =>
          state instanceof Error ? Promise.reject(state) : Promise.resolve({ rows: [state] }),
      },
    } as unknown as RuntimeClients);

  it("boots only at LIVE generation 1", async () => {
    await expect(gate(row("LIVE", 1)).onApplicationBootstrap()).resolves.toBeUndefined();
    for (const state of [row("PREPARING", 0), row("FROZEN", 0), row("LIVE", 2)])
      await expect(gate(state).onApplicationBootstrap()).rejects.toMatchObject({
        code: "AUTHORITY_GENERATION_MISMATCH",
      });
    await expect(gate(new Error("down")).onApplicationBootstrap()).rejects.toMatchObject({
      code: "AUTHORITY_STATE_UNREADABLE",
    });
  });
});
