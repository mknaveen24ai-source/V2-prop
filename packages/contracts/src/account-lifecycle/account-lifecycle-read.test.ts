import { describe, expect, it } from "vitest";
import {
  accountLifecycleBatchSchema,
  accountLifecycleResultSchema,
  accountLifecycleViewSchema,
  adminAccountLifecycleReadSchema,
  supportSafeLifecycleListSchema,
  supportSafeLifecycleResultSchema,
} from "./index.js";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";
// PostgreSQL JSON (jsonb of timestamptz) and the database instant helper, both real emitters.
const PG_JSON = "2026-11-08T12:00:00.123456+00:00";
const PG_HELPER = "2026-11-08T12:00:00.123456Z";

function view(overrides: Record<string, unknown> = {}) {
  return {
    accountId: ID_A,
    lifecycleId: ID_B,
    version: "3",
    serverNow: PG_HELPER,
    activatedAt: "2026-11-01T00:00:00.000000+00:00",
    state: "OPEN",
    subscription: {
      id: ID_B,
      paidThrough: "2026-11-15T00:00:00+00:00",
      unpaidTerminationAt: "2026-11-25T00:00:00+00:00",
      coverage: "ACTIVE",
      weeklyPrice: "29.99000000",
      currency: "USD",
      purchasableWeeks: [1, 2, 3, 4],
      canRenew: true,
      blockedReasons: [],
    },
    inactivity: {
      lastQualifyingActivityAt: PG_JSON,
      lastQualifyingActivityKind: "TRADE_OPENED",
      deadlineAt: "2026-11-18T12:00:00.123456+00:00",
      durationSeconds: 864000,
    },
    holds: [{ reason: "PAYOUT_PROCEED_REQUIRED", since: PG_JSON, sourceId: "payout-1" }],
    liquidation: { required: false, state: null, reason: null },
    permissions: { canOpenExposure: true, canRequestPayout: false },
    terminal: null,
    ...overrides,
  };
}

describe("lifecycle instants (the known serverNow bug)", () => {
  it.each([PG_JSON, PG_HELPER, "2026-11-08 12:00:00.123456+00", "2026-11-08T12:00:00.123Z"])(
    "accepts serverNow %s",
    (serverNow) => {
      expect(accountLifecycleViewSchema.safeParse(view({ serverNow })).success).toBe(true);
    },
  );
  it("still refuses a bare local time and arbitrary strings", () => {
    for (const serverNow of ["2026-11-08T12:00:00.123456", "now", "2026-02-30T00:00:00Z"])
      expect(accountLifecycleViewSchema.safeParse(view({ serverNow })).success).toBe(false);
  });
});

describe("LifecycleResult discriminated union", () => {
  it("accepts the four branches with the right payload", () => {
    expect(
      accountLifecycleResultSchema.safeParse({ model: "ROLLING", lifecycle: view() }).success,
    ).toBe(true);
    for (const model of ["LEGACY", "NOT_APPLICABLE", "UNAVAILABLE"])
      expect(accountLifecycleResultSchema.safeParse({ model, lifecycle: null }).success).toBe(true);
    expect(
      adminAccountLifecycleReadSchema.safeParse({ model: "UNAVAILABLE", lifecycle: null }).success,
    ).toBe(true);
  });
  it("refuses a missing, synthetic or mismatched payload", () => {
    expect(
      accountLifecycleResultSchema.safeParse({ model: "ROLLING", lifecycle: null }).success,
    ).toBe(false);
    expect(
      accountLifecycleResultSchema.safeParse({ model: "LEGACY", lifecycle: view() }).success,
    ).toBe(false);
    expect(
      accountLifecycleResultSchema.safeParse({ model: "UNKNOWN", lifecycle: null }).success,
    ).toBe(false);
    expect(
      accountLifecycleResultSchema.safeParse({ model: "UNAVAILABLE", lifecycle: null, extra: 1 })
        .success,
    ).toBe(false);
  });
  it("parses a batched read with one snapshot instant", () => {
    const batch = {
      asOf: PG_HELPER,
      accounts: [
        { publicAccountId: "PV-1", result: { model: "ROLLING", lifecycle: view() } },
        { publicAccountId: "PV-2", result: { model: "NOT_APPLICABLE", lifecycle: null } },
      ],
    };
    expect(accountLifecycleBatchSchema.safeParse(batch).success).toBe(true);
    expect(
      accountLifecycleBatchSchema.safeParse({
        ...batch,
        accounts: Array(101).fill(batch.accounts[1]),
      }).success,
    ).toBe(false);
  });
});

describe("support-safe lifecycle", () => {
  const safe = {
    state: "OPEN",
    coverage: "ACTIVE",
    paidThrough: PG_JSON,
    unpaidTerminationAt: PG_JSON,
    inactivityDeadlineAt: PG_JSON,
    lastQualifyingActivityAt: null,
    holdReasons: ["SUBSCRIPTION_EXPIRY"],
    liquidation: { required: true, state: "CLOSING", reason: "SUBSCRIPTION_EXPIRY" },
    terminal: null,
    nextAssistance: "EXPLAIN_LIQUIDATION",
  };
  it("accepts the safe projection", () => {
    expect(
      supportSafeLifecycleResultSchema.safeParse({ model: "ROLLING", lifecycle: safe }).success,
    ).toBe(true);
    const list = {
      asOf: PG_HELPER,
      items: [
        {
          publicAccountId: "PV-1",
          accountLabel: "Evaluation 50K",
          result: { model: "ROLLING", lifecycle: safe },
        },
      ],
      nextCursor: null,
    };
    expect(supportSafeLifecycleListSchema.safeParse(list).success).toBe(true);
  });
  it("refuses mutation permissions, source ids, internal ids and financial evidence", () => {
    for (const extra of [
      { permissions: { canOpenExposure: true, canRequestPayout: true } },
      { holds: [{ reason: "SUBSCRIPTION_EXPIRY", since: PG_JSON, sourceId: "x" }] },
      { lifecycleId: ID_A },
      { subscriptionId: ID_B },
      { payout: { amount: "1.00000000" } },
    ])
      expect(
        supportSafeLifecycleResultSchema.safeParse({
          model: "ROLLING",
          lifecycle: { ...safe, ...extra },
        }).success,
      ).toBe(false);
  });
  it("refuses an assistance code that is not an explanation or hand-off", () => {
    for (const nextAssistance of ["APPROVE", "RELEASE_HOLD", "PROCEED", "REOPEN_ACCOUNT"])
      expect(
        supportSafeLifecycleResultSchema.safeParse({
          model: "ROLLING",
          lifecycle: { ...safe, nextAssistance },
        }).success,
      ).toBe(false);
  });
});
