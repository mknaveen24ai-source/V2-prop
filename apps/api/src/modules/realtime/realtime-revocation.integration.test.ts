import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { once, type EventEmitter } from "node:events";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Module, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { createLaunchSymbolRegistry } from "@propfirm/providers";
import { createClient } from "redis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TraderRealtimeBroadcaster } from "../../../../engine/dist/modules/realtime/application/realtime-broadcaster.js";
import { ApiRealtimeTicketVerifier } from "../../../../engine/dist/modules/realtime/infrastructure/api-realtime-ticket-verifier.js";
import { TraderRealtimeServer } from "../../../../engine/dist/modules/realtime/presentation/trader-realtime-server.js";
import { createRealtimeRevocationHandler } from "../../../../engine/dist/modules/realtime/presentation/realtime-revocation-handler.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { ApiErrorFilter } from "../../platform/http/api-error.filter.js";
import { RealtimeRevocationService } from "../../platform/security/realtime-revocation.service.js";
import { TraderAuthService } from "../auth/trader/trader-auth.service.js";
import { UserApiService } from "../users/application/user-api.service.js";
import { RealtimeTicketService } from "./application/realtime-ticket.service.js";
import { InternalRealtimeTicketController } from "./presentation/realtime-auth.controller.js";

const SECRET = Buffer.from("phase1-cross-module-internal-secret-32-characters").toString("base64");
const requireEngine = createRequire(new URL("../../../../engine/package.json", import.meta.url));
interface TestSocket extends EventEmitter {
  readonly readyState: number;
  send(body: string): void;
  terminate(): void;
}
const WebSocket = requireEngine("ws") as {
  new (url: string, options: { origin: string }): TestSocket;
};

Object.assign(process.env, { INTERNAL_SERVICE_AUTH_SECRET: SECRET });

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

function address(server: Server): string {
  const bound = server.address();
  if (bound === null || typeof bound === "string") throw new Error("Missing bound address");
  return `http://127.0.0.1:${bound.port}`;
}

