import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * PV-ROLLING-MODEL-002 Phase 3 staging guard: the lifecycle API module exists but is inert until
 * Phase 9 registers it. Phase 9 deletes this guard in the same change that registers the module.
 */
describe("staged account lifecycle API module (Phase 9 deletes this guard)", () => {
  const appModule = readFileSync(new URL("./app.module.ts", import.meta.url), "utf8");
  it("is not imported or referenced by the application module", () => {
    expect(appModule).not.toContain("account-lifecycle");
    expect(appModule).not.toContain("AccountLifecycle");
  });
  it("still exists as a staged module", () => {
    const staged = readFileSync(
      new URL("./modules/account-lifecycle/account-lifecycle.module.ts", import.meta.url),
      "utf8",
    );
    expect(staged).toContain("AccountLifecycleModule");
  });
});
