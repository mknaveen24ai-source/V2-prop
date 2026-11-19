import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { SecurityCoordinationUnavailableError } from "../../../platform/security/redis-security.js";
import type * as AuthShared from "../shared/index.js";
import { TraderAuthService } from "./trader-auth.service.js";

// R-06C: a correct payout password must not be refused, with a false DENIED audit, because
// another request's Redis timeout closed the shared connection between the attempt
// reservation and its release. The release reconnects first and still fails closed.

vi.mock("../shared/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof AuthShared>();
  return { ...actual, verifyPassword: vi.fn(() => Promise.resolve(true)) };
});

beforeEach(() => {
  Object.assign(process.env, {
    APP_ENV: "test",
    NODE_ENV: "test",
    DATABASE_URL: process.env["DATABASE_URL"] ?? "postgresql://unused:unused@127.0.0.1:9/unused",
    REDIS_URL: process.env["REDIS_URL"] ?? "redis://127.0.0.1:9",
  });
});

/** Like node-redis: a command on a client that is not ready fails as closed. */
function harness(options: { reconnect?: () => Promise<void> } = {}) {
  const state = { ready: false };
  const events: string[] = [];
  const redis = {
    get isReady() {
      return state.ready;
    },
    get isOpen() {
      return state.ready;
    },
    destroy: () => {
      state.ready = false;
    },
    eval: vi.fn<
      (script: string, options: { keys: string[]; arguments: string[] }) => Promise<number>
    >(() => (state.ready ? Promise.resolve(1) : Promise.reject(new Error("The client is closed")))),
  };
  let connects = 0;
  const connect = vi.fn(() => {
    connects += 1;
    if (connects > 1 && options.reconnect) return options.reconnect();
    state.ready = true;
    return Promise.resolve();
  });
  const database = {
    query: vi.fn((sql: string, parameters: readonly unknown[]) => {
      if (sql.includes("INSERT INTO security_events")) {
        events.push(String(parameters[3]));
        return Promise.resolve({ rows: [], rowCount: 1 });
      }
      // Another request's timed-out command closes the shared connection meanwhile.
      redis.destroy();
      return Promise.resolve({
        rows: [{ password_hash: "fixture-hash", status: "ACTIVE" }],
        rowCount: 1,
      });
    }),
  };
  const clients = {
    database,
    readinessDatabase: database,
    redis,
    connect,
    onApplicationShutdown: () => Promise.resolve(),
  } as unknown as RuntimeClients;
  const auth = new TraderAuthService(clients, { prepare: () => "unused-fixture" });
  const verify = () =>
    auth.verifyPasswordReentry("8d6f1f53-3c5e-4a43-9f39-0d5b8a3c2f10", "correct", {
      ip: "192.0.2.61",
      sessionId: "5f0c7a52-90a4-4f0b-8f0e-2a4b1c6d7e81",
    });
  return { verify, events, connect, redis };
}

describe("payout password release after a concurrent Redis timeout (R-06C)", () => {
  it("reconnects before releasing a successful attempt and audits only the success", async () => {
    const { verify, events, connect, redis } = harness();

    await expect(verify()).resolves.toBe(true);

    expect(events).toEqual(["PAYOUT_PASSWORD_REENTRY_SUCCEEDED"]);
    expect(connect).toHaveBeenCalledTimes(2);
    // Reservation, then the release of that same attempt.
    expect(redis.eval).toHaveBeenCalledTimes(2);
    const [, release] = redis.eval.mock.calls;
    expect(release?.[1].arguments).toHaveLength(1);
  });

  it("fails closed with a DENIED audit when the reconnect before the release fails", async () => {
    const { verify, events, redis } = harness({
      reconnect: () =>
        Promise.reject(new SecurityCoordinationUnavailableError("Security coordination failed")),
    });

    await expect(verify()).rejects.toMatchObject({ code: "SECURITY_COORDINATION_UNAVAILABLE" });

    expect(events).toEqual(["PAYOUT_PASSWORD_REENTRY_SUCCEEDED", "PAYOUT_PASSWORD_REENTRY_DENIED"]);
    // The reservation is kept: no release was sent on a connection that could not open.
    expect(redis.eval).toHaveBeenCalledTimes(1);
  });
});