async function waitUntil(check: () => boolean, timeoutMilliseconds = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  while (!check()) {
    if (Date.now() >= deadline) throw new Error("Security transition did not complete");
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

/** One Engine -> API internal realtime call, as seen on the wire by the real verifier. */
interface InternalCall {
  readonly action: "consume" | "validate";
  readonly status: number;
  readonly bodyKeys: readonly string[];
}

describe("Phase 1 durable session invalidation across API and Engine sockets", () => {
  let database: IsolatedTestDatabase;
  // CI sets REDIS_URL=redis://localhost:6380; local runs point it at a disposable container
  // (output/phase06-handoff/test-env.sh) so no developer Redis is written to.
  const redis = createClient({ url: process.env["REDIS_URL"] ?? "redis://127.0.0.1:6380" });
  let clients: RuntimeClients;
  let tickets: RealtimeTicketService;
  let api: INestApplication;
  let apiUrl: string;
  let displayNumber = 0;
  const engines: { realtime: TraderRealtimeServer; server: Server }[] = [];
  const sockets: TestSocket[] = [];

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    await redis.connect();
    clients = {
      database: database.client,
      readinessDatabase: database.client,
      redis,
      connect: () => Promise.resolve(),
      onApplicationShutdown: () => Promise.resolve(),
    };
    tickets = new RealtimeTicketService(clients);
    @Module({
      controllers: [InternalRealtimeTicketController],
      providers: [{ provide: RealtimeTicketService, useValue: tickets }],
    })
    class FixtureModule {}
    api = await NestFactory.create(FixtureModule, { logger: false });
    api.setGlobalPrefix("api/v1");
    api.useGlobalFilters(new ApiErrorFilter());
    await api.listen(0, "127.0.0.1");
    apiUrl = `${address(api.getHttpServer() as Server)}/api/v1`;
  }, 30_000);

  afterEach(async () => {
    for (const socket of sockets.splice(0)) socket.terminate();
    for (const engine of engines.splice(0)) {
      await engine.realtime.stop();
      await closeServer(engine.server);
    }
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (api !== undefined) await api.close();
    if (redis.isOpen) await redis.quit();
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  async function user() {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,email_verified_at,status,token_version,created_at,updated_at,version)
       VALUES($1,$2,$3,$3,CURRENT_TIMESTAMP,'ACTIVE',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,0)`,
      [id, ++displayNumber, `${id}@example.test`],
    );
    return id;
  }

  async function session(userId: string, lifetimeMilliseconds = 60_000) {
    const sessionId = randomUUID();
    await database.client.query(
      `INSERT INTO trader_sessions(id,user_id,refresh_family_id,refresh_secret_hash,rotation_counter,token_version,created_at,last_active_at,expires_at,version)
       VALUES($1,$2,$3,$4,0,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,$5,0)`,
      [
        sessionId,
        userId,
        randomUUID(),
        "synthetic-not-a-real-credential",
        new Date(Date.now() + lifetimeMilliseconds),
      ],
    );
    return {
      subjectId: userId,
      sessionId,
      tokenVersion: 1n,
      surface: "TRADER" as const,
      role: "TRADER" as const,
    };
  }

  async function engine(validationInterval = 1_000) {
    const server = createServer();
    const broadcaster = new TraderRealtimeBroadcaster(
      {
        account: () => undefined,
        riskFreshness: () => ({ riskAvailability: "UNAVAILABLE", riskAsOf: null }),
        latestQuote: () => undefined,
      },
      {
        maximumBufferedBytes: 65_536,
        maximumCriticalQueueBytes: 16_384,
        maximumCriticalFrames: 16,
        maximumLossyFrames: 32,
      },
    );
    // Records what the REAL verifier sends and what the REAL strict API route answers, so a
    // test can tell a 401 session rejection from a 400 schema rejection.
    const internalCalls: InternalCall[] = [];
    const recordingFetch: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const action = url.endsWith("/validate") ? "validate" : "consume";
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : {};
      internalCalls.push({
        action,
        status: response.status,
        bodyKeys: Object.keys(body as Record<string, unknown>).sort(),
      });
      return response;
    };
    const verifier = new ApiRealtimeTicketVerifier(
      {
        apiBaseUrl: apiUrl,
        authSecret: SECRET,
        requestTimeoutMilliseconds: 250,
      },
      recordingFetch,
    );
    const realtime = new TraderRealtimeServer({
      server,
      authenticator: {
        authenticate: async (ticket) => ({ ...(await verifier.consume(ticket)), accountIds: [] }),
        validateSession: (identity) => verifier.validate(identity),
      },
      broadcaster,
      symbolRegistry: createLaunchSymbolRegistry(),
      path: "/realtime",
      allowedOrigins: ["http://localhost:3000"],
      authTimeoutMilliseconds: 1_000,
      heartbeatIntervalMilliseconds: 1_000,
      maximumInboundBytes: 1_024,
      sessionValidationIntervalMilliseconds: validationInterval,
    });
    server.on("request", createRealtimeRevocationHandler(realtime, SECRET));
    realtime.start();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    process.env["ENGINE_INTERNAL_URL"] = address(server);
    engines.push({ realtime, server });
    return {
      server,
      realtime,
      broadcaster,
      url: address(server).replace("http:", "ws:") + "/realtime",
      validations: () => internalCalls.filter((call) => call.action === "validate"),
    };
  }

  async function connect(
    engineUrl: string,
    principal: Awaited<ReturnType<typeof session>>,
    expectAccepted = true,
  ) {
    const { ticket } = await tickets.issue(principal);
    const socket = new WebSocket(engineUrl, { origin: "http://localhost:3000" });
    const frames: { type: string }[] = [];
    const closed: { code: number | undefined } = { code: undefined };
    socket.on("message", (body: Buffer) =>
      frames.push(JSON.parse(body.toString()) as { type: string }),
    );
    socket.on("close", (code: number) => {
      closed.code = code;
    });
    sockets.push(socket);
    await once(socket, "open");
    socket.send(JSON.stringify({ v: 1, type: "AUTH", token: ticket }));
    await waitUntil(() =>
      frames.some((frame) => frame.type === (expectAccepted ? "AUTH_OK" : "ERROR")),
    );
    if (expectAccepted)
      socket.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: ["EURUSD"] }));
    return { socket, frames, closed };
  }

  it("logout and owned revoke disconnect only the intended session, and reject its reconnect", async () => {
    const owner = await user(),
      other = await user();
    const first = await session(owner),
      second = await session(owner),
      foreign = await session(other);
    const host = await engine();
    const a = await connect(host.url, first),
      b = await connect(host.url, second),
      c = await connect(host.url, foreign);
    const auth = new TraderAuthService(
      clients,
      { prepare: () => "unused" },
      new RealtimeRevocationService(),
    );
    await auth.revokeSession(first, foreign.sessionId);
    expect(host.broadcaster.clientCount).toBe(3);
    await auth.logout(first);
    await waitUntil(() => a.socket.readyState === 3);
    expect(b.socket.readyState).toBe(1);
    expect(c.socket.readyState).toBe(1);
    expect(host.broadcaster.clientCount).toBe(2);
    const reconnect = await connect(host.url, first, false);
    await waitUntil(() => reconnect.socket.readyState === 3);
    await auth.revokeSession(second, second.sessionId);
    await waitUntil(() => b.socket.readyState === 3);
    expect(c.socket.readyState).toBe(1);
    expect(host.broadcaster.clientCount).toBe(1);
  });

  it.each(["TRADER_LOGOUT_ALL", "ADMIN_LOGOUT_ALL", "ADMIN_SUSPEND"] as const)(
    "%s invalidates all owner sockets after durable commit, preserving other users",
    async (action) => {
      const owner = await user(),
        other = await user();
      const principal = await session(owner);
      const host = await engine();
      const a = await connect(host.url, principal),
        b = await connect(host.url, await session(owner)),
        c = await connect(host.url, await session(other));
      const notification = new RealtimeRevocationService();
      if (action === "TRADER_LOGOUT_ALL") {
        await new TraderAuthService(clients, { prepare: () => "unused" }, notification).logoutAll(
          principal,
        );
      } else {
        const users = new UserApiService(clients, notification);
        if (action === "ADMIN_LOGOUT_ALL")
          await users.logoutAll(randomUUID(), owner, "Synthetic security test");
        else await users.suspend(randomUUID(), owner, "Synthetic security test");
      }
      await waitUntil(() => a.socket.readyState === 3 && b.socket.readyState === 3);
      expect(c.socket.readyState).toBe(1);
      expect(host.broadcaster.clientCount).toBe(1);
      const row = await database.client.query<{ revoked_at: Date | null }>(
        "SELECT revoked_at FROM trader_sessions WHERE id=$1",
        [principal.sessionId],
      );
      expect(row.rows[0]?.revoked_at).toBeInstanceOf(Date);
    },
  );

  it("lost notifications are closed by authoritative fallback; expired and wrong-version sessions cannot reconnect", async () => {
    const owner = await user();
    const principal = await session(owner);
    const host = await engine(200);
    const connection = await connect(host.url, principal);
    // [R-08] Positive control first: the session is healthy and stays connected through
    // real re-validation cycles. Only then is the durable revoke applied.
    await waitUntil(() => host.validations().length >= 2, 4_000);
    expect(connection.socket.readyState).toBe(1);
    expect(host.validations().every((call) => call.status === 200)).toBe(true);
    await database.client.query(
      "UPDATE trader_sessions SET revoked_at=CURRENT_TIMESTAMP WHERE id=$1",
      [principal.sessionId],
    );
    await waitUntil(() => connection.socket.readyState === 3);
    expect(host.broadcaster.clientCount).toBe(0);
    // [R-08] The close must be the API's 401 session rejection, not a 400 schema rejection.
    expect(host.validations().at(-1)?.status).toBe(401);
    expect(host.validations().some((call) => call.status === 400)).toBe(false);
    expect(connection.closed.code).toBe(4401);
    await expect(
      tickets.validate({ userId: owner, sessionId: principal.sessionId, tokenVersion: "1" }),
    ).rejects.toMatchObject({ code: "REALTIME_TICKET_SESSION_INVALID" });
    const expired = await session(owner, -1);
    await connect(host.url, expired, false);
    const wrongVersion = await session(owner);
    await database.client.query("UPDATE users SET token_version=2 WHERE id=$1", [owner]);
    await connect(host.url, wrongVersion, false);
  });

  it("[R-08] a healthy session stays connected across 3+ re-validation cycles; every /validate is a 200 with exactly the contract body", async () => {
    const owner = await user();
    const principal = await session(owner);
    const host = await engine(300); // validation every 150 ms
    const connection = await connect(host.url, principal);
    await waitUntil(() => host.validations().length >= 3, 4_000);
    const validations = host.validations();
    expect(validations.every((call) => call.status === 200)).toBe(true);
    expect(
      validations.every((call) => call.bodyKeys.join(",") === "sessionId,tokenVersion,userId"),
    ).toBe(true);
    expect(connection.socket.readyState).toBe(1);
    expect(connection.closed.code).toBeUndefined();
    expect(host.broadcaster.clientCount).toBe(1);
    expect(host.realtime.connectionCount).toBe(1);
    // AUTH_OK, the initial SNAPSHOT, the SUBSCRIBE SNAPSHOT and one reconciliation SNAPSHOT per cycle.
    expect(
      connection.frames.filter((frame) => frame.type === "SNAPSHOT").length,
    ).toBeGreaterThanOrEqual(3);
    expect(connection.frames.some((frame) => frame.type === "ERROR")).toBe(false);
  });

  it("[R-08] a token_version bump closes an already-connected socket via fallback validation with a 401", async () => {
    const owner = await user();
    const principal = await session(owner);
    const host = await engine(200);
    const connection = await connect(host.url, principal);
    await waitUntil(() => host.validations().length >= 1, 4_000);
    expect(connection.socket.readyState).toBe(1);
    expect(host.validations().every((call) => call.status === 200)).toBe(true);
    await database.client.query("UPDATE users SET token_version=2 WHERE id=$1", [owner]);
    await waitUntil(() => connection.socket.readyState === 3);
    expect(host.broadcaster.clientCount).toBe(0);
    expect(host.validations().at(-1)?.status).toBe(401);
    expect(host.validations().some((call) => call.status === 400)).toBe(false);
    expect(connection.closed.code).toBe(4401);
  });

  it("[R-08] the internal validate route stays strict: extra keys are a 400, the 3-field body is a 200", async () => {
    // Pins the contract the Engine verifier must meet. The fix for R-08 is on the Engine side;
    // relaxing this schema to accept unknown keys would hide a repeat of the regression.
    const owner = await user();
    const principal = await session(owner);
    const post = (body: Record<string, unknown>) =>
      fetch(`${apiUrl}/internal/realtime/tickets/validate`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${SECRET}` },
        body: JSON.stringify(body),
      });
    const reference = { userId: owner, sessionId: principal.sessionId, tokenVersion: "1" };
    expect((await post(reference)).status).toBe(200);
    const wide = await post({
      ...reference,
      sessionExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      accountIds: [],
    });
    expect(wide.status).toBe(400);
    expect(JSON.stringify(await wide.json())).toContain("VALIDATION_FAILED");
  });

  it("local authoritative expiry closes idle sockets and internal HTTP validation rejects browser callers", async () => {
    const owner = await user(),
      principal = await session(owner, 500);
    const host = await engine();
    const connection = await connect(host.url, principal);
    await waitUntil(() => connection.socket.readyState === 3);
    expect(host.broadcaster.clientCount).toBe(0);
    const response = await fetch(`${apiUrl}/internal/realtime/tickets/validate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${SECRET}`,
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ userId: owner, sessionId: principal.sessionId, tokenVersion: "1" }),
    });
    expect(response.status).toBe(401);
  });
});
