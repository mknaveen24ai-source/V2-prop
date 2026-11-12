import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * PV-ROLLING-MODEL-002 Phase 9 cutover composition (replaces the Phase 3 staging guard): the
 * Worker entrypoint runs the API-backed lifecycle worker, not the retired funded inactivity worker,
 * and runs nothing before the owner-generation gate passes. Read as text; main.ts has top-level
 * side effects and cannot be imported.
 */
describe("Worker entrypoint cutover composition (T6)", () => {
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");

  it("starts the account lifecycle Worker through the authenticated API client", () => {
    expect(main).toContain("new AccountLifecycleWorker(");
    expect(main).toContain("new HttpAccountLifecycleApiClient(");
    expect(main).toMatch(
      /const accountLifecycle = startLoop\(loopHealth,[\s\S]*?new AccountLifecycleWorker/,
    );
    expect(main).toContain('{ name: "account-lifecycle", stop: () => accountLifecycle.stop() }');
  });

  it("no longer imports, starts or stops the funded inactivity Worker", () => {
    expect(main).not.toContain("FundedInactivityWorker");
    expect(main).not.toContain("funded-inactivity");
    expect(main).not.toContain("fundedInactivity");
  });

  it("awaits the LIVE generation gate before the heartbeat and before any worker start", () => {
    const gate = main.indexOf("await requireAuthorityLive(");
    expect(gate).toBeGreaterThan(-1);
    expect(main).toContain("assertAuthorityLive(database)");
    expect(main).toContain("AUTHORITY_GENERATION_MISMATCH");
    const firstStart = main.search(/\.start\(\)/);
    expect(firstStart).toBeGreaterThan(gate);
    expect(main.indexOf("recordWorkerHeartbeat(database")).toBeGreaterThan(gate);
    expect(main.indexOf("new OperationalReporter(")).toBeGreaterThan(gate);
  });

  it("re-checks the generation with a watchdog that triggers the existing shutdown and reports it on /health", () => {
    expect(main).toContain("startAuthorityWatchdog(");
    expect(main).toMatch(/onFailure:[\s\S]*?shutdown\(\);/);
    expect(main).toContain("readAuthorityState: () => authorityGate.state()");
    expect(main).toContain("process.exitCode = clean && !authorityFailure ? 0 : 1;");
  });

  it("leaves the other workers registered", () => {
    for (const name of [
      "competitions",
      "auth-email",
      "payment-reconciliation",
      "fraud-detection",
      "payout-reconciliation",
      "privacy-jobs",
      "challenge-completion",
      "friday-sessions",
      "operational-reporter",
    ])
      expect(main).toContain(`name: "${name}"`);
  });

  it("XR1-M3: gives the payment reconcile call its own timeout and keeps the generic one elsewhere", () => {
    const block = /new PaymentReconciliationWorker\(([\s\S]*?)\);/.exec(main)?.[1] ?? "";
    expect(block).toContain("config.paymentReconciliation.requestTimeoutMilliseconds");
    expect(block).not.toContain("config.internal.requestTimeoutMilliseconds");
    for (const worker of ["PayoutReconciliationWorker", "PrivacyWorker"]) {
      const other = new RegExp(`new ${worker}\\(([\\s\\S]*?)\\);`).exec(main)?.[1] ?? "";
      expect(other, worker).toContain("config.internal.requestTimeoutMilliseconds");
      expect(other, worker).not.toContain("paymentReconciliation");
    }
  });
});
