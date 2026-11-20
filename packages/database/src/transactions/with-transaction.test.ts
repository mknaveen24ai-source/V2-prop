import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { registerTransactionFence, withTransaction } from "./with-transaction.js";

describe("withTransaction", () => {
  it("retries an opted-in replay-safe transaction after a deadlock", async () => {
    const releases: ReturnType<typeof vi.fn>[] = [];
    const queries: string[] = [];
    const pool = {
      connect: vi.fn(() => {
        const release = vi.fn();
        releases.push(release);
        return Promise.resolve({
          query: vi.fn((sql: string) => {
            queries.push(sql);
            return Promise.resolve({ rows: [], rowCount: 0 });
          }),
          release,
        } as const);
      }),
    } as unknown as Pool;
    let attempts = 0;

    await expect(
      withTransaction(
        pool,
        () => {
          attempts += 1;
          if (attempts === 1) {
            return Promise.reject(Object.assign(new Error("deadlock"), { code: "40P01" }));
          }
          return Promise.resolve("committed");
        },
        { maximumAttempts: 2, initialRetryDelayMilliseconds: 1 },
      ),
    ).resolves.toBe("committed");

    expect(attempts).toBe(2);
    expect(queries).toEqual(["BEGIN", "ROLLBACK", "BEGIN", "COMMIT"]);
    expect(releases).toHaveLength(2);
    expect(releases.every((release) => release.mock.calls.length === 1)).toBe(true);
  });

  it("does not replay transient failures unless the caller opts in", async () => {
    const query = vi.fn((sql: string) => {
      void sql;
      return Promise.resolve({ rows: [], rowCount: 0 });
    });
    const release = vi.fn();
    const pool = {
      connect: vi.fn(() => Promise.resolve({ query, release })),
    } as unknown as Pool;
    const operation = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("serialization"), { code: "40001" }));

    await expect(withTransaction(pool, operation)).rejects.toThrow("serialization");
    expect(operation).toHaveBeenCalledTimes(1);
    expect(query.mock.calls.map(([sql]) => sql)).toEqual(["BEGIN", "ROLLBACK"]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("sets transaction-local lock and statement timeouts", async () => {
    const query = vi.fn((sql: string, parameters?: readonly unknown[]) => {
      void sql;
      void parameters;
      return Promise.resolve({ rows: [], rowCount: 0 });
    });
    const pool = {
      connect: vi.fn(() => Promise.resolve({ query, release: vi.fn() })),
    } as unknown as Pool;

    await withTransaction(pool, () => Promise.resolve(undefined), {
      lockTimeoutMilliseconds: 2_000,
      statementTimeoutMilliseconds: 15_000,
    });

    expect(query.mock.calls).toEqual([
      ["BEGIN"],
      ["SELECT set_config('lock_timeout', $1, true)", ["2000ms"]],
      ["SELECT set_config('statement_timeout', $1, true)", ["15000ms"]],
      ["COMMIT"],
    ]);
  });
});

describe("registerTransactionFence", () => {
  function recordingPool() {
    const queries: string[] = [];
    const release = vi.fn();
    const pool = {
      connect: vi.fn(() =>
        Promise.resolve({
          query: vi.fn((sql: string) => {
            queries.push(sql);
            return Promise.resolve({ rows: [], rowCount: 0 });
          }),
          release,
        }),
      ),
    } as unknown as Pool;
    return { pool, queries, release };
  }

  it("runs a registered fence after BEGIN and the timeouts, before the operation's first query", async () => {
    const { pool, queries } = recordingPool();
    registerTransactionFence(pool, async (transaction) => {
      await transaction.query("FENCE", []);
    });

    await withTransaction(
      pool,
      async (transaction) => {
        await transaction.query("WRITE", []);
        await transaction.query("WRITE AGAIN", []);
      },
      { lockTimeoutMilliseconds: 2_000 },
    );

    expect(queries).toEqual([
      "BEGIN",
      "SELECT set_config('lock_timeout', $1, true)",
      "FENCE",
      "WRITE",
      "WRITE AGAIN",
      "COMMIT",
    ]);
  });

  it("runs the fence after a leading SET TRANSACTION, which must be the first query", async () => {
    const { pool, queries } = recordingPool();
    registerTransactionFence(pool, async (transaction) => {
      await transaction.query("FENCE", []);
    });

    await withTransaction(pool, async (transaction) => {
      await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", []);
      await transaction.query("READ", []);
    });

    expect(queries).toEqual([
      "BEGIN",
      "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY",
      "FENCE",
      "READ",
      "COMMIT",
    ]);
  });

  it("a refused fence runs none of the operation's queries, rolls back and is never retried", async () => {
    const { pool, queries, release } = recordingPool();
    const refusal = Object.assign(new Error("fenced"), { code: "ENGINE_TENURE_FENCED" });
    const fence = vi.fn(() => Promise.reject(refusal));
    registerTransactionFence(pool, fence);

    await expect(
      withTransaction(pool, (transaction) => transaction.query("WRITE", []), {
        maximumAttempts: 3,
        initialRetryDelayMilliseconds: 1,
      }),
    ).rejects.toBe(refusal);

    expect(fence).toHaveBeenCalledTimes(1);
    expect(queries).toEqual(["BEGIN", "ROLLBACK"]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("a refused fence still rolls back when the operation swallows the error", async () => {
    const { pool, queries } = recordingPool();
    const refusal = Object.assign(new Error("fenced"), { code: "ENGINE_TENURE_FENCED" });
    registerTransactionFence(pool, () => Promise.reject(refusal));

    await expect(
      withTransaction(pool, async (transaction) => {
        await transaction.query("WRITE", []).catch(() => undefined);
        return "swallowed";
      }),
    ).rejects.toBe(refusal);

    expect(queries).toEqual(["BEGIN", "ROLLBACK"]);
  });

  it("a pool without a fence is unchanged, and a pool's fence cannot be silently replaced", async () => {
    const fenced = recordingPool();
    const plain = recordingPool();
    const fence = vi.fn(() => Promise.resolve());
    registerTransactionFence(fenced.pool, fence);

    await withTransaction(plain.pool, (transaction) => transaction.query("WRITE", []));

    expect(plain.queries).toEqual(["BEGIN", "WRITE", "COMMIT"]);
    expect(fence).not.toHaveBeenCalled();
    expect(() => registerTransactionFence(fenced.pool, () => Promise.resolve())).toThrow(
      "already has a transaction fence",
    );
  });
});
