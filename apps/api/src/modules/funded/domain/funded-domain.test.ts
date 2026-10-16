import type { JsonObject } from "@propfirm/contracts/api";
import { assertFundedRuleSnapshot } from "./funded-static-risk-policy.js";
import { describe, expect, it } from "vitest";
import {
  FUNDED_DISPLAY_NUMBER_NAMESPACE,
  NON_SCALING_FIRM_SPLIT_PCT,
  NON_SCALING_MINIMUM_PAYOUT,
  NON_SCALING_PAYOUT_COOLDOWN,
  NON_SCALING_TRADER_SPLIT_PCT,
  assertFundedModeSelection,
  assertFundedResetEligible,
  buildFundedRuleSnapshot,
  evaluateFundedStaticRisk,
  evaluateScalingTarget,
  formatFundedPublicAccountId,
  fundedResetPrice,
  fundedStaticFloor,
  initialScalingBootstrap,
  nextFinalLevelCycleNumber,
  nonScalingAvailableProfit,
  planScalingReview,
  recordQualifyingPaidPayout,
  scalingMultiplier,
  scalingSize,
  scalingSplit,
  scalingTarget,
  scalingTargetOperationKey,
  type ScalingReviewDecision,
} from "./index.js";

describe("Funded lifecycle and mode policy", () => {
  it("formats the dedicated FUNDED sequence without MAX plus one", () => {
    expect(FUNDED_DISPLAY_NUMBER_NAMESPACE).toBe("FUNDED");
    expect(formatFundedPublicAccountId(1n)).toBe("F0000001");
    expect(formatFundedPublicAccountId(9_999_999n)).toBe("F9999999");
    expect(() => formatFundedPublicAccountId(0n)).toThrow();
  });

  it("allows only the initial immutable selection or a same-mode replay", () => {
    expect(assertFundedModeSelection("PENDING_MODE_SELECTION", null, "NON_SCALING")).toBe("SELECT");
    expect(assertFundedModeSelection("PENDING_ACTIVATION", "SCALING", "SCALING")).toBe("REPLAY");
    expect(() =>
      assertFundedModeSelection("PENDING_ACTIVATION", "SCALING", "NON_SCALING"),
    ).toThrow();
  });
});

describe("Funded static risk policy", () => {
  it("uses a two-percent static floor and inclusive breach boundary", () => {
    expect(fundedStaticFloor("100000")).toBe("98000.00000000");
    expect(evaluateFundedStaticRisk("100000", "98000").breached).toBe(true);
    expect(evaluateFundedStaticRisk("100000", "98000.00000001").breached).toBe(false);
    expect(evaluateFundedStaticRisk("100000", "97999.99999999").breached).toBe(true);
  });

  it.each(["NON_SCALING", "SCALING"] as const)(
    "builds runtime-valid server snapshots for %s without Challenge-only rules",
    (mode) => {
      const snapshot = buildFundedRuleSnapshot({
        mode,
        referenceBaseline: "100000",
        ...(mode === "SCALING" ? { currentScaleLevel: 0 } : {}),
      });
      expect(snapshot).toMatchObject({
        schemaVersion: 1,
        fundedMode: mode,
        staticDrawdownPct: "2.00000000",
        staticDrawdownReference: "ORIGINAL_FUNDED_STARTING_BALANCE",
        staticDrawdownFloor: "98000.00000000",
      });
      expect(snapshot).not.toHaveProperty("dailyLossPct");
      expect(snapshot).not.toHaveProperty("dailyLossPercent");
      expect(snapshot).not.toHaveProperty("maxOpenPositions");
      expect(snapshot).not.toHaveProperty("newsRestriction");
      expect(snapshot).not.toHaveProperty("scalpingRestriction");
    },
  );
});

describe("NON_SCALING policy", () => {
  it("locks the split, minimum, cooldown, baseline profit, and reset price", () => {
    expect(NON_SCALING_TRADER_SPLIT_PCT).toBe("100.00000000");
    expect(NON_SCALING_FIRM_SPLIT_PCT).toBe("0.00000000");
    expect(NON_SCALING_MINIMUM_PAYOUT).toBe("50.00000000");
    expect(NON_SCALING_PAYOUT_COOLDOWN).toBeNull();
    expect(nonScalingAvailableProfit("104000", "100000")).toBe("4000.00000000");
    expect(nonScalingAvailableProfit("99999.99999999", "100000")).toBe("0.00000000");
    expect(fundedResetPrice("100000")).toBe("1500.00000000");
    expect(fundedResetPrice("1000")).toBe("15.00000000");
  });

  it("allows reset only for failed NON_SCALING accounts", () => {
    expect(() => assertFundedResetEligible("NON_SCALING", "FAILED")).not.toThrow();
    expect(() => assertFundedResetEligible("NON_SCALING", "ACTIVE")).toThrow();
    expect(() => assertFundedResetEligible("SCALING", "FAILED")).toThrow();
  });
});

