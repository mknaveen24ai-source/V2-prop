import { Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { createDatabaseClient, type DatabaseClient } from "@propfirm/database";
import { createClient, type RedisClientType } from "redis";
import { SecurityCoordinationUnavailableError } from "../security/redis-security.js";

/** R-04: readiness probes must never queue behind request traffic, so they own a tiny pool.
 * It opens at most two short-lived connections per API process and fails fast. */
const READINESS_POOL = Object.freeze({
  max: 2,
  connectionTimeoutMillis: 1_000,
  idleTimeoutMillis: 10_000,
  statement_timeout: 1_500,
  query_timeout: 1_500,
  application_name: "prop-venturas-api-readiness",
});

/** R-06B: Redis guards rate limits, one-time tickets and password attempts. When it is down or
 * black-holed, a guarded request must answer 503 within a fixed bound, never wait.
 * R-06C: that bound for opening Redis is `connectMilliseconds + abandonMilliseconds` = 1.75 s
 * (see `RuntimeClients.connect()`). */
const REDIS_TIME_LIMITS = Object.freeze({
  /** TCP/TLS connect, enforced by the client socket (it closes the attempt itself). */
  socketConnectMilliseconds: 1_000,
  /** Whole connect including the HELLO/CLIENT handshake, which the socket limit does not cover.
   * It is longer than the socket limit so a stalled TCP connect always ends on its own first. */
  connectMilliseconds: 1_500,
  /** Time a command may wait to be written. The reply wait is bounded by the security
   * coordinator, because the client drops this limit once a command is on the wire. */
  commandQueueMilliseconds: 1_000,
  /** Graceful QUIT on shutdown before the socket is destroyed. */
  quitMilliseconds: 1_000,
  /** Upper bound on waiting for an abandoned connect attempt to unwind after destroy(). */
  abandonMilliseconds: 250,
});

function within<T>(operation: Promise<T>, timeoutMilliseconds: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("REDIS_TIME_LIMIT_EXCEEDED")),
      timeoutMilliseconds,
    );
    void operation.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error("REDIS_FAILURE", { cause: error }));
      },
    );
  });
}

const logger = new Logger("RuntimeClients");

/** Connect state per client. It lives outside the class so `RuntimeClients` keeps its public,
 * structural shape (tests substitute plain objects for it). */
interface RedisLifecycle {
  /** One connect attempt shared by every request that arrives while the client is not ready. */
  connecting: Promise<void> | undefined;
  outageReported: boolean;
}

const lifecycles = new WeakMap<RedisClientType, RedisLifecycle>();

/** R-06C: the first shutdown, so a repeated shutdown hook returns it instead of closing the
 * database pools twice (which throws). Kept outside the class for the same reason as above. */
const shutdowns = new WeakMap<RuntimeClients, Promise<void>>();

function createSecurityRedisClient(url: string): RedisClientType {
  const redis: RedisClientType = createClient({
    url,
    socket: {
      connectTimeout: REDIS_TIME_LIMITS.socketConnectMilliseconds,
      // The client never retries on its own: an endless retry loop is what made requests wait.
      // A failed connect or a dropped connection closes the client, and the next request (or
      // readiness probe) opens it again through `connect()` under the same time limit.
      reconnectStrategy: false,
    },
    // Commands never wait in a queue for a connection that may not come back.
    disableOfflineQueue: true,
    commandOptions: { timeout: REDIS_TIME_LIMITS.commandQueueMilliseconds },
  });
  const lifecycle: RedisLifecycle = { connecting: undefined, outageReported: false };
  lifecycles.set(redis, lifecycle);
  // Without a listener, an 'error' event (for example Redis restarting under an open
  // connection) is thrown as an uncaught exception and stops the process. Callers see the
  // failure as SECURITY_COORDINATION_UNAVAILABLE; the log records the outage once.
  redis.on("error", (error: unknown) => {
    if (lifecycle.outageReported) return;
    lifecycle.outageReported = true;
    // Only the error code or class name: messages can carry host details, never logged here.
    const raw = error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
    const code =
      typeof raw === "string" ? raw : error instanceof Error ? error.constructor.name : "unknown";
    logger.warn(`Redis security coordination unavailable (${code})`);
  });
  redis.on("ready", () => {
    lifecycle.outageReported = false;
  });
  return redis;
}

