import { describe, expect, it } from "vitest";
import {
  AffiliateDiscountConfigError,
  resolveAffiliateDiscount,
  type AffiliateDiscountVersion,
  type ResolveAffiliateDiscountInput,
} from "./affiliate-discount-policy.js";

const now = new Date("2026-11-10T12:00:00.000Z");

function version(patch: Partial<AffiliateDiscountVersion> = {}): AffiliateDiscountVersion {
  return {
    id: "00000000-0000-4000-8000-0000000000a1",
    scope: "GLOBAL",
    status: "ACTIVE",
    discountType: "PERCENTAGE",
    value: "10.00000000",
    capKind: "NONE",
    capUsd: null,
    validFrom: new Date("2026-11-01T00:00:00.000Z"),
    validUntil: null,
    eligiblePlans: ["ONE_STEP", "TWO_STEP"],
    eligibleSizes: [
      "10000.00000000",
      "25000.00000000",
      "50000.00000000",
      "100000.00000000",
      "200000.00000000",
    ],
    eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
    ...patch,
  };
}
const global = (patch: Partial<AffiliateDiscountVersion> = {}) =>
  version({ id: "00000000-0000-4000-8000-0000000000a1", scope: "GLOBAL", ...patch });
const code = (patch: Partial<AffiliateDiscountVersion> = {}) =>
  version({ id: "00000000-0000-4000-8000-0000000000b1", scope: "CODE", ...patch });

function resolve(patch: Partial<ResolveAffiliateDiscountInput> = {}) {
  return resolveAffiliateDiscount({
    gross: "49.99000000",
    plan: "ONE_STEP",
    size: "50000.00000000",
    purpose: "PURCHASE",
    now,
    global: null,
    code: null,
    ...patch,
  });
}

const NONE = {
  source: "NONE",
  versionId: null,
  discount: "0.00000000",
  net: "49.99000000",
};

describe("no candidate: undiscounted (gate G1, spec 18.5)", () => {
  it("returns NONE when nothing is configured", () => {
    expect(resolve()).toEqual(NONE);
  });

  it.each(["DRAFT", "SUPERSEDED", "DISABLED"] as const)(
    "never applies a %s version, even an otherwise valid or an incomplete one",
    (status) => {
      expect(resolve({ global: global({ status }), code: code({ status }) })).toEqual(NONE);
      expect(
        resolve({
          global: global({ status, discountType: null, value: null, validFrom: null }),
        }),
      ).toEqual(NONE);
    },
  );

  it("ignores an ACTIVE version outside its window (valid_from inclusive, valid_until exclusive)", () => {
    const early = new Date("2026-11-10T11:59:59.999Z");
    expect(resolve({ global: global({ validFrom: now, validUntil: null }) }).source).toBe(
      "AFFILIATE_GLOBAL",
    );
    expect(resolve({ now: early, global: global({ validFrom: now }) })).toEqual(NONE);
    const until = new Date("2026-11-10T12:00:00.001Z");
    expect(resolve({ global: global({ validUntil: until }) }).source).toBe("AFFILIATE_GLOBAL");
    expect(resolve({ global: global({ validUntil: now }) })).toEqual(NONE);
  });

  it("ignores a version not eligible for the plan, size or purpose", () => {
    expect(resolve({ global: global({ eligiblePlans: ["TWO_STEP"] }) })).toEqual(NONE);
    expect(resolve({ global: global({ eligibleSizes: ["10000.00000000"] }) })).toEqual(NONE);
    expect(resolve({ global: global({ eligiblePurposes: ["RENEWAL"] }) })).toEqual(NONE);
    expect(
      resolve({
        purpose: "REACTIVATION",
        global: global({ eligiblePurposes: ["PURCHASE", "RENEWAL"] }),
      }),
    ).toEqual(NONE);
  });

  it("matches eligible sizes by value, not by text scale", () => {
    expect(
      resolve({ size: "50000", global: global({ eligibleSizes: ["50000.00000000"] }) }).source,
    ).toBe("AFFILIATE_GLOBAL");
    expect(resolve({ global: global({ eligibleSizes: ["50000"] }) }).source).toBe(
      "AFFILIATE_GLOBAL",
    );
  });
});

