import { once } from "node:events";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HealthService } from "../../modules/health/health.service.js";
import { assertRateLimit, RedisSecurityCoordinator } from "../security/redis-security.js";
import { RuntimeClients } from "./runtime-clients.js";

// R-06B: a request guarded by Redis security coordination must answer 503 quickly when Redis is
// down or black-holed, never wait on an endless connect, and must recover once Redis is back.

/** `reset` accepts a TCP connection and resets it at once, so the client's connect fails. */
type FakeRedisMode = "silent" | "handshake-only" | "healthy" | "reset";

interface FakeRedis {
  readonly port: number;
  readonly connections: () => number;
  /** Connections the server still holds open. */
  readonly openConnections: () => number;
  /** How many times a command (upper case) has arrived, answered or not. */
  readonly received: (command: string) => number;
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
  const received = new Map<string, number>();
  const server = net.createServer((socket) => {
    connections += 1;
    socket.on("error", () => undefined);
    if (mode === "reset") {
      socket.resetAndDestroy();
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      for (let parsed = parseCommand(buffer); parsed; parsed = parseCommand(buffer)) {
        buffer = buffer.slice(parsed.length);
        const command = (parsed.args[0] ?? "").toUpperCase();
        received.set(command, (received.get(command) ?? 0) + 1);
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
    openConnections: () => sockets.size,
    received: (command) => received.get(command) ?? 0,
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

/** Polls a condition for up to `limitMilliseconds`; the caller asserts the final value. */
async function until(condition: () => boolean, limitMilliseconds = 2_000): Promise<void> {
  const deadline = Date.now() + limitMilliseconds;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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
  const holders: net.Socket[] = [];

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

  /** A local port where a connect is refused (ECONNREFUSED) until the test ends. A connected
   * client socket keeps the port bound without listening, so no other listener (another test
   * worker binding port 0, for example) can take it while the test runs. Closing a server and
   * reusing its port, as before, left that window open. */
  async function refusedPort(): Promise<number> {
    const anchor = await server("healthy");
    const holder = net.connect(anchor.port, "127.0.0.1");
    holders.push(holder);
    holder.on("error", () => undefined);
    await once(holder, "connect");
    const port = holder.localPort;
    if (port === undefined) throw new Error("No local port");
    return port;
  }

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const clients of created.splice(0)) await clients.onApplicationShutdown();
    for (const holder of holders.splice(0)) holder.destroy();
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
    const clients = clientsFor(await refusedPort());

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

  it("connects on a later request once Redis is reachable again after a failed connect", async () => {
    // The server holds its port throughout, so no other process can take it between the
    // failed connect and the recovery.
    const redis = await server("reset");
    const clients = clientsFor(redis.port);
    await expect(clients.connect()).rejects.toMatchObject(UNAVAILABLE);

    redis.setMode("healthy");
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
    const clients = clientsFor(await refusedPort());
    await expect(clients.connect()).rejects.toMatchObject(UNAVAILABLE);
    created.splice(created.indexOf(clients), 1);

    await expect(clients.onApplicationShutdown()).resolves.toBeUndefined();
  }, 15_000);

  // R-06C

  it("reconnects when a destroy during the TCP connect left the client ready but not open", async () => {
    const healthy = await server("healthy");
    const clients = clientsFor(healthy.port);
    // A destroy (shutdown, or a timed-out command elsewhere) while the TCP connect is pending
    // does not stop node-redis from finishing that connect: the client then reports ready but
    // not open, and every command on it fails as closed.
    const first = clients.connect();
    clients.redis.destroy();
    await first.catch(() => undefined);
    expect({ ready: clients.redis.isReady, open: clients.redis.isOpen }).toEqual({
      ready: true,
      open: false,
    });

    const recovered = await elapsed(async () => {
      await clients.connect();
      await assertRateLimit(new RedisSecurityCoordinator(clients.redis), "r06c", "subject", 5, 60);
    });

    expect(recovered.error).toBeUndefined();
    expect(recovered.ms).toBeLessThan(BOUND_MS);
    expect(clients.redis.isOpen).toBe(true);
    // The stale socket from the abandoned connect is closed, not left behind.
    await until(() => healthy.openConnections() === 1);
    expect(healthy.openConnections()).toBe(1);
  }, 15_000);

  it("rejects only with SECURITY_COORDINATION_UNAVAILABLE when the client's connect throws synchronously", async () => {
    const clients = clientsFor(await refusedPort());
    vi.spyOn(clients.redis, "connect").mockImplementation(() => {
      throw new Error("Socket already opened");
    });

    await expect(clients.connect()).rejects.toMatchObject(UNAVAILABLE);
  }, 15_000);

  it("makes a repeated shutdown a no-op that returns the first shutdown's promise", async () => {
    const healthy = await server("healthy");
    const clients = clientsFor(healthy.port);
    created.splice(created.indexOf(clients), 1);
    await clients.connect();

    const first = clients.onApplicationShutdown();
    const second = clients.onApplicationShutdown();

    expect(second).toBe(first);
    await expect(first).resolves.toBeUndefined();
    await expect(clients.onApplicationShutdown()).resolves.toBeUndefined();
  }, 15_000);

  it("sends at most one readiness PING to a Redis that accepts and never answers (TCP black hole)", async () => {
    const redis = await server("healthy");
    const clients = clientsFor(redis.port);
    await clients.connect();
    redis.setMode("silent");
    const health = new HealthService(clients, 200);

    const probes = [];
    for (let probe = 0; probe < 3; probe += 1) probes.push(await elapsed(() => health.ready()));

    for (const probe of probes) {
      expect(probe.error).toMatchObject({ response: { code: "SERVICE_NOT_READY" }, status: 503 });
      expect(probe.ms).toBeLessThan(BOUND_MS);
    }
    await until(() => redis.received("PING") > 1, 300);
    expect(redis.received("PING")).toBe(1);
  }, 15_000);
});