/** Open or ready (but not both) with no attempt in flight is a stale state. R-06C: a destroy()
 * while the TCP connect is still pending leaves node-redis ready but not open once that connect
 * finishes; its socket is still alive and every command on it fails as closed. */
function destroyStale(redis: RedisClientType): void {
  if (redis.isOpen || redis.isReady) redis.destroy();
}

/** Every failure, including a synchronous throw from the client, is reported as
 * SECURITY_COORDINATION_UNAVAILABLE, so callers need no wrapping of their own. */
async function openRedis(redis: RedisClientType): Promise<void> {
  let attempt: Promise<unknown> | undefined;
  try {
    // Start from a closed client.
    destroyStale(redis);
    attempt = redis.connect();
    await within(attempt, REDIS_TIME_LIMITS.connectMilliseconds);
  } catch (error: unknown) {
    // Abandon the attempt for good. destroy() stops it and leaves the client closed, so the
    // next request starts a fresh connect once Redis is back. The abandoned attempt still
    // unwinds asynchronously and would close the socket of a newer attempt, so wait for it
    // (bounded) before this connect reports failure and a new one may start.
    try {
      destroyStale(redis);
    } catch {
      // The failure below is what the caller needs; a failed cleanup must not replace it.
    }
    if (attempt !== undefined) {
      await within(
        attempt.then(
          () => undefined,
          () => undefined,
        ),
        REDIS_TIME_LIMITS.abandonMilliseconds,
      ).catch(() => undefined);
    }
    throw new SecurityCoordinationUnavailableError("Security coordination failed", {
      cause: error,
    });
  }
}

async function closeRedis(redis: RedisClientType): Promise<void> {
  if (redis.isReady) {
    try {
      await within(redis.quit(), REDIS_TIME_LIMITS.quitMilliseconds);
      return;
    } catch {
      // Fall through: a failed or unanswered QUIT must not keep the socket or shutdown alive.
    }
  } else if (!redis.isOpen) {
    return;
  }
  redis.destroy();
}

@Injectable()
export class RuntimeClients implements OnApplicationShutdown {
  readonly database: DatabaseClient;
  /** Dedicated pool used only by `HealthService.ready()`. */
  readonly readinessDatabase: DatabaseClient;
  readonly redis: RedisClientType;

  constructor() {
    const config = loadApiConfig();
    this.database = createDatabaseClient({
      databaseUrl: config.database.url,
      pool: { max: config.database.poolMax, application_name: "prop-venturas-api" },
    });
    this.readinessDatabase = createDatabaseClient({
      databaseUrl: config.database.url,
      pool: { ...READINESS_POOL },
    });
    this.redis = createSecurityRedisClient(config.redis.url);
  }

  /** Opens Redis if needed. When Redis is down or black-holed it fails with
   * SECURITY_COORDINATION_UNAVAILABLE (HTTP 503), so a guarded request fails closed instead of
   * waiting. Worst case 1.75 s: the connect limit (1.5 s, which also ends a stalled 1 s TCP
   * connect) plus at most 0.25 s waiting for the abandoned attempt to unwind. A request that
   * joins an attempt already in flight waits less. */
  async connect(): Promise<void> {
    // Ready alone is not enough: ready but not open is the stale state `destroyStale` clears.
    if (this.redis.isReady && this.redis.isOpen) return;
    const lifecycle = lifecycles.get(this.redis);
    if (!lifecycle) return openRedis(this.redis);
    lifecycle.connecting ??= openRedis(this.redis).finally(() => {
      lifecycle.connecting = undefined;
    });
    return lifecycle.connecting;
  }

  /** Idempotent: a repeated call returns the first call's promise. */
  onApplicationShutdown(): Promise<void> {
    let shutdown = shutdowns.get(this);
    if (shutdown === undefined) {
      const close = async (): Promise<void> => {
        await Promise.all([
          this.database.close(),
          this.readinessDatabase.close(),
          closeRedis(this.redis),
        ]);
      };
      shutdown = close();
      shutdowns.set(this, shutdown);
    }
    return shutdown;
  }
}