describe("SCALING policy", () => {
  it.each([
    [0, "1", "100000.00000000"],
    [1, "2", "200000.00000000"],
    [2, "4", "400000.00000000"],
    [3, "8", "800000.00000000"],
    [4, "16", "1600000.00000000"],
    [5, "32", "3200000.00000000"],
  ])("maps level %i to Decimal-safe multiplier %s and size %s", (level, multiplier, size) => {
    expect(scalingMultiplier(level)).toBe(multiplier);
    expect(scalingSize("100000", level)).toBe(size);
  });

  it("keeps level-five authoritative sizes exact through string-only multiplication", () => {
    expect(scalingSize("1000.00000000", 5)).toBe("32000.00000000");
    expect(scalingSize("128000.00000000", 5)).toBe("4096000.00000000");
  });

  it("rejects a sixth doubling", () => {
    expect(() => scalingMultiplier(6)).toThrow();
  });

  it("uses live Equity with equality reaching the exact two-percent target", () => {
    expect(scalingTarget("100000")).toEqual({
      baseline: "100000.00000000",
      targetProfitPct: "2.00000000",
      targetProfitAmount: "2000.00000000",
      targetEquity: "102000.00000000",
    });
    expect(evaluateScalingTarget("100000", "102000").reached).toBe(true);
    expect(evaluateScalingTarget("100000", "101999.99999999").reached).toBe(false);
  });

  it("keeps qualifying gross exact and reports overshoot without a ledger mutation", () => {
    expect(evaluateScalingTarget("100000", "102600")).toMatchObject({
      qualifyingGross: "2000.00000000",
      overshootAmount: "600.00000000",
    });
  });

  it("uses 50/50 at levels zero through four and 90/10 at level five", () => {
    for (let level = 0; level <= 4; level += 1) {
      expect(scalingSplit(level)).toEqual({
        traderPct: "50.00000000",
        firmPct: "50.00000000",
      });
    }
    expect(scalingSplit(5)).toEqual({
      traderPct: "90.00000000",
      firmPct: "10.00000000",
    });
  });

  it("increments only the bounded pre-final PAID counter and requests review at two", () => {
    expect(recordQualifyingPaidPayout(0, 0)).toEqual({
      previousCount: 0,
      nextCount: 1,
      reviewRequired: false,
    });
    expect(recordQualifyingPaidPayout(4, 1)).toEqual({
      previousCount: 1,
      nextCount: 2,
      reviewRequired: true,
    });
    expect(() => recordQualifyingPaidPayout(0, 2)).toThrow();
    expect(recordQualifyingPaidPayout(5, 0)).toEqual({
      previousCount: 0,
      nextCount: 0,
      reviewRequired: false,
    });
  });

  it("supports unbounded positive cycles at final level without a level-six review", () => {
    expect(nextFinalLevelCycleNumber(1)).toBe(2);
    expect(nextFinalLevelCycleNumber(100)).toBe(101);
  });

  it("constructs a deterministic target-operation identity without claiming live Equity", () => {
    expect(scalingTargetOperationKey("funded", "generation", "cycle")).toBe(
      "FUNDED:funded:GENERATION:generation:CYCLE:cycle",
    );
  });
});

describe("Scaling review policy", () => {
  const base = {
    accountStatus: "SCALING_REVIEW",
    currentLevel: 2,
    currentSize: "400000",
    currentBaseline: "400000",
    generationNumber: 1,
    paidQualifyingPayoutCount: 2,
  };

  it.each([
    ["APPROVE", "ACTIVE", 3, "800000.00000000", 1, true],
    ["HOLD", "HELD", 2, "400000.00000000", 1, false],
    ["REJECT_CONTINUE", "ACTIVE", 2, "400000.00000000", 2, true],
    ["REJECT_BREACH", "FAILED", 2, "400000.00000000", 1, false],
  ] as const)(
    "%s produces the locked transition",
    (decision, status, level, size, generation, createGeneration) => {
      const result = planScalingReview({ ...base, decision });
      expect(result).toMatchObject({
        nextAccountStatus: status,
        nextLevel: level,
        nextSize: size,
        nextGenerationNumber: generation,
        createGeneration,
      });
    },
  );

  it("permits an explicit terminal follow-up after HOLD but no generic hold release", () => {
    for (const decision of ["APPROVE", "REJECT_CONTINUE", "REJECT_BREACH"] as const) {
      expect(() => planScalingReview({ ...base, accountStatus: "HELD", decision })).not.toThrow();
    }
    expect(() => planScalingReview({ ...base, accountStatus: "HELD", decision: "HOLD" })).toThrow();
  });

  it.each([0, 1, 2, 3, 4])("approves exactly level %i to its next level", (currentLevel) => {
    expect(
      planScalingReview({
        ...base,
        currentLevel,
        currentSize: scalingSize("100000", currentLevel),
        currentBaseline: scalingSize("100000", currentLevel),
        decision: "APPROVE",
      }).nextLevel,
    ).toBe(currentLevel + 1);
  });

  it("rejects approval or review at final level five", () => {
    expect(() => planScalingReview({ ...base, currentLevel: 5, decision: "APPROVE" })).toThrow();
  });

  it("bootstraps level zero generation one and cycle one", () => {
    expect(initialScalingBootstrap("100000")).toMatchObject({
      currentScaleLevel: 0,
      currentBaseline: "100000.00000000",
      generationNumber: 1,
      paidQualifyingPayoutCount: 0,
      cycleNumber: 1,
      targetProfitAmount: "2000.00000000",
      targetEquity: "102000.00000000",
    });
  });

  it("retains the physical decision vocabulary exactly", () => {
    const decisions: readonly ScalingReviewDecision[] = [
      "APPROVE",
      "HOLD",
      "REJECT_CONTINUE",
      "REJECT_BREACH",
    ];
    expect(decisions).toHaveLength(4);
  });
});

