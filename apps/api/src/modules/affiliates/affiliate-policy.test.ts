import { describe, expect, it } from "vitest";
import {
  AFFILIATE_POLICY_VERSION,
  AffiliatePolicyError,
  PROTECTED,
  TIERS,
  allocateCommission,
  classifyCommissionCategory,
  commissionAmount,
  defaultRate,
  startingTierSettlement,
  tierForCount,
} from "./affiliate-policy.js";

/** Oracle copied from SQL `affiliate_lifetime_tier` / `affiliate_default_rate` (design 3.5). */
function sqlTier(renewals: bigint): number {
  if (renewals >= 5000n) return 7;
  if (renewals >= 2000n) return 6;
  if (renewals >= 1000n) return 5;
  if (renewals >= 500n) return 4;
  if (renewals >= 200n) return 3;
  if (renewals >= 100n) return 2;
  if (renewals >= 50n) return 1;
  return 0;
}
const SQL_RATES = [5, 10, 15, 20, 25, 30, 35, 40];

describe("tiers (spec 18.2, V38)", () => {
  it("has the policy version and eight rows", () => {
    expect(AFFILIATE_POLICY_VERSION).toBe(1);
    expect(TIERS).toHaveLength(8);
    expect(TIERS.map((row) => row.rate)).toEqual(SQL_RATES.map((rate) => `${rate}.00000000`));
    expect(Object.isFrozen(TIERS)).toBe(true);
  });

  it.each([
    [0n, 0],
    [1n, 0],
    [49n, 0],
    [50n, 1],
    [99n, 1],
    [100n, 2],
    [199n, 2],
    [200n, 3],
    [499n, 3],
    [500n, 4],
    [999n, 4],
    [1000n, 5],
    [1999n, 5],
    [2000n, 6],
    [4999n, 6],
    [5000n, 7],
    [5001n, 7],
    [1_000_000n, 7],
  ])("count %s is tier %i", (count, tier) => {
    expect(tierForCount(count)).toBe(tier);
  });

  it.each([
    [0, "5.00000000"],
    [1, "10.00000000"],
    [2, "15.00000000"],
    [3, "20.00000000"],
    [4, "25.00000000"],
    [5, "30.00000000"],
    [6, "35.00000000"],
    [7, "40.00000000"],
  ])("tier %i default rate %s", (tier, rate) => {
    expect(defaultRate(tier)).toBe(rate);
  });

  it("matches the SQL function over a sweep 0..5100", () => {
    for (let count = 0n; count <= 5100n; count += 1n) {
      expect(tierForCount(count)).toBe(sqlTier(count));
      expect(Number(defaultRate(tierForCount(count)))).toBe(SQL_RATES[sqlTier(count)]);
    }
  });

  it("table rows are contiguous and agree with tierForCount at their bounds", () => {
    let expectedMin = 0n;
    for (const row of TIERS) {
      expect(row.minRenewals).toBe(expectedMin);
      expect(tierForCount(row.minRenewals)).toBe(row.tier);
      if (row.maxRenewals !== null) {
        expect(tierForCount(row.maxRenewals)).toBe(row.tier);
        expectedMin = row.maxRenewals + 1n;
      } else {
        expect(row.tier).toBe(7);
      }
    }
  });

  it.each([-1n, -5000n])("refuses a negative count %s", (count) => {
    expect(() => tierForCount(count)).toThrow(AffiliatePolicyError);
  });

  it("refuses a non-bigint count and an unknown tier", () => {
    expect(() => tierForCount(5 as unknown as bigint)).toThrow(AffiliatePolicyError);
    for (const tier of [-1, 8, 1.5, Number.NaN]) {
      expect(() => defaultRate(tier)).toThrow(AffiliatePolicyError);
    }
  });
});

describe("protected rates (D8)", () => {
  it("are 40% and 10%", () => {
    expect(PROTECTED).toEqual({ FIRST_PURCHASE: "40.00000000", REACTIVATION: "10.00000000" });
    expect(Object.isFrozen(PROTECTED)).toBe(true);
  });
});

