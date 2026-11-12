import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import { CompetitionWorker } from "./competition-worker.js";

/** A pool whose claimed operation always fails in `#process`, then is recorded as failed. */
function failingItemDatabase(): Pick<DatabaseClient, "pool" | "query"> {
  let claimed = false;
  const operation = {
    id: "op-1",
    competition_id: "c-1",
    operation_type: "REBUILD_RANKING",
    attempt_count: 1,
  };
  const query = (sql: string): Promise<{ rows: unknown[]; rowCount: number }> => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|SET|SELECT set_config)/i.test(sql))
      return Promise.resolve({ rows: [], rowCount: 0 });
    if (sql.includes("FOR UPDATE SKIP LOCKED")) {
      const rows = claimed ? [] : [operation];
      claimed = true;
      return Promise.resolve({ rows, rowCount: rows.length });
    }
    if (sql.includes("SET status='RUNNING'"))
      return Promise.resolve({ rows: [operation], rowCount: 1 });
    if (sql.includes("INSERT INTO competition_operations") || sql.includes("UPDATE competitions"))
      return Promise.resolve({ rows: [], rowCount: 0 });
    if (sql.includes("last_error_code=$3")) return Promise.resolve({ rows: [], rowCount: 1 });
    return Promise.reject(new Error("per-item failure"));
  };
  const client = { query, release: () => undefined };
  return {
    query: query as never,
    pool: { connect: () => Promise.resolve(client), query } as never,
  };
}

describe("CompetitionWorker tick (R-09)", () => {
  it("still ticks when one claimed operation fails (the failure is recorded, the loop is alive)", async () => {
    const worker = new CompetitionWorker(failingItemDatabase() as DatabaseClient, {
      fulfillFreeChallenge: () => Promise.reject(new Error("unused")),
    });
    const onTick = vi.fn();
    worker.onTick = onTick;
    expect(await worker.runOnce(new Date("2026-09-24T12:00:00Z"))).toBe(1);
    expect(onTick).toHaveBeenCalledTimes(1);
  });
});
