import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * PV-ROLLING-MODEL-002 Phase 3 staging guard: the lifecycle Worker is built but not started by
 * main.ts. Phase 9 deletes this guard in the same change that wires the Worker.
 */
describe("staged account lifecycle Worker (Phase 9 deletes this guard)", () => {
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  it("is not imported or started by the Worker entrypoint", () => {
    expect(main).not.toContain("account-lifecycle");
    expect(main).not.toContain("AccountLifecycle");
  });
  it("still runs the legacy funded inactivity worker until Phase 9", () => {
    expect(main).toContain("FundedInactivityWorker");
  });
});
