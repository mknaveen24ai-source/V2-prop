import { describe, expect, it } from "vitest";
import {
  planUtcBoundaryWork,
  UTC_CAPTURE_BATCH_SIZE,
  UTC_BOUNDARY_SKIP_GUARD_MILLISECONDS,
  type UtcBoundaryPlanRow,
} from "./utc-boundary-batch-plan.js";

const NOON = new Date("2026-10-09T12:00:00.000Z");
const clean: UtcBoundaryPlanRow = {
  startingDay: "2026-10-01",
  effectiveDay: "2026-10-09",
  status: "OPEN",
  fenceId: null,
  permanent: false,
  provisioningPending: false,
  provisioningFloorInputs: null,
};

describe("PF-03 UTC boundary batch plan mirrors recoverAccount's early exits", () => {
  it("a missing authority goes through recoverAccount, which raises ACCOUNT_DAY_AUTHORITY_MISSING", () => {
    expect(planUtcBoundaryWork(undefined, NOON)).toBe("ACCOUNT");
  });

  it("permanent evidence and migration containment are untouched", () => {
    expect(planUtcBoundaryWork({ ...clean, permanent: true }, NOON)).toBe("NONE");
    expect(planUtcBoundaryWork({ ...clean, startingDay: null }, NOON)).toBe("NONE");
    // recoverAccount returns on permanent before it provisions anything.
    expect(
      planUtcBoundaryWork({ ...clean, permanent: true, provisioningPending: true }, NOON),
    ).toBe("NONE");
    expect(
      planUtcBoundaryWork({ ...clean, startingDay: null, provisioningPending: true }, NOON),
    ).toBe("NONE");
  });

  it("a pending provisioning insert always goes through recoverAccount", () => {
    expect(planUtcBoundaryWork({ ...clean, provisioningPending: true }, NOON)).toBe("ACCOUNT");
  });

  it("an existing provisioning row whose floor inputs riskFloor rejects goes through recoverAccount", () => {
    const inputs = (balance: string, percent: string) => ({
      ...clean,
      provisioningFloorInputs: { balance, percent },
    });
    expect(planUtcBoundaryWork(inputs("100000.00000000", "5.00000000"), NOON)).toBe("NONE");
    for (const [balance, percent] of [
      ["100000", "five"],
      ["100000", "0"],
      ["100000", "100.1"],
      ["not-a-number", "5"],
    ] as const)
      expect(planUtcBoundaryWork(inputs(balance, percent), NOON)).toBe("ACCOUNT");
    // Permanent evidence and migration containment still return before provisioning.
    expect(planUtcBoundaryWork({ ...inputs("100000", "five"), permanent: true }, NOON)).toBe(
      "NONE",
    );
    expect(planUtcBoundaryWork({ ...inputs("100000", "five"), startingDay: null }, NOON)).toBe(
      "NONE",
    );
  });

  it("a capture transaction never holds more savepoints than PostgreSQL caches (64)", () => {
    expect(UTC_CAPTURE_BATCH_SIZE).toBe(50);
    expect(UTC_CAPTURE_BATCH_SIZE).toBeLessThanOrEqual(64);
  });

  it("mid-day an open current day needs nothing: freeze_account_day would return NULL", () => {
    expect(planUtcBoundaryWork(clean, NOON)).toBe("NONE");
    expect(planUtcBoundaryWork({ ...clean, status: "BLOCKED" }, NOON)).toBe("NONE");
    // A fence id on a non-frozen, non-blocked authority is not reusable (0036:221).
    expect(planUtcBoundaryWork({ ...clean, fenceId: "f" }, NOON)).toBe("NONE");
  });

  it("a reusable fence is always re-witnessed, whatever the time", () => {
    expect(planUtcBoundaryWork({ ...clean, fenceId: "f", status: "FROZEN" }, NOON)).toBe("FREEZE");
    expect(planUtcBoundaryWork({ ...clean, fenceId: "f", status: "BLOCKED" }, NOON)).toBe("FREEZE");
  });

  it("never skips within 130 s of midnight, 10 s before freeze_account_day's own 120 s window", () => {
    expect(UTC_BOUNDARY_SKIP_GUARD_MILLISECONDS).toBe(130_000);
    const midnight = Date.parse("2026-10-10T00:00:00.000Z");
    const at = (ms: number) => new Date(midnight - ms);
    expect(planUtcBoundaryWork(clean, at(130_001))).toBe("NONE");
    expect(planUtcBoundaryWork(clean, at(130_000))).toBe("FREEZE");
    expect(planUtcBoundaryWork(clean, at(125_000))).toBe("FREEZE");
    expect(planUtcBoundaryWork(clean, at(120_000))).toBe("FREEZE");
    expect(planUtcBoundaryWork(clean, at(1))).toBe("FREEZE");
  });

  it("only a single elapsed day is captured in a batch; catch-up and clock conflicts stay per account", () => {
    const after = new Date("2026-10-10T00:00:05.000Z");
    expect(planUtcBoundaryWork(clean, after)).toBe("CAPTURE");
    expect(planUtcBoundaryWork({ ...clean, effectiveDay: "2026-10-08" }, after)).toBe("ACCOUNT");
    expect(planUtcBoundaryWork({ ...clean, effectiveDay: null }, after)).toBe("ACCOUNT");
    expect(planUtcBoundaryWork({ ...clean, effectiveDay: "2026-10-11" }, after)).toBe("ACCOUNT");
    // Across a month end.
    expect(
      planUtcBoundaryWork(
        { ...clean, effectiveDay: "2026-10-31" },
        new Date("2026-11-01T00:00:01.000Z"),
      ),
    ).toBe("CAPTURE");
  });
});