describe("amounts", () => {
  it("percentage = gross x pct / 100 half-up; net = gross - discount (deducted once)", () => {
    expect(resolve({ global: global({ value: "10" }) })).toEqual({
      source: "AFFILIATE_GLOBAL",
      versionId: "00000000-0000-4000-8000-0000000000a1",
      discount: "4.99900000",
      net: "44.99100000",
    });
  });

  it("fixed discount is the value once for the whole N-week gross", () => {
    expect(
      resolve({
        gross: "199.96000000",
        code: code({ discountType: "FIXED", value: "7.50" }),
      }),
    ).toEqual({
      source: "AFFILIATE_CODE",
      versionId: "00000000-0000-4000-8000-0000000000b1",
      discount: "7.50000000",
      net: "192.46000000",
    });
  });

  it("applies the USD cap to a percentage before anything is compared", () => {
    const result = resolve({
      gross: "479.96000000",
      global: global({ value: "50", capKind: "USD_MAX", capUsd: "20.00000000" }),
    });
    expect(result.discount).toBe("20.00000000");
    expect(result.net).toBe("459.96000000");
  });

  it("rounds a half boundary up", () => {
    expect(resolve({ gross: "0.00000025", global: global({ value: "2" }) }).discount).toBe(
      "0.00000001",
    );
  });
});

describe("higher actual USD discount wins (D9, V44)", () => {
  it("percentage vs fixed on the same gross: the larger USD amount wins either way", () => {
    // gross 49.99: 10% = 4.999; fixed 3 loses
    const pctWins = resolve({
      global: global({ value: "10" }),
      code: code({ discountType: "FIXED", value: "3" }),
    });
    expect(pctWins).toMatchObject({ source: "AFFILIATE_GLOBAL", discount: "4.99900000" });
    // fixed 6 beats 10%
    const fixedWins = resolve({
      global: global({ value: "10" }),
      code: code({ discountType: "FIXED", value: "6" }),
    });
    expect(fixedWins).toMatchObject({
      source: "AFFILIATE_CODE",
      discount: "6.00000000",
      net: "43.99000000",
    });
    // and with the roles swapped
    const swapped = resolve({
      global: global({ discountType: "FIXED", value: "6" }),
      code: code({ value: "10" }),
    });
    expect(swapped).toMatchObject({ source: "AFFILIATE_GLOBAL", discount: "6.00000000" });
  });

  it("the cap is applied before the comparison", () => {
    // 50% of 49.99 = 24.995, capped at 4: loses against fixed 5
    const result = resolve({
      global: global({ value: "50", capKind: "USD_MAX", capUsd: "4" }),
      code: code({ discountType: "FIXED", value: "5" }),
    });
    expect(result).toMatchObject({ source: "AFFILIATE_CODE", discount: "5.00000000" });
    // uncapped 50% wins against fixed 5
    expect(
      resolve({
        global: global({ value: "50" }),
        code: code({ discountType: "FIXED", value: "5" }),
      }).source,
    ).toBe("AFFILIATE_GLOBAL");
  });

  it("an equal USD amount chooses AFFILIATE_CODE (OI-6)", () => {
    // 10% of 49.99 = 4.999 vs fixed 4.999
    const equal = resolve({
      global: global({ value: "10" }),
      code: code({ discountType: "FIXED", value: "4.999" }),
    });
    expect(equal.source).toBe("AFFILIATE_CODE");
    expect(equal.versionId).toBe("00000000-0000-4000-8000-0000000000b1");
    const equalReversed = resolve({
      global: global({ discountType: "FIXED", value: "4.999" }),
      code: code({ value: "10" }),
    });
    expect(equalReversed.source).toBe("AFFILIATE_CODE");
  });

  it("never stacks: the result is exactly one version's discount, not the sum", () => {
    const result = resolve({
      global: global({ discountType: "FIXED", value: "5" }),
      code: code({ discountType: "FIXED", value: "5" }),
    });
    expect(result.discount).toBe("5.00000000");
    expect(result.net).toBe("44.99000000");
  });

  it("an ineligible or inactive candidate does not compete", () => {
    expect(
      resolve({
        global: global({ discountType: "FIXED", value: "9" }),
        code: code({ value: "10", status: "DISABLED" }),
      }),
    ).toMatchObject({ source: "AFFILIATE_GLOBAL", discount: "9.00000000" });
    expect(
      resolve({
        global: global({ value: "10", eligiblePlans: ["TWO_STEP"] }),
        code: code({ value: "1" }),
      }),
    ).toMatchObject({ source: "AFFILIATE_CODE", discount: "0.49990000" });
  });
});

