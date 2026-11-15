import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LoopHealth, startLoop, type TickingLoop } from "./loop-health.js";
import { checkWorkerHealth } from "./health.js";

const freshDb = { readHeartbeatAgeSeconds: () => Promise.resolve(1), maxHeartbeatAgeSeconds: 60 };

function clock() {
  let now = 0;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("LoopHealth (R-09)", () => {
  it("is healthy while every loop ticked within its own limit", async () => {
    const c = clock();
    const health = new LoopHealth(c.now);
    health.register("fast", 1_000);
    health.register("slow", 300_000);
    c.advance(20_000);
    const result = await checkWorkerHealth({
      ...freshDb,
      instanceId: "w-1",
      readLoops: () => health.snapshot(),
    });
    expect(result.httpStatus).toBe(200);
    expect(result.body.instanceId).toBe("w-1");
    expect(result.body.loops?.map((l) => l.name)).toEqual(["fast", "slow"]);
  });

  it("fails and names the stale loop even when the database heartbeat is fresh", async () => {
    const c = clock();
    const health = new LoopHealth(c.now);
    const tickFast = health.register("fast", 1_000);
    health.register("slow", 300_000);
    c.advance(31_000);
    tickFast();
    const result = await checkWorkerHealth({
      ...freshDb,
      instanceId: "w-1",
      readLoops: () => health.snapshot(),
    });
    expect(result.httpStatus).toBe(200);
    c.advance(31_000);
    const stale = await checkWorkerHealth({
      ...freshDb,
      instanceId: "w-1",
      readLoops: () => health.snapshot(),
    });
    expect(stale.httpStatus).toBe(503);
    expect(stale.body).toMatchObject({
      status: "unhealthy",
      reason: "JOB_LOOP_STALE",
      staleLoops: ["fast"],
      instanceId: "w-1",
    });
  });

  it("a tick refreshes the loop and a grace period extends its limit", () => {
    const c = clock();
    const health = new LoopHealth(c.now);
    const tick = health.register("a", 1_000);
    health.register("b", 1_000, 60_000);
    c.advance(40_000);
    tick();
    expect(health.snapshot().map((l) => l.stale)).toEqual([false, false]);
    c.advance(31_000);
    expect(health.snapshot().map((l) => l.stale)).toEqual([true, false]);
  });

  it("rejects a duplicate loop name", () => {
    const health = new LoopHealth();
    health.register("a", 1_000);
    expect(() => health.register("a", 1_000)).toThrow();
  });

  it("startLoop registers, wires onTick and starts", () => {
    const c = clock();
    const health = new LoopHealth(c.now);
    let started = 0;
    const worker: TickingLoop = { onTick: () => undefined, start: () => void (started += 1) };
    startLoop(health, { name: "x", intervalMilliseconds: 1_000, worker });
    expect(started).toBe(1);
    c.advance(31_000);
    worker.onTick();
    expect(health.snapshot()[0]?.stale).toBe(false);
  });
});

describe("health precedence (R-09)", () => {
  it("reports an authority mismatch over a stale loop, and still names the stale loop", async () => {
    const c = clock();
    const health = new LoopHealth(c.now);
    health.register("fast", 1_000);
    c.advance(100_000);
    const result = await checkWorkerHealth({
      ...freshDb,
      readAuthorityState: () => "MISMATCH",
      readLoops: () => health.snapshot(),
    });
    expect(result.httpStatus).toBe(503);
    expect(result.body).toMatchObject({
      reason: "AUTHORITY_GENERATION_MISMATCH",
      authority: "MISMATCH",
      staleLoops: ["fast"],
    });
  });
});

describe("every job loop is tracked (R-09)", () => {
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const loops = [
    "account-lifecycle",
    "competitions",
    "auth-email",
    "payment-reconciliation",
    "fraud-detection",
    "payout-reconciliation",
    "privacy-jobs",
    "challenge-completion",
    "friday-sessions",
  ];

  it("main starts every loop through startLoop and never calls .start() on a worker directly", () => {
    for (const name of loops) expect(main).toContain(`name: "${name}"`);
    const startLoopCalls = main.match(/startLoop\(/g) ?? [];
    expect(startLoopCalls).toHaveLength(loops.length);
    const direct = main.match(/\b(?!operationalReporter|instanceHeartbeat)\w+\.start\(\)/g) ?? [];
    expect(direct).toEqual([]);
  });

  it("every worker class that main starts exposes onTick and calls it", () => {
    for (const file of [
      "account-lifecycle-worker",
      "competition-worker",
      "auth-email-worker",
      "payment-reconciliation-worker",
      "fraud-detection-worker",
      "payout-reconciliation-worker",
      "privacy-worker",
      "challenge-completion-worker",
      "friday-session-worker",
    ]) {
      const source = readFileSync(new URL(`./${file}.ts`, import.meta.url), "utf8");
      expect(source, file).toMatch(/onTick\s*:\s*\(\)\s*=>\s*void/);
      expect(source, file).toMatch(/this\.onTick\(\)/);
    }
  });

  it("main wires the loop snapshot and an instance id into /health", () => {
    expect(main).toContain("readLoops: () => loopHealth.snapshot()");
    expect(main).toContain("instanceId");
  });
});
