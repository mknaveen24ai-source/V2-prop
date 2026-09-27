import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { withTransaction } from "./with-transaction.js";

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
