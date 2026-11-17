import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertRateLimit, RedisSecurityCoordinator } from "../security/redis-security.js";
import { RuntimeClients } from "./runtime-clients.js";

// R-06B: a request guarded by Redis security coordination must answer 503 quickly when Redis is
// down or black-holed, never wait on an endless connect, and must recover once Redis is back.

type FakeRedisMode = "silent" | "handshake-only" | "healthy";

interface FakeRedis {
  readonly port: number;
  readonly connections: () => number;
  setMode(mode: FakeRedisMode): void;
  dropConnections(): void;
  close(): Promise<void>;
}

/** Parses one RESP command array (`*N` of `$len` bulk strings); null while incomplete. */
function parseCommand(buffer: string): { args: string[]; length: number } | null {
  let cursor = 0;
  const line = (): string | null => {
    const end = buffer.indexOf("\r\n", cursor);
    if (end === -1) return null;
    const value = buffer.slice(cursor, end);
    cursor = end + 2;
    return value;
  };
  const header = line();
  if (header === null) return null;
  const count = Number(header.slice(1));
  const args: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const size = line();
    if (size === null) return null;
    const length = Number(size.slice(1));
    if (buffer.length < cursor + length + 2) return null;
    args.push(buffer.slice(cursor, cursor + length));
    cursor += length + 2;
  }
  return { args, length: cursor };
}

const SECURITY_COMMANDS = new Set(["EVAL", "SET", "GETDEL"]);

function replyFor(mode: FakeRedisMode, args: readonly string[]): string | null {
  if (mode === "silent") return null;
  const command = (args[0] ?? "").toUpperCase();
  if (mode === "handshake-only" && SECURITY_COMMANDS.has(command)) return null;
  if (command === "PING") return "+PONG\r\n";
  if (command === "EVAL") return "*2\r\n:1\r\n:60\r\n";
  if (command === "GETDEL") return "_\r\n";
  return "+OK\r\n";
}

