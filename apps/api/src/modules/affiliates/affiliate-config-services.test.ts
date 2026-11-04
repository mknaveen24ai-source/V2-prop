import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import {
  AffiliateCategoryPolicyService,
  previewCategoryPolicy,
  validateAllocationShape,
  type CategoryPolicyVersion,
} from "./affiliate-category-policy-service.js";
import { AffiliateDiscountService, missingDiscountFields } from "./affiliate-discount-service.js";
import type { AffiliateDiscountVersion } from "./affiliate-discount-policy.js";
import { AffiliateOverrideService, validateOverrideRate } from "./affiliate-override-service.js";
import { AffiliateWithdrawalService, WITHDRAWAL_MINIMUM } from "./affiliate-withdrawal-service.js";
import { SubscriptionPriceService } from "../billing/subscription-price-service.js";

/** A database whose every use fails: proves that input validation refuses before any statement. */
const noDatabase = {
  query: () => Promise.reject(new Error("DATABASE_MUST_NOT_BE_USED")),
  get pool(): never {
    throw new Error("DATABASE_MUST_NOT_BE_USED");
  },
} as unknown as DatabaseClient;
const admin = { adminId: "admin-1", auditEventId: "audit-1" };

describe("override rate validation (D8: 0 to 100 inclusive, 8 dp)", () => {
  it("accepts the inclusive bounds and normalizes to 8 dp", () => {
    expect(validateOverrideRate("0")).toBe("0.00000000");
    expect(validateOverrideRate("100")).toBe("100.00000000");
    expect(validateOverrideRate("12.5")).toBe("12.50000000");
    expect(validateOverrideRate("0.00000001")).toBe("0.00000001");
    expect(validateOverrideRate("99.99999999")).toBe("99.99999999");
  });
  it("refuses outside the range, with more precision, or malformed", () => {
    for (const bad of [
      "100.00000001",
      "-0.00000001",
      "-1",
      "101",
      "0.123456789",
      "",
      "abc",
      "NaN",
      "Infinity",
      "1e2",
      " 5",
    ])
      expect(() => validateOverrideRate(bad), bad).toThrow(/OVERRIDE_RATE_INVALID/);
  });
  it("the service refuses before any statement", async () => {
    const service = new AffiliateOverrideService(noDatabase);
    await expect(
      service.set(admin, {
        affiliateCodeId: "c",
        ratePct: "100.00000001",
        reason: "valid reason",
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({ code: "OVERRIDE_RATE_INVALID" });
    await expect(
      service.set(admin, { affiliateCodeId: "c", ratePct: "5", reason: "x", expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: "OVERRIDE_REASON_INVALID" });
  });
});

describe("D18 allocation shape and preview", () => {
  it("accepts keys >= 2 with parts that sum, and refuses everything else", () => {
    expect(() =>
      validateAllocationShape({
        "2": [
          { category: "FIRST_PURCHASE", weeks: 1 },
          { category: "ORDINARY_RENEWAL", weeks: 1 },
        ],
      }),
    ).not.toThrow();
    expect(() => validateAllocationShape({})).not.toThrow();
    for (const bad of [
      null,
      [],
      "x",
      { "1": [{ category: "FIRST_PURCHASE", weeks: 1 }] },
      { "02": [] },
      { "2": [{ category: "FIRST_PURCHASE", weeks: 1 }] },
    ])
      expect(() => validateAllocationShape(bad)).toThrow(/CATEGORY_POLICY_INPUT_INVALID/);
  });
  it("preview lists every closed gate of an empty version", () => {
    const empty = {
      multiweekFirstPurchaseAllocation: null,
      firstFundedActivationCategory: null,
      reactivationCountsTowardRenewals: null,
    } as unknown as CategoryPolicyVersion;
    expect(previewCategoryPolicy(empty).closedGates).toEqual([
      "G2:2w",
      "G2:3w",
      "G2:4w",
      "G3",
      "G4",
    ]);
    const full = {
      multiweekFirstPurchaseAllocation: {
        "2": [{ category: "FIRST_PURCHASE", weeks: 2 }],
        "3": [{ category: "FIRST_PURCHASE", weeks: 3 }],
        "4": [{ category: "FIRST_PURCHASE", weeks: 4 }],
      },
      firstFundedActivationCategory: "FIRST_PURCHASE",
      reactivationCountsTowardRenewals: false,
    } as unknown as CategoryPolicyVersion;
    expect(previewCategoryPolicy(full).closedGates).toEqual([]);
  });
  it("the service refuses a bad draft before any statement", async () => {
    const service = new AffiliateCategoryPolicyService(noDatabase);
    await expect(
      service.createDraft(
        { adminId: "a" },
        {
          values: { firstFundedActivationCategory: "NOPE" as never },
          reason: "valid reason",
          expectedLatestVersion: 0,
        },
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_INPUT_INVALID" });
    await expect(
      service.createDraft({ adminId: "a" }, { values: {}, reason: "x", expectedLatestVersion: 0 }),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_INPUT_INVALID" });
  });
});

describe("D10 draft completeness (nothing is defaulted)", () => {
  const complete: AffiliateDiscountVersion = {
    id: "v",
    scope: "CODE",
    status: "DRAFT",
    discountType: "PERCENTAGE",
    value: "10.00000000",
    capKind: "NONE",
    capUsd: null,
    validFrom: new Date("2026-01-01T00:00:00Z"),
    validUntil: null,
    eligiblePlans: ["ONE_STEP"],
    eligibleSizes: ["10000.00000000"],
    eligiblePurposes: ["PURCHASE"],
  };
  it("reports no missing field for a complete draft", () => {
    expect(missingDiscountFields(complete)).toEqual([]);
  });
  it("names exactly the missing fields", () => {
    expect(missingDiscountFields({ ...complete, discountType: null })).toEqual(["discountType"]);
    expect(missingDiscountFields({ ...complete, value: null, capKind: null })).toEqual([
      "value",
      "capKind",
    ]);
    expect(missingDiscountFields({ ...complete, capKind: "USD_MAX" })).toEqual(["capUsd"]);
    expect(missingDiscountFields({ ...complete, validFrom: null })).toEqual(["validFrom"]);
    expect(
      missingDiscountFields({
        ...complete,
        eligiblePlans: [],
        eligibleSizes: null,
        eligiblePurposes: [],
      }),
    ).toEqual(["eligiblePlans", "eligibleSizes", "eligiblePurposes"]);
  });
  it("the service refuses malformed draft fields and scope mismatches before any statement", async () => {
    const service = new AffiliateDiscountService(noDatabase);
    const draft = (
      scope: "GLOBAL" | "CODE",
      code: string | null,
      fields: Parameters<AffiliateDiscountService["createDraft"]>[1]["fields"],
    ) =>
      service.createDraft(
        { adminId: "a" },
        { scope, affiliateCodeId: code, fields, reason: "valid reason", expectedLatestVersion: 0 },
      );
    await expect(draft("GLOBAL", "code", {})).rejects.toMatchObject({
      code: "DISCOUNT_INPUT_INVALID",
    });
    await expect(draft("CODE", null, {})).rejects.toMatchObject({ code: "DISCOUNT_INPUT_INVALID" });
    await expect(draft("GLOBAL", null, { value: "NaN" })).rejects.toMatchObject({
      code: "DISCOUNT_INPUT_INVALID",
    });
    await expect(draft("GLOBAL", null, { value: "1.123456789" })).rejects.toMatchObject({
      code: "DISCOUNT_INPUT_INVALID",
    });
    await expect(draft("GLOBAL", null, { eligiblePlans: ["THREE_STEP"] })).rejects.toMatchObject({
      code: "DISCOUNT_INPUT_INVALID",
    });
    await expect(draft("GLOBAL", null, { eligibleSizes: ["12345"] })).rejects.toMatchObject({
      code: "DISCOUNT_INPUT_INVALID",
    });
    await expect(draft("GLOBAL", null, { eligiblePurposes: [] })).rejects.toMatchObject({
      code: "DISCOUNT_INPUT_INVALID",
    });
    await expect(draft("GLOBAL", null, { discountType: "BOGO" as never })).rejects.toMatchObject({
      code: "DISCOUNT_INPUT_INVALID",
    });
  });
});

describe("withdrawal input validation and the no-funds rule", () => {
  const protection = {
    keyring: {
      current: { id: "k1", keyBase64: Buffer.alloc(32, 7).toString("base64") },
      previous: [],
    },
  };
  const service = new AffiliateWithdrawalService(noDatabase, protection);
  const destination = {
    asset: "USDT" as const,
    network: "TRC20",
    wallet: "TXunitTestWallet0000000000000001",
    confirmWallet: "TXunitTestWallet0000000000000001",
  };

  it("the minimum is exactly 100.00000000 and anything below is refused before any statement", async () => {
    expect(WITHDRAWAL_MINIMUM).toBe("100.00000000");
    for (const amount of ["99.99999999", "0", "-100", "99"])
      await expect(
        service.request("u", { amount, destination, idempotencyKey: "key-0000001" }),
        amount,
      ).rejects.toMatchObject({ code: "WITHDRAWAL_BELOW_MINIMUM" });
    for (const amount of ["abc", "", "100.000000001", "1e3", "NaN"])
      await expect(
        service.request("u", { amount, destination, idempotencyKey: "key-0000001" }),
        amount,
      ).rejects.toMatchObject({ code: "WITHDRAWAL_AMOUNT_INVALID" });
    await expect(
      service.request("u", { amount: "100", destination, idempotencyKey: "" }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_KEY_INVALID" });
  });
  it("a mismatching wallet confirmation and an unsupported rail are refused before any statement", async () => {
    await expect(
      service.request("u", {
        amount: "100",
        destination: { ...destination, confirmWallet: "TXother00000000000000000000000002" },
        idempotencyKey: "key-0000001",
      }),
    ).rejects.toThrow();
    await expect(
      service.request("u", {
        amount: "100",
        destination: { ...destination, asset: "BTC" },
        idempotencyKey: "key-0000001",
      }),
    ).rejects.toThrow(/PAYOUT_NETWORK_UNSUPPORTED/);
  });
  it("decision and evidence inputs are validated before any statement", async () => {
    await expect(
      service.decide("a", "w", { action: "APPROVE", reason: "no", expectedVersion: 0 }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_REASON_INVALID" });
    await expect(
      service.recordAttempt("a", "w", {
        outcome: "CONFIRMED",
        providerReference: "ab",
        evidenceFingerprint: "xyz",
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_EVIDENCE_INVALID" });
    await expect(
      service.recordAttempt("a", "w", {
        outcome: "CONFIRMED",
        evidenceFingerprint: "a".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_EVIDENCE_INVALID" });
    await expect(
      service.recordAttempt("a", "w", {
        outcome: "BOGUS" as never,
        evidenceFingerprint: "a".repeat(64),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_EVIDENCE_INVALID" });
  });
});

describe("price publication input validation", () => {
  const service = new SubscriptionPriceService(noDatabase);
  const publish = (
    overrides: Partial<Parameters<SubscriptionPriceService["publish"]>[1]> = {},
    adminId = "admin",
  ) =>
    service.publish(adminId, {
      plan: "ONE_STEP",
      size: "10000",
      unitPrice: "15",
      reason: "valid reason",
      expectedVersion: 1,
      ...overrides,
    });
  it("refuses non-finite, non-positive, over-precise prices and unknown plans or sizes before any statement", async () => {
    for (const unitPrice of ["0", "-1", "NaN", "Infinity", "1.123456789", "abc", ""])
      await expect(publish({ unitPrice }), unitPrice).rejects.toMatchObject({
        code: "PRICE_INPUT_INVALID",
      });
    await expect(publish({ plan: "THREE_STEP" })).rejects.toMatchObject({
      code: "PRICE_INPUT_INVALID",
    });
    await expect(publish({ size: "12345" })).rejects.toMatchObject({ code: "PRICE_INPUT_INVALID" });
    await expect(publish({ reason: "no" })).rejects.toMatchObject({ code: "PRICE_INPUT_INVALID" });
    await expect(publish({}, "")).rejects.toMatchObject({
      code: "PRICE_PUBLICATION_ADMIN_REQUIRED",
    });
  });
});

describe("static guards (no external call, no float money)", () => {
  const files = [
    "affiliates/affiliate-attribution-service.ts",
    "affiliates/affiliate-commission-service.ts",
    "affiliates/affiliate-override-service.ts",
    "affiliates/affiliate-category-policy-service.ts",
    "affiliates/affiliate-discount-service.ts",
    "affiliates/affiliate-pricing-service.ts",
    "affiliates/affiliate-withdrawal-service.ts",
    "billing/subscription-price-service.ts",
  ];
  const source = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  it("no service imports a provider, HTTP client, Redis or a funds-sending module", () => {
    for (const file of files) {
      const text = source(file);
      expect(text, file).not.toMatch(
        /@propfirm\/providers|node:https?|ioredis|from "redis"|axios|\bfetch\(/,
      );
      expect(text, file).not.toMatch(/payout-provider|sendFunds|transferFunds|broadcast/i);
    }
  });
  it("no service does floating point money arithmetic", () => {
    for (const file of files) {
      const text = source(file);
      expect(text, file).not.toMatch(
        /parseFloat\(|Number\([^)]*(amount|price|rate|basis|commission)/i,
      );
    }
  });
});