describe("classifyCommissionCategory (FD-1 and FD-2 defaults, isolated)", () => {
  // FD-1: every rolling PURCHASE is a first purchase; no per-customer counter.
  it("FD-1: every rolling PURCHASE of one week is FIRST_PURCHASE, irrespective of history", () => {
    for (const coverageExpired of [false, true]) {
      expect(
        classifyCommissionCategory({
          kind: "PURCHASE",
          scope: "EVALUATION",
          coverageExpired,
          weeks: 1,
        }),
      ).toBe("FIRST_PURCHASE");
    }
  });

  it.each([2, 3, 4, 5, 52])("FD-1: a %i-week PURCHASE is FIRST_PURCHASE_MULTIWEEK", (weeks) => {
    expect(
      classifyCommissionCategory({
        kind: "PURCHASE",
        scope: "EVALUATION",
        coverageExpired: false,
        weeks,
      }),
    ).toBe("FIRST_PURCHASE_MULTIWEEK");
  });

  it.each(["CONSUMED", "UNPROVEN"] as const)(
    "FD-1 refuses a %s relationship instead of inventing a category",
    (firstPurchaseEligibility) => {
      expect(() =>
        classifyCommissionCategory({
          kind: "PURCHASE",
          scope: "EVALUATION",
          coverageExpired: false,
          weeks: 1,
          firstPurchaseEligibility,
        }),
      ).toThrow("CATEGORY_POLICY_REQUIRED");
    },
  );

  // FD-2: founder kept the proposed reactivation definition blocked.
  it("FD-2: an expired Funded renewal is blocked for any weeks", () => {
    for (const weeks of [1, 2, 4]) {
      expect(() =>
        classifyCommissionCategory({
          kind: "RENEWAL",
          scope: "FUNDED",
          coverageExpired: true,
          weeks,
        }),
      ).toThrow("CATEGORY_POLICY_REQUIRED");
    }
  });

  it("FD-2: a Funded renewal while coverage is still active is ORDINARY_RENEWAL", () => {
    expect(
      classifyCommissionCategory({
        kind: "RENEWAL",
        scope: "FUNDED",
        coverageExpired: false,
        weeks: 1,
      }),
    ).toBe("ORDINARY_RENEWAL");
  });

  it("an Evaluation renewal is ORDINARY_RENEWAL even when coverage expired (late grant, no arrears)", () => {
    for (const coverageExpired of [false, true]) {
      expect(
        classifyCommissionCategory({
          kind: "RENEWAL",
          scope: "EVALUATION",
          coverageExpired,
          weeks: 3,
        }),
      ).toBe("ORDINARY_RENEWAL");
    }
  });

  it("G4: a Funded-scope PURCHASE (first Funded activation) refuses until Phase 6", () => {
    try {
      classifyCommissionCategory({
        kind: "PURCHASE",
        scope: "FUNDED",
        coverageExpired: false,
        weeks: 1,
      });
      throw new Error("expected refusal");
    } catch (error) {
      expect((error as AffiliatePolicyError).code).toBe("CATEGORY_POLICY_REQUIRED");
    }
  });

  it("G4 (Phase 6): a Funded PURCHASE takes the ACTIVE policy category and refuses while it is unset", () => {
    const funded = (
      firstFundedActivationCategory: "FIRST_PURCHASE" | "ORDINARY_RENEWAL" | "REACTIVATION" | null,
      weeks = 1,
    ) =>
      classifyCommissionCategory({
        kind: "PURCHASE",
        scope: "FUNDED",
        coverageExpired: false,
        weeks,
        firstFundedActivationCategory,
      });
    for (const unset of [null, undefined]) {
      expect(() =>
        classifyCommissionCategory({
          kind: "PURCHASE",
          scope: "FUNDED",
          coverageExpired: false,
          weeks: 1,
          ...(unset === null ? { firstFundedActivationCategory: null } : {}),
        }),
      ).toThrowError(expect.objectContaining({ code: "CATEGORY_POLICY_REQUIRED" }));
    }
    expect(funded("FIRST_PURCHASE")).toBe("FIRST_PURCHASE");
    // FIRST_PURCHASE with weeks above 1 follows the G2 multiweek rule.
    expect(funded("FIRST_PURCHASE", 2)).toBe("FIRST_PURCHASE_MULTIWEEK");
    expect(funded("ORDINARY_RENEWAL", 3)).toBe("ORDINARY_RENEWAL");
    expect(funded("REACTIVATION", 2)).toBe("REACTIVATION");
    expect(() => funded("FIRST_PURCHASE_MULTIWEEK" as never)).toThrowError(
      expect.objectContaining({ code: "AFFILIATE_POLICY_INPUT_INVALID" }),
    );
  });

  it("G4 never overrides Evaluation classification or the blocked Funded reactivation rule", () => {
    expect(
      classifyCommissionCategory({
        kind: "PURCHASE",
        scope: "EVALUATION",
        coverageExpired: false,
        weeks: 1,
        firstFundedActivationCategory: "REACTIVATION",
      }),
    ).toBe("FIRST_PURCHASE");
    expect(() =>
      classifyCommissionCategory({
        kind: "RENEWAL",
        scope: "FUNDED",
        coverageExpired: true,
        weeks: 1,
        firstFundedActivationCategory: "FIRST_PURCHASE",
      }),
    ).toThrow("CATEGORY_POLICY_REQUIRED");
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses weeks %s", (weeks) => {
    expect(() =>
      classifyCommissionCategory({
        kind: "RENEWAL",
        scope: "EVALUATION",
        coverageExpired: false,
        weeks,
      }),
    ).toThrow(AffiliatePolicyError);
  });

  it("refuses an unknown kind", () => {
    expect(() =>
      classifyCommissionCategory({
        kind: "OTHER" as "PURCHASE",
        scope: "EVALUATION",
        coverageExpired: false,
        weeks: 1,
      }),
    ).toThrow(AffiliatePolicyError);
  });
});