async function fakeRedis(initialMode: FakeRedisMode, port = 0): Promise<FakeRedis> {
  let mode = initialMode;
  const sockets = new Set<net.Socket>();
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      for (let parsed = parseCommand(buffer); parsed; parsed = parseCommand(buffer)) {
        buffer = buffer.slice(parsed.length);
        const reply = replyFor(mode, parsed.args);
        if (reply !== null) socket.write(reply);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("No TCP address");
  return {
    port: address.port,
    connections: () => connections,
    setMode(next) {
      mode = next;
    },
    dropConnections() {
      for (const socket of sockets) socket.destroy();
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A local port with nothing listening on it (connect gets ECONNREFUSED). */
async function closedPort(): Promise<number> {
  const server = await fakeRedis("healthy");
  await server.close();
  return server.port;
}

async function elapsed<T>(operation: () => Promise<T>): Promise<{ error: unknown; ms: number }> {
  const started = Date.now();
  try {
    await operation();
    return { error: undefined, ms: Date.now() - started };
  } catch (error: unknown) {
    return { error, ms: Date.now() - started };
  }
}

const UNAVAILABLE = { code: "SECURITY_COORDINATION_UNAVAILABLE" };
/** The acceptance bound: a guarded request answers 503 well inside this (budget is ~1 s). */
const BOUND_MS = 3_000;

describe("RuntimeClients Redis time limits (R-06B)", () => {
  const created: RuntimeClients[] = [];
  const servers: FakeRedis[] = [];

  function clientsFor(port: number): RuntimeClients {
    // The database pools are lazy and never queried here; the URL is a placeholder.
    vi.stubEnv("DATABASE_URL", "postgresql://unused:unused@127.0.0.1:9/unused");
    vi.stubEnv("REDIS_URL", `redis://127.0.0.1:${port}`);
    const clients = new RuntimeClients();
    created.push(clients);
    return clients;
  }

  async function server(mode: FakeRedisMode, port?: number): Promise<FakeRedis> {
    const instance = await fakeRedis(mode, port);
    servers.push(instance);
    return instance;
  }

  afterEach(async () => {
    for (const clients of created.splice(0)) await clients.onApplicationShutdown();
    for (const instance of servers.splice(0)) await instance.close();
    vi.unstubAllEnvs();
  });

  it("fails a connect to a black-holed Redis with SECURITY_COORDINATION_UNAVAILABLE in bounded time", async () => {
    const silent = await server("silent");
    const clients = clientsFor(silent.port);

    const result = await elapsed(() => clients.connect());

    expect(result.error).toMatchObject(UNAVAILABLE);
    expect(result.ms).toBeLessThan(BOUND_MS);
  }, 15_000);

  it("wraps a refused connect as SECURITY_COORDINATION_UNAVAILABLE instead of a raw socket error", async () => {
    const clients = clientsFor(await closedPort());

    const result = await elapsed(() => clients.connect());

    expect(result.error).toMatchObject(UNAVAILABLE);
    expect(result.ms).toBeLessThan(BOUND_MS);
  }, 15_000);

  it("shares one bounded connect attempt between concurrent cold requests", async () => {
    const silent = await server("silent");
    const clients = clientsFor(silent.port);

    const results = await Promise.all([
      elapsed(() => clients.connect()),
      elapsed(() => clients.connect()),
      elapsed(() => clients.connect()),
    ]);

    for (const result of results) {
      expect(result.error).toMatchObject(UNAVAILABLE);
      expect(result.ms).toBeLessThan(BOUND_MS);
    }
    expect(silent.connections()).toBe(1);
  }, 15_000);

  it("fails a rate-limited request closed in bounded time when Redis stops answering commands", async () => {
    const stalled = await server("handshake-only");
    const clients = clientsFor(stalled.port);
    const coordinator = new RedisSecurityCoordinator(clients.redis);
    // Every call site connects first, then runs the guarded command.
    const guarded = (command: () => Promise<unknown>) =>
      elapsed(async () => {
        await clients.connect();
        await command();
      });

    const limited = await guarded(() => assertRateLimit(coordinator, "r06b", "subject", 1_000, 60));
    const ticket = await guarded(() => coordinator.putOnce("ticket:r06b", "value", 30));
    const consumed = await guarded(() => coordinator.consume("ticket:r06b"));
    const attempt = await guarded(() =>
      coordinator.reservePasswordAttempt(["rate:user:r06b", "rate:ip:r06b"], "attempt"),
    );

    for (const result of [limited, ticket, consumed, attempt]) {
      expect(result.error).toMatchObject(UNAVAILABLE);
      expect(result.ms).toBeLessThan(BOUND_MS);
    }

    // A stalled connection is closed, so the next request opens a fresh one once Redis answers.
    stalled.setMode("healthy");
    const recovered = await guarded(() =>
      assertRateLimit(coordinator, "r06b", "subject", 1_000, 60),
    );
    expect(recovered.error).toBeUndefined();
    expect(stalled.connections()).toBe(5);
  }, 30_000);

  it("connects on a later request once Redis is reachable again after a refused connect", async () => {
    const port = await closedPort();
    const clients = clientsFor(port);
    await clients.connect().catch(() => undefined);

    await server("healthy", port);
    const recovered = await elapsed(async () => {
      await clients.connect();
      await assertRateLimit(new RedisSecurityCoordinator(clients.redis), "r06b", "subject", 5, 60);
    });

    expect(recovered.error).toBeUndefined();
    expect(recovered.ms).toBeLessThan(BOUND_MS);
    expect(clients.redis.isReady).toBe(true);
  }, 20_000);

  it("connects on a later request once a black-holed Redis answers again", async () => {
    const redis = await server("silent");
    const clients = clientsFor(redis.port);
    await clients.connect().catch(() => undefined);

    redis.setMode("healthy");
    const recovered = await elapsed(async () => {
      await clients.connect();
      await assertRateLimit(new RedisSecurityCoordinator(clients.redis), "r06b", "subject", 5, 60);
    });

    expect(recovered.error).toBeUndefined();
    expect(recovered.ms).toBeLessThan(BOUND_MS);
    expect(redis.connections()).toBe(2);
  }, 20_000);

  it("survives a dropped Redis connection without an unhandled error and reconnects on demand", async () => {
    const healthy = await server("healthy");
    const clients = clientsFor(healthy.port);
    await clients.connect();
    const coordinator = new RedisSecurityCoordinator(clients.redis);
    await expect(assertRateLimit(coordinator, "r06b", "subject", 5, 60)).resolves.toBeUndefined();

    healthy.dropConnections();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const recovered = await elapsed(async () => {
      await clients.connect();
      await assertRateLimit(coordinator, "r06b", "subject", 5, 60);
    });

    expect(recovered.error).toBeUndefined();
    expect(recovered.ms).toBeLessThan(BOUND_MS);
    expect(healthy.connections()).toBe(2);
  }, 20_000);

  it("shuts down promptly while a connect to a black-holed Redis is in flight", async () => {
    const silent = await server("silent");
    const clients = clientsFor(silent.port);
    created.splice(created.indexOf(clients), 1);
    const connecting = elapsed(() => clients.connect());

    const shutdown = await elapsed(() => clients.onApplicationShutdown());

    expect(shutdown.error).toBeUndefined();
    expect(shutdown.ms).toBeLessThan(BOUND_MS);
    expect((await connecting).error).toMatchObject(UNAVAILABLE);
  }, 15_000);

  it("shuts down promptly when a connected Redis stops answering", async () => {
    const stalled = await server("healthy");
    const clients = clientsFor(stalled.port);
    created.splice(created.indexOf(clients), 1);
    await clients.connect();
    stalled.setMode("silent");

    const shutdown = await elapsed(() => clients.onApplicationShutdown());

    expect(shutdown.error).toBeUndefined();
    expect(shutdown.ms).toBeLessThan(BOUND_MS);
    expect(clients.redis.isOpen).toBe(false);
  }, 15_000);

  it("shuts down cleanly after a failed connect", async () => {
    const clients = clientsFor(await closedPort());
    await expect(clients.connect()).rejects.toMatchObject(UNAVAILABLE);
    created.splice(created.indexOf(clients), 1);

    await expect(clients.onApplicationShutdown()).resolves.toBeUndefined();
  }, 15_000);
});
