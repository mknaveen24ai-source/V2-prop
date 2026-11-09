import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ROLLING_ADOPTION_IMMUTABLE_TABLES } from "./rolling-adoption-verify.js";
import type { AdoptionClass, AdoptionManifest } from "./rolling-adoption-manifest.js";
import {
  ROLLING_BOOTSTRAP_PROBED_TABLES,
  ROLLING_CUTOVER_RUNBOOK,
  assessRollingEmptiness,
} from "./rolling-bootstrap.js";

/** PV-ROLLING-MODEL-002 DEPLOY-BOOT: the pure emptiness rule and the static wiring of the migrate image entry. */

const ZERO: Record<AdoptionClass, number> = {
  ADOPT_OPEN: 0,
  QUARANTINE_BLOCKING: 0,
  QUARANTINE_NONBLOCKING: 0,
  EXCLUDED: 0,
};
const built = (
  counts: Partial<Record<AdoptionClass, number>>,
  accounts = 0,
  obligations = 0,
): AdoptionManifest =>
  ({
    manifest: {
      manifestVersion: "ROLLING_ADOPTION_MANIFEST_V1",
      accounts: Array.from({ length: accounts }, () => ({})),
      obligations: Array.from({ length: obligations }, () => ({})),
      classCounts: { ...ZERO, ...counts },
    },
    manifestSha256: "a".repeat(64),
    review: {},
  }) as unknown as AdoptionManifest;

describe("assessRollingEmptiness", () => {
  it("is empty only with zero in every class, zero obligations and no table with rows", () => {
    expect(assessRollingEmptiness(built({}), [])).toMatchObject({ empty: true, reasons: [] });
  });

  it.each<AdoptionClass>([
    "ADOPT_OPEN",
    "QUARANTINE_BLOCKING",
    "QUARANTINE_NONBLOCKING",
    "EXCLUDED",
  ])("is not empty with one %s account", (klass) => {
    const result = assessRollingEmptiness(built({ [klass]: 1 }, 1), []);
    expect(result.empty).toBe(false);
    expect(result.reasons).toEqual([`1 ${klass} accounts`]);
  });

  it("is not empty with a legacy obligation or a table with rows, and names each reason", () => {
    expect(assessRollingEmptiness(built({}, 0, 2), []).reasons).toEqual(["2 legacy obligations"]);
    expect(assessRollingEmptiness(built({}), ["payments", "challenges"]).reasons).toEqual([
      "table challenges has rows",
      "table payments has rows",
    ]);
  });

  it("still refuses accounts that the class counts failed to count", () => {
    expect(assessRollingEmptiness(built({}, 3), []).empty).toBe(false);
  });
});

describe("probed tables", () => {
  it("are the pinned evidence tables minus exactly the audit log and the seeded price catalog", () => {
    const pinned = Object.keys(ROLLING_ADOPTION_IMMUTABLE_TABLES).sort();
    const left = pinned.filter((table) => !ROLLING_BOOTSTRAP_PROBED_TABLES.includes(table));
    expect(left).toEqual(["admin_audit_events", "subscription_price_versions"]);
    for (const table of ROLLING_BOOTSTRAP_PROBED_TABLES) expect(table).toMatch(/^[a-z_]+$/);
    for (const money of ["payments", "orders", "weekly_subscriptions", "trading_accounts"])
      expect(ROLLING_BOOTSTRAP_PROBED_TABLES).toContain(money);
  });
});

describe("migrate image entry wiring (source)", () => {
  const cli = readFileSync(fileURLToPath(new URL("../migrations/cli.ts", import.meta.url)), "utf8");

  it("runs the bootstrap only after a successful apply and never in check mode", () => {
    expect(cli).toContain('if (result === "applied")');
    expect(cli.indexOf("DATABASE_MIGRATIONS")).toBeLessThan(cli.indexOf("runRollingBootstrapJob("));
    expect(cli.indexOf('if (result === "applied")')).toBeLessThan(
      cli.indexOf("runRollingBootstrapJob("),
    );
  });

  it("exits non-zero on a bootstrap failure and logs a refusal as a warning that still exits 0", () => {
    expect(cli).toContain("process.exitCode = 1");
    expect(cli).toContain("ROLLING_CUTOVER_REQUIRED");
    expect(cli).toContain("console.warn(line)");
  });

  it("points the log line at a runbook that exists in the repository", () => {
    const runbook = fileURLToPath(
      new URL(`../../../../${ROLLING_CUTOVER_RUNBOOK}`, import.meta.url),
    );
    expect(readFileSync(runbook, "utf8")).toContain("--confirm-environment");
  });
});
