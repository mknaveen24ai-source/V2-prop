import { describe, expect, it } from "vitest";
import { riskFlagListFiltersSchema, riskFlagReviewSchema } from "./risk-flags.schemas.js";

describe("risk flag review input", () => {
  const valid = {
    decision: "CLEAR",
    reason: "Verified as one household with the account holder",
    expectedVersion: "0",
  };

  it("accepts a CLEAR or CONFIRM decision with a reason of at least 20 characters", () => {
    expect(riskFlagReviewSchema.safeParse(valid).success).toBe(true);
    expect(riskFlagReviewSchema.safeParse({ ...valid, decision: "CONFIRM" }).success).toBe(true);
  });

  it("refuses a short or blank reason, an unknown decision, a bad version and extra fields", () => {
    for (const bad of [
      { ...valid, reason: "too short" },
      { ...valid, reason: " ".repeat(30) },
      { ...valid, reason: "x".repeat(4001) },
      { ...valid, decision: "RELEASE" },
      { ...valid, expectedVersion: "-1" },
      { ...valid, expectedVersion: "1.5" },
      { ...valid, expectedVersion: "" },
      { ...valid, status: "CLEARED" },
    ])
      expect(riskFlagReviewSchema.safeParse(bad).success).toBe(false);
  });
});

describe("risk flag list filters", () => {
  it("defaults to the open queue, 25 per page", () => {
    expect(riskFlagListFiltersSchema.parse({})).toEqual({ status: "OPEN", limit: 25 });
  });

  it("validates type, user, hold flag, bounded limit and an opaque cursor", () => {
    expect(
      riskFlagListFiltersSchema.parse({
        flagType: "CROSS_ACCOUNT_COPY",
        userId: "56000000-0000-4000-8000-000000000001",
        holdsPayouts: "true",
        limit: "100",
        cursor: "abc_DEF-123",
      }),
    ).toMatchObject({ flagType: "CROSS_ACCOUNT_COPY", holdsPayouts: true, limit: 100 });
    for (const bad of [
      { flagType: "UNKNOWN" },
      { userId: "not-a-uuid" },
      { holdsPayouts: "yes" },
      { limit: "101" },
      { limit: "0" },
      { cursor: "has spaces" },
      { status: "ALL" },
      { unexpected: "1" },
    ])
      expect(riskFlagListFiltersSchema.safeParse(bad).success).toBe(false);
  });
});
