import { describe, expect, it, vi } from "vitest";
import {
  INSTANCE_HEARTBEAT_PREFIX,
  INSTANCE_HEARTBEAT_RETENTION_SECONDS,
  InstanceHeartbeat,
  instanceHeartbeatName,
} from "./instance-heartbeat.js";
import { LoopHealth, registerLoopHealthGauges } from "./loop-health.js";
import { createMetricsRegistry } from "@propfirm/shared/observability/node";

type Call = { sql: string; params: readonly unknown[] };

function stub(failOn?: RegExp) {
  const calls: Call[] = [];
  const database = {
    query: vi.fn((sql: string, params: readonly unknown[] = []) => {
      calls.push({ sql, params });
      if (failOn?.test(sql)) return Promise.reject(new Error("db down"));
      return Promise.resolve({ rows: [], rowCount: 0 });
    }),
  };
  return { database: database as never, calls };
}

describe("InstanceHeartbeat (R-09B)", () => {
  it("names the row after the replica", () => {
    expect(instanceHeartbeatName("worker-abc")).toBe("WORKER_PROCESS:worker-abc");
    expect(INSTANCE_HEARTBEAT_PREFIX).toBe("WORKER_PROCESS:");
  });

  it("each beat writes this replica's own row COMPLETED, then prunes only old instance rows", async () => {
    const { database, calls } = stub();
    const beat = new InstanceHeartbeat({ database, instanceId: "worker-1", readLoops: () => [] });
    await beat.beat();
    const write = calls[0]!;
    expect(write.sql).toContain("INSERT INTO worker_heartbeats");
    expect(write.params[0]).toBe("WORKER_PROCESS:worker-1");
    expect(write.params[1]).toBe("COMPLETED");
    const prune = calls[1]!;
    expect(prune.sql).toContain("DELETE FROM worker_heartbeats");
    expect(prune.sql).toContain("LIMIT");
    expect(prune.sql).toContain("starts_with(name, $1)");
    expect(prune.sql).toContain("public.prop_venturas_risk_now()");
    expect(prune.params[0]).toBe("WORKER_PROCESS:");
    expect(prune.params[1]).toBe(INSTANCE_HEARTBEAT_RETENTION_SECONDS);
  });

  it("writes FAILED and names the stale loops when a job loop is stale", async () => {
    const { database, calls } = stub();
    const beat = new InstanceHeartbeat({
      database,
      instanceId: "worker-1",
      readLoops: () => [
        { name: "fraud-detection", ageSeconds: 99, maxAgeSeconds: 30, stale: true },
        { name: "competitions", ageSeconds: 1, maxAgeSeconds: 30, stale: false },
      ],
    });
    await beat.beat();
    expect(calls[0]!.params[1]).toBe("FAILED");
    expect(JSON.parse(String(calls[0]!.params[2]))).toMatchObject({
      instanceId: "worker-1",
      staleLoops: ["fraud-detection"],
    });
  });

  it("a failed prune does not fail the beat", async () => {
    const { database } = stub(/DELETE/);
    const beat = new InstanceHeartbeat({ database, instanceId: "w", readLoops: () => [] });
    await expect(beat.beat()).resolves.toBeUndefined();
  });

  it("a failing INSERT inside the scheduled run is swallowed and the loop keeps running", async () => {
    vi.useFakeTimers();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { database, calls } = stub(/INSERT/);
      const beat = new InstanceHeartbeat({
        database,
        instanceId: "w",
        readLoops: () => [],
        intervalMilliseconds: 1_000,
      });
      beat.start();
      await vi.advanceTimersByTimeAsync(2_500);
      expect(calls.filter((c) => c.sql.includes("INSERT")).length).toBeGreaterThanOrEqual(3);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining("INSTANCE_HEARTBEAT_FAILED"));
      await beat.stop();
    } finally {
      errors.mockRestore();
      vi.useRealTimers();
    }
  });

  it("stop removes this replica's row so a clean deploy leaves no stale row", async () => {
    const { database, calls } = stub();
    const beat = new InstanceHeartbeat({ database, instanceId: "worker-1", readLoops: () => [] });
    await beat.stop();
    expect(calls.at(-1)!.sql).toContain("DELETE FROM worker_heartbeats WHERE name = $1");
    expect(calls.at(-1)!.params).toEqual(["WORKER_PROCESS:worker-1"]);
  });
});

describe("job loop stale metric (R-09B)", () => {
  it("exposes 1 for a stale loop and 0 for a live one", async () => {
    let now = 0;
    const health = new LoopHealth(() => now);
    const tick = health.register("fast", 1_000);
    health.register("slow", 1_000);
    now = 31_000;
    tick();
    const registry = createMetricsRegistry("worker");
    registerLoopHealthGauges(registry, health);
    const text = await registry.metrics();
    expect(text).toContain('prop_venturas_worker_job_loop_stale{loop="slow"');
    expect(text).toMatch(/prop_venturas_worker_job_loop_stale\{[^}]*loop="slow"[^}]*\} 1/);
    expect(text).toMatch(/prop_venturas_worker_job_loop_stale\{[^}]*loop="fast"[^}]*\} 0/);
  });
});