describe("commissionAmount (V45): round(basis * rate / 100, 8) half-up", () => {
  it.each([
    ["44.99000000", "40.00000000", "17.99600000"],
    ["49.99000000", "5.00000000", "2.49950000"],
    ["14.99000000", "10.00000000", "1.49900000"],
    ["59.96000000", "5.00000000", "2.99800000"],
    ["100.00000000", "0.00000000", "0.00000000"],
    ["100.00000000", "100.00000000", "100.00000000"],
    ["0.00000000", "40", "0.00000000"],
  ])("basis %s at %s%% = %s", (basis, rate, commission) => {
    expect(commissionAmount(basis, rate)).toBe(commission);
  });

  it("rounds half-up at the ninth decimal (x.xxxxxxxx5)", () => {
    expect(commissionAmount("0.00000005", "10")).toBe("0.00000001"); // 5e-9 -> 1e-8
    expect(commissionAmount("0.00000004", "10")).toBe("0.00000000"); // 4e-9 -> 0
    expect(commissionAmount("0.00000015", "10")).toBe("0.00000002"); // 1.5e-8 -> 2e-8
    expect(commissionAmount("0.00000025", "10")).toBe("0.00000003"); // 2.5e-8 -> 3e-8 (not banker's)
    expect(commissionAmount("1.23456789", "5")).toBe("0.06172839"); // 0.0617283945
    expect(commissionAmount("0.00000001", "50")).toBe("0.00000001"); // 5e-9
  });

  it("refuses a negative basis and an out-of-range rate", () => {
    expect(() => commissionAmount("-0.00000001", "5")).toThrow(AffiliatePolicyError);
    expect(() => commissionAmount("10", "100.00000001")).toThrow(AffiliatePolicyError);
    expect(() => commissionAmount("10", "-0.00000001")).toThrow(AffiliatePolicyError);
    expect(() => commissionAmount("NaN", "5")).toThrow();
  });
});

