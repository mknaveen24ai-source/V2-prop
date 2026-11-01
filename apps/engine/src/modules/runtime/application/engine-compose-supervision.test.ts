import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ENGINE_SUPERVISION_DEFAULTS } from "./process-supervision.js";

// R-01 (b): the in-process self-exit policy and the compose supervisor only work together if
// their numbers stay consistent. There is no automated compose test elsewhere (D1 F-gap), so
// this pins the relationships that matter; the reasoning is in the compose comments and in
// docs/02-architecture/engine-ha.md.

const compose = readFileSync(
  new URL("../../../../../../docker-compose.prod.yml", import.meta.url),
  "utf8",
);
const start = compose.indexOf("\n  engine:\n");
const end = compose.indexOf("\n  worker:\n", start);
const engine = compose.slice(start, end);

function seconds(key: string): number {
  const match = new RegExp(`^\\s+${key}: (\\d+)s\\s*$`, "m").exec(engine);
  if (match === null) throw new Error(`engine service has no ${key}`);
  return Number(match[1]);
}

describe("engine service supervision in docker-compose.prod.yml", () => {
  it("is found and restarts unless stopped", () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(engine).toMatch(/^\s+restart: unless-stopped\s*$/m);
  });

  it("gives a self-exit's bounded graceful stop at least 10 s of headroom below stop_grace_period", () => {
    expect(seconds("stop_grace_period")).toBeGreaterThanOrEqual(
      ENGINE_SUPERVISION_DEFAULTS.exitGraceMilliseconds / 1_000 + 10,
    );
  });

  it("does not report a healthy slow boot unhealthy, and reports a wedged one", () => {
    const startPeriod = seconds("start_period");
    // About 2x the 20k-account boot estimate (61-80 s measured at 18,039 accounts + hydration).
    expect(startPeriod).toBeGreaterThanOrEqual(240);
    // A boot still unsettled at the boot deadline is exited by the Engine itself; Docker's view
    // must already say unhealthy by then.
    expect(startPeriod * 1_000).toBeLessThan(ENGINE_SUPERVISION_DEFAULTS.bootDeadlineMilliseconds);
  });

  it("probes /ready quickly during boot and steadily afterwards", () => {
    expect(seconds("start_interval")).toBeLessThanOrEqual(5);
    expect(seconds("interval")).toBeLessThanOrEqual(15);
    expect(seconds("timeout")).toBeLessThanOrEqual(seconds("interval"));
    expect(engine).toMatch(/- \/ready\s*$/m);
    expect(engine).toMatch(/retries: 3\s*$/m);
  });
});