describe("gate G1: an ACTIVE version that is not valid refuses (DISCOUNT_CONFIG_INVALID)", () => {
  const refuses = (input: Partial<ResolveAffiliateDiscountInput>) => {
    try {
      resolve(input);
    } catch (error) {
      expect(error).toBeInstanceOf(AffiliateDiscountConfigError);
      expect((error as AffiliateDiscountConfigError).code).toBe("DISCOUNT_CONFIG_INVALID");
      expect((error as Error).message).toMatch(/^DISCOUNT_CONFIG_INVALID/);
      return;
    }
    throw new Error("expected DISCOUNT_CONFIG_INVALID");
  };

  it.each(["NaN", "Infinity", "-Infinity", "abc", "", "1e2", "0", "0.00000000", "-1"])(
    "refuses value %j",
    (value) => {
      refuses({ global: global({ value }) });
      refuses({ code: code({ discountType: "FIXED", value }) });
    },
  );

  it("refuses a null value, type, cap kind, valid_from or eligibility arrays", () => {
    refuses({ global: global({ value: null }) });
    refuses({ global: global({ discountType: null }) });
    refuses({ global: global({ capKind: null }) });
    refuses({ global: global({ validFrom: null }) });
    refuses({ global: global({ eligiblePlans: null }) });
    refuses({ global: global({ eligibleSizes: null }) });
    refuses({ global: global({ eligiblePurposes: null }) });
    refuses({ global: global({ eligiblePlans: [] }) });
    refuses({ global: global({ eligibleSizes: [] }) });
    refuses({ global: global({ eligiblePurposes: [] }) });
  });

  it("refuses a percentage above 100 and the 100% that makes the net zero", () => {
    refuses({ global: global({ value: "100.00000001" }) });
    refuses({ global: global({ value: "100" }) }); // discount == gross
  });

  it("refuses a discount >= gross (fixed equal to or above the invoice)", () => {
    refuses({ global: global({ discountType: "FIXED", value: "49.99" }) });
    refuses({ code: code({ discountType: "FIXED", value: "50" }) });
    // one cent below is valid
    expect(resolve({ global: global({ discountType: "FIXED", value: "49.98999999" }) }).net).toBe(
      "0.00000001",
    );
  });

  it("a 100% percentage capped below the gross is valid", () => {
    expect(
      resolve({ global: global({ value: "100", capKind: "USD_MAX", capUsd: "10" }) }).net,
    ).toBe("39.99000000");
  });

  it("refuses an inconsistent cap and an unknown eligibility value", () => {
    refuses({ global: global({ capKind: "USD_MAX", capUsd: null }) });
    refuses({ global: global({ capKind: "USD_MAX", capUsd: "0" }) });
    refuses({ global: global({ capKind: "NONE", capUsd: "5" }) });
    refuses({
      global: global({ discountType: "FIXED", value: "5", capKind: "USD_MAX", capUsd: "5" }),
    });
    refuses({ global: global({ eligiblePlans: ["ONE_STEP", "THREE_STEP"] }) });
    refuses({ global: global({ eligibleSizes: ["10000.00000000", "7.5"] }) });
    refuses({ global: global({ eligiblePurposes: ["PURCHASE", "FUNDED_UNLOCK"] }) });
  });

  it("refuses a valid_until that is not after valid_from", () => {
    refuses({ global: global({ validUntil: new Date("2026-11-01T00:00:00.000Z") }) });
    refuses({ global: global({ validUntil: new Date("2026-10-01T00:00:00.000Z") }) });
  });

  it("refuses a version placed in the wrong slot", () => {
    refuses({ global: code() });
    refuses({ code: global() });
  });

  it("refuses a computed discount of zero", () => {
    refuses({ gross: "0.00000001", global: global({ value: "10" }) });
  });

  it("never falls back to another promotion when one ACTIVE version is invalid", () => {
    refuses({
      global: global({ discountType: "FIXED", value: "5" }),
      code: code({ value: "NaN" }),
    });
    refuses({
      global: global({ value: "NaN" }),
      code: code({ discountType: "FIXED", value: "5" }),
    });
  });

  it("an invalid version for another plan still refuses (shape errors are not hidden by eligibility)", () => {
    refuses({ global: global({ value: "NaN", eligiblePlans: ["TWO_STEP"] }) });
  });

  it("refuses an invalid instant", () => {
    refuses({ now: new Date(Number.NaN) });
  });
});

describe("results", () => {
  it("are frozen and use 8 dp strings", () => {
    const result = resolve({ global: global() });
    expect(Object.isFrozen(result)).toBe(true);
    expect(result.discount).toMatch(/^\d+\.\d{8}$/);
    expect(result.net).toMatch(/^\d+\.\d{8}$/);
    expect(Object.isFrozen(resolve())).toBe(true);
  });

  it("NONE keeps the gross as the net, normalized to 8 dp", () => {
    expect(resolve({ gross: "49.99" })).toEqual(NONE);
  });
});
