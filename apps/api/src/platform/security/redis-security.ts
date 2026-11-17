import { createHash } from "node:crypto";
import type { RedisClientType } from "redis";

export class SecurityCoordinationUnavailableError extends Error {
  override readonly name = "SecurityCoordinationUnavailableError";
  readonly code = "SECURITY_COORDINATION_UNAVAILABLE";
}

export interface SecurityCoordinator {
  putOnce(key: string, value: string, ttlSeconds: number): Promise<void>;
  consume(key: string): Promise<string | null>;
  increment(key: string, ttlSeconds: number): Promise<RateCounter>;
}

export interface RateCounter {
  readonly count: number;
  readonly ttlSeconds: number;
}

const ATOMIC_RATE_INCREMENT = `
local current = redis.call('GET', KEYS[1])
if not current then
  redis.call('SET', KEYS[1], 1, 'EX', ARGV[1])
  return {1, tonumber(ARGV[1])}
end
local ttl = redis.call('TTL', KEYS[1])
if ttl < 0 then
  local repaired = redis.call('EXPIRE', KEYS[1], ARGV[1])
  if repaired ~= 1 then
    return redis.error_reply('rate limit TTL repair failed')
  end
  ttl = tonumber(ARGV[1])
end
local count = redis.call('INCR', KEYS[1])
return {count, ttl}
`;

// Unresolved verifications consume a slot too: concurrent requests must not all
// pass a read-only check before their password failures are recorded.
const RESERVE_PASSWORD_ATTEMPT = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) + tonumber(clock[2]) / 1000000
for _, key in ipairs(KEYS) do
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now - tonumber(ARGV[2]))
end
for _, key in ipairs(KEYS) do
  if redis.call('ZCARD', key) >= tonumber(ARGV[1]) then return 0 end
end
for _, key in ipairs(KEYS) do
  redis.call('ZADD', key, now, ARGV[3])
  redis.call('EXPIRE', key, ARGV[2])
end
return 1
`;

const RELEASE_SUCCESSFUL_PASSWORD_ATTEMPT = `
for _, key in ipairs(KEYS) do
  redis.call('ZREM', key, ARGV[1])
end
return 1
`;

/** R-06B: longest wait for a Redis reply to a security command. The client's own command timeout
 * stops applying once a command is written, so a Redis that accepts commands and never answers
 * would otherwise hold a guarded request open. Expiry fails closed as 503. */
const COMMAND_TIME_LIMIT_MILLISECONDS = 1_000;

class SecurityCommandTimeoutError extends Error {
  override readonly name = "SecurityCommandTimeoutError";
}

export class RedisSecurityCoordinator implements SecurityCoordinator {
  constructor(private readonly redis: RedisClientType) {}

  /** Runs one Redis command under the time limit. A connection that misses the limit is in an
   * unknown state, so it is closed; the next `RuntimeClients.connect()` opens a fresh one. */
  private async bounded<T>(command: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new SecurityCommandTimeoutError("Redis security command timed out")),
        COMMAND_TIME_LIMIT_MILLISECONDS,
      );
    });
    try {
      return await Promise.race([command(), expired]);
    } catch (error: unknown) {
      if (error instanceof SecurityCommandTimeoutError && this.redis.isReady) this.redis.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async reservePasswordAttempt(keys: readonly string[], attemptId: string): Promise<boolean> {
    return this.passwordAttemptScript(RESERVE_PASSWORD_ATTEMPT, keys, ["5", "900", attemptId]);
  }

  async releaseSuccessfulPasswordAttempt(
    keys: readonly string[],
    attemptId: string,
  ): Promise<void> {
    const released = await this.passwordAttemptScript(RELEASE_SUCCESSFUL_PASSWORD_ATTEMPT, keys, [
      attemptId,
    ]);
    if (!released) throw new SecurityCoordinationUnavailableError("Security coordination failed");
  }

  private async passwordAttemptScript(
    script: string,
    keys: readonly string[],
    arguments_: string[],
  ): Promise<boolean> {
    try {
      if (keys.length !== 2 || keys[0] === keys[1]) throw new Error("Invalid attempt identities");
      const result: unknown = await this.bounded(() =>
        this.redis.eval(script, { keys: [...keys], arguments: arguments_ }),
      );
      if (result !== 0 && result !== 1) throw new Error("Invalid Redis attempt response");
      return result === 1;
    } catch (error: unknown) {
      throw new SecurityCoordinationUnavailableError("Security coordination failed", {
        cause: error,
      });
    }
  }

  async putOnce(key: string, value: string, ttlSeconds: number): Promise<void> {
    try {
      const stored = await this.bounded(() =>
        this.redis.set(key, value, { EX: ttlSeconds, NX: true }),
      );
      if (stored !== "OK") throw new Error("Security coordination key already exists");
    } catch (error: unknown) {
      throw new SecurityCoordinationUnavailableError("Security coordination failed", {
        cause: error,
      });
    }
  }

  async consume(key: string): Promise<string | null> {
    try {
      return await this.bounded(() => this.redis.getDel(key));
    } catch (error: unknown) {
      throw new SecurityCoordinationUnavailableError("Security coordination failed", {
        cause: error,
      });
    }
  }

  async increment(key: string, ttlSeconds: number): Promise<RateCounter> {
    try {
      const result: unknown = await this.bounded(() =>
        this.redis.eval(ATOMIC_RATE_INCREMENT, {
          keys: [key],
          arguments: [ttlSeconds.toString()],
        }),
      );
      if (
        !Array.isArray(result) ||
        result.length !== 2 ||
        typeof result[0] !== "number" ||
        typeof result[1] !== "number" ||
        result[0] < 1 ||
        result[1] < 0
      ) {
        throw new Error("Invalid Redis rate counter response");
      }
      return Object.freeze({ count: result[0], ttlSeconds: result[1] });
    } catch (error: unknown) {
      throw new SecurityCoordinationUnavailableError("Security coordination failed", {
        cause: error,
      });
    }
  }
}

export function rateLimitFingerprint(...identities: readonly string[]): string {
  const hash = createHash("sha256");
  for (const identity of identities) {
    const normalized = identity.trim().toLowerCase();
    hash.update(normalized.length.toString());
    hash.update(":");
    hash.update(normalized);
    hash.update(";");
  }
  return hash.digest("hex");
}

export async function assertRateLimit(
  coordinator: SecurityCoordinator,
  namespace: string,
  subject: string,
  maximum: number,
  windowSeconds: number,
): Promise<void> {
  const counter = await coordinator.increment(`rate:${namespace}:${subject}`, windowSeconds);
  if (counter.count > maximum) {
    const error = new Error("Rate limit exceeded") as Error & { code: string };
    error.code = "RATE_LIMITED";
    throw error;
  }
}