describe("startingTierSettlement (D6, V39, V40)", () => {
  const basis = "59.96000000";

  it("49 + 4 weeks: 5% on the whole basis, count 53, next tier Silver (1), then 10%", () => {
    const result = startingTierSettlement({
      countBefore: 49n,
      weeks: 4,
      category: "ORDINARY_RENEWAL",
      overrideRate: null,
      basis,
    });
    expect(result).toEqual({
      tierBefore: 0,
      tierAfter: 1,
      defaultRate: "5.00000000",
      effectiveRate: "5.00000000",
      countedWeeks: 4,
      countAfter: 53n,
      commission: "2.99800000",
    });
    const next = startingTierSettlement({
      countBefore: result.countAfter,
      weeks: 1,
      category: "ORDINARY_RENEWAL",
      overrideRate: null,
      basis: "14.99000000",
    });
    expect(next.effectiveRate).toBe("10.00000000");
    expect(next.commission).toBe("1.49900000");
  });

  it.each([
    [0n, 1, 0, "5.00000000", 1n],
    [48n, 2, 0, "5.00000000", 50n],
    [49n, 1, 0, "5.00000000", 50n],
    [50n, 1, 1, "10.00000000", 51n],
    [99n, 3, 1, "10.00000000", 102n],
    [199n, 2, 2, "15.00000000", 201n],
    [4999n, 4, 6, "35.00000000", 5003n],
    [5000n, 1, 7, "40.00000000", 5001n],
  ])(
    "count %s + %i weeks uses tier %i (%s) for the whole payment",
    (before, weeks, tier, rate, after) => {
      const result = startingTierSettlement({
        countBefore: before,
        weeks,
        category: "ORDINARY_RENEWAL",
        overrideRate: null,
        basis,
      });
      expect(result.tierBefore).toBe(tier);
      expect(result.effectiveRate).toBe(rate);
      expect(result.defaultRate).toBe(rate);
      expect(result.countAfter).toBe(after);
      expect(result.countedWeeks).toBe(weeks);
      expect(result.commission).toBe(commissionAmount(basis, rate));
    },
  );

  it("an ordinary override replaces the default rate; 0 and 100 are valid; default_rate still recorded", () => {
    const at = (overrideRate: string) =>
      startingTierSettlement({
        countBefore: 60n,
        weeks: 1,
        category: "ORDINARY_RENEWAL",
        overrideRate,
        basis: "100.00000000",
      });
    expect(at("0")).toMatchObject({ effectiveRate: "0.00000000", commission: "0.00000000" });
    expect(at("100")).toMatchObject({ effectiveRate: "100.00000000", commission: "100.00000000" });
    expect(at("12.5")).toMatchObject({
      effectiveRate: "12.50000000",
      defaultRate: "10.00000000",
      commission: "12.50000000",
    });
    for (const bad of ["100.00000001", "-0.00000001", "NaN", "0.000000001"]) {
      expect(() => at(bad)).toThrow();
    }
    expect(() => at("100.00000001")).toThrow(/OVERRIDE_RATE_INVALID/);
  });

  it("FIRST_PURCHASE is 40% of the net at every tier, counts nothing, and cannot be overridden", () => {
    for (const countBefore of [0n, 49n, 50n, 999n, 5000n]) {
      const result = startingTierSettlement({
        countBefore,
        weeks: 1,
        category: "FIRST_PURCHASE",
        overrideRate: null,
        basis: "44.99000000",
      });
      expect(result.effectiveRate).toBe("40.00000000");
      expect(result.commission).toBe("17.99600000");
      expect(result.countedWeeks).toBe(0);
      expect(result.countAfter).toBe(countBefore);
      expect(result.tierAfter).toBe(result.tierBefore);
      expect(result.defaultRate).toBe(defaultRate(tierForCount(countBefore)));
    }
    expect(() =>
      startingTierSettlement({
        countBefore: 0n,
        weeks: 1,
        category: "FIRST_PURCHASE",
        overrideRate: "5",
        basis: "10",
      }),
    ).toThrow(/PROTECTED_RATE_NOT_OVERRIDABLE/);
  });

  it("REACTIVATION is 10% of the net, cannot be overridden, and needs the G3 rule", () => {
    const reactivate = (flag: boolean | null | undefined, overrideRate: string | null = null) =>
      startingTierSettlement({
        countBefore: 49n,
        weeks: 2,
        category: "REACTIVATION",
        overrideRate,
        basis: "29.98000000",
        ...(flag === undefined ? {} : { reactivationCountsTowardRenewals: flag }),
      });
    expect(reactivate(false)).toMatchObject({
      effectiveRate: "10.00000000",
      commission: "2.99800000",
      countedWeeks: 0,
      countAfter: 49n,
      tierAfter: 0,
    });
    expect(reactivate(true)).toMatchObject({
      effectiveRate: "10.00000000",
      commission: "2.99800000",
      countedWeeks: 2,
      countAfter: 51n,
      tierBefore: 0,
      tierAfter: 1,
    });
    for (const unset of [null, undefined]) {
      expect(() => reactivate(unset)).toThrow(/CATEGORY_POLICY_REQUIRED/);
    }
    expect(() => reactivate(true, "5")).toThrow(/PROTECTED_RATE_NOT_OVERRIDABLE/);
  });

  it("refuses invalid weeks, a negative basis and a negative count", () => {
    const base = {
      countBefore: 0n,
      weeks: 1,
      category: "ORDINARY_RENEWAL" as const,
      overrideRate: null,
      basis: "10.00000000",
    };
    expect(() => startingTierSettlement({ ...base, weeks: 0 })).toThrow(AffiliatePolicyError);
    expect(() => startingTierSettlement({ ...base, basis: "-1" })).toThrow(AffiliatePolicyError);
    expect(() => startingTierSettlement({ ...base, countBefore: -1n })).toThrow(
      AffiliatePolicyError,
    );
    expect(() =>
      startingTierSettlement({ ...base, category: "OTHER" as "ORDINARY_RENEWAL" }),
    ).toThrow(AffiliatePolicyError);
  });
});