describe("one-step funded snapshot", () => {
  it("uses original funded size for payout minimum independently of the risk reference", () => {
    expect(
      buildFundedRuleSnapshot({
        mode: "UNIVERSAL",
        referenceBaseline: "5000",
        originalFundedSize: "10000",
      }),
    ).toMatchObject({
      minimumPayout: "200.00000000",
      minimumPayoutPercent: "2.00000000",
      payoutSplitSequence: [
        "60.00000000",
        "70.00000000",
        "80.00000000",
        "90.00000000",
        "100.00000000",
      ],
    });
  });
  it("builds static-only funded rules without target, consistency or daily loss", () => {
    const snapshot = buildFundedRuleSnapshot({
      mode: "UNIVERSAL",
      referenceBaseline: "100000",
    });
    expect(snapshot).toMatchObject({
      dailyLossRule: null,
      staticDrawdownFloor: "98000.00000000",
      profitTarget: null,
      consistencyRule: null,
      trailingLossRule: null,
    });
    expect(snapshot).not.toHaveProperty("dailyLossPercent");
    expect(snapshot).not.toHaveProperty("dailyReferenceMode");
  });
  it("retains historical snapshots without introducing daily risk", () => {
    const snapshot = buildFundedRuleSnapshot({ mode: "UNIVERSAL", referenceBaseline: "100000" });
    expect(snapshot).not.toHaveProperty("dailyLossPercent");
    expect(snapshot).toMatchObject({ dailyLossRule: null, staticDrawdownFloor: "98000.00000000" });
  });
});

describe("funded persisted news policy snapshot replay", () => {
  it.each(["NON_SCALING", "SCALING", "UNIVERSAL"] as const)(
    "accepts equivalent nested JSON key order for %s",
    (mode) => {
      const snapshot = buildFundedRuleSnapshot({ mode, referenceBaseline: "100000" });
      const policy = snapshot["newsOperationalPolicy"] as JsonObject;
      const persisted = {
        ...snapshot,
        newsOperationalPolicy: Object.fromEntries(Object.entries(policy).reverse()),
      };
      expect(JSON.stringify(persisted["newsOperationalPolicy"])).not.toBe(JSON.stringify(policy));
      expect(() => assertFundedRuleSnapshot(persisted, mode, "100000")).not.toThrow();
    },
  );
  it.each(["missing", "changed", "wrong type", "extra", "punitive"])(
    "rejects %s policy evidence despite JSON key reordering",
    (kind) => {
      const snapshot = buildFundedRuleSnapshot({ mode: "SCALING", referenceBaseline: "100000" });
      const policy: Record<string, JsonObject[string]> = {
        ...(snapshot["newsOperationalPolicy"] as JsonObject),
      };
      if (kind === "missing") delete policy["provider"];
      if (kind === "changed") policy["provider"] = "UNAPPROVED";
      if (kind === "wrong type") policy["windowMinutes"] = "3";
      if (kind === "extra") policy["unexpected"] = true;
      if (kind === "punitive") policy["strikes"] = true;
      const persisted = {
        ...snapshot,
        newsOperationalPolicy: Object.fromEntries(Object.entries(policy).reverse()),
      };
      expect(() => assertFundedRuleSnapshot(persisted, "SCALING", "100000")).toThrow(
        "newsOperationalPolicy is invalid",
      );
    },
  );
  it("preserves the existing optional metadata contract for historical snapshots", () => {
    const snapshot = {
      ...buildFundedRuleSnapshot({ mode: "SCALING", referenceBaseline: "100000" }),
    };
    delete snapshot["newsOperationalPolicy"];
    expect(() => assertFundedRuleSnapshot(snapshot, "SCALING", "100000")).not.toThrow();
  });
});