describe("allocateCommission (OI-15 residual allocation)", () => {
  const sum = (values: readonly string[]) =>
    values.reduce((total, value) => total + BigInt(value.replace(".", "")), 0n);

  it("a single part takes the whole basis", () => {
    expect(allocateCommission("44.99000000", [{ key: "MAIN", weeks: 3 }])).toEqual([
      { key: "MAIN", weeks: 3, basis: "44.99000000" },
    ]);
  });

  it("splits by weeks, rounding half-up, with the residual on the last part", () => {
    const parts = allocateCommission("10.00000000", [
      { key: "A", weeks: 1 },
      { key: "B", weeks: 1 },
      { key: "C", weeks: 1 },
    ]);
    expect(parts.map((part) => part.basis)).toEqual(["3.33333333", "3.33333333", "3.33333334"]);
    expect(sum(parts.map((part) => part.basis))).toBe(1_000_000_000n);
  });

  it("a half boundary rounds up on non-last parts", () => {
    const parts = allocateCommission("0.00000003", [
      { key: "A", weeks: 1 },
      { key: "B", weeks: 1 },
    ]);
    // 1.5e-8 -> 2e-8 (half-up); residual 1e-8
    expect(parts.map((part) => part.basis)).toEqual(["0.00000002", "0.00000001"]);
  });

  it("preserves extra part fields and order", () => {
    const parts = allocateCommission("29.98000000", [
      { key: "FIRST", weeks: 1, category: "FIRST_PURCHASE" },
      { key: "ORD", weeks: 1, category: "ORDINARY_RENEWAL" },
    ]);
    expect(parts.map((part) => [part.key, part.category, part.basis])).toEqual([
      ["FIRST", "FIRST_PURCHASE", "14.99000000"],
      ["ORD", "ORDINARY_RENEWAL", "14.99000000"],
    ]);
  });

  it("always sums exactly to the basis and never goes negative (sweep)", () => {
    for (const basis of [
      "0.00000000",
      "0.00000001",
      "0.00000002",
      "0.00000005",
      "17.99600001",
      "479.96000000",
    ]) {
      for (const weeks of [
        [1],
        [1, 1],
        [1, 2],
        [3, 1],
        [1, 1, 1, 1],
        [4, 1, 1],
        [1, 1, 1, 1, 1, 1, 1],
      ]) {
        const parts = allocateCommission(
          basis,
          weeks.map((value, index) => ({ key: `P${index}`, weeks: value })),
        );
        expect(sum(parts.map((part) => part.basis))).toBe(BigInt(basis.replace(".", "")));
        for (const part of parts) expect(part.basis.startsWith("-")).toBe(false);
      }
    }
  });

  it("refuses no parts, invalid weeks and a negative basis", () => {
    expect(() => allocateCommission("10", [])).toThrow(AffiliatePolicyError);
    expect(() => allocateCommission("10", [{ weeks: 0 }])).toThrow(AffiliatePolicyError);
    expect(() => allocateCommission("-1", [{ weeks: 1 }])).toThrow(AffiliatePolicyError);
  });
});
