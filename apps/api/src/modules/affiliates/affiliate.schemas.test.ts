import { describe, expect, it } from "vitest";
import {
  IDEMPOTENCY_KEY_PATTERN,
  activationSchema,
  categoryPolicyDraftSchema,
  commissionSettingsSchema,
  discountDraftSchema,
  discountFieldsSchema,
  ownWithdrawalSchema,
  pricingPreviewQuerySchema,
  withdrawalAttemptSchema,
  withdrawalDecisionSchema,
} from "./affiliate.schemas.js";

const reason = "valid reason";

describe("affiliate request schemas", () => {
  it("accepts a commission setting, a disable (null) and leaves rate range checks to the service", () => {
    expect(
      commissionSettingsSchema.safeParse({ ratePct: "12.5", reason, expectedVersion: 0 }).success,
    ).toBe(true);
    expect(
      commissionSettingsSchema.safeParse({ ratePct: null, reason, expectedVersion: 3 }).success,
    ).toBe(true);
    // Out-of-range values reach the service so the stable OVERRIDE_RATE_INVALID code is returned.
    for (const ratePct of ["100.00000001", "-0.00000001"])
      expect(
        commissionSettingsSchema.safeParse({ ratePct, reason, expectedVersion: 0 }).success,
      ).toBe(true);
    for (const bad of [
      { ratePct: "1e2", reason, expectedVersion: 0 },
      { ratePct: "10", reason: "no", expectedVersion: 0 },
      { ratePct: "10", reason, expectedVersion: -1 },
      { ratePct: "10", reason, expectedVersion: 1.5 },
      { ratePct: "10", reason, expectedVersion: "1" },
      { ratePct: "10", reason, expectedVersion: 0, extra: true },
      { reason, expectedVersion: 0 },
    ])
      expect(commissionSettingsSchema.safeParse(bad).success).toBe(false);
  });

  it("gives discount configuration no defaults: an empty field set stays empty", () => {
    const parsed = discountFieldsSchema.parse({});
    expect(parsed).toEqual({});
    const partial = discountDraftSchema.parse({
      fields: { discountType: "FIXED" },
      reason,
      expectedLatestVersion: 0,
    });
    expect(partial.fields).toEqual({ discountType: "FIXED" });
  });

  it("converts dates, refuses negatives, unknown enums and extra keys in discount fields", () => {
    const parsed = discountFieldsSchema.parse({ validFrom: "2026-01-01T00:00:00.000Z" });
    expect(parsed.validFrom).toBeInstanceOf(Date);
    for (const bad of [
      { value: "-5" },
      { capUsd: "-1" },
      { discountType: "BOGO" },
      { eligiblePlans: ["THREE_STEP"] },
      { eligibleSizes: ["10k"] },
      { eligiblePurposes: ["FUNDED_UNLOCK"] },
      { validFrom: "yesterday" },
      { unknown: 1 },
    ])
      expect(discountFieldsSchema.safeParse(bad).success).toBe(false);
  });

  it("requires an explicit activation baseline and reason", () => {
    expect(activationSchema.safeParse({ reason, expectedActiveVersion: null }).success).toBe(true);
    expect(activationSchema.safeParse({ reason, expectedActiveVersion: 2 }).success).toBe(true);
    expect(activationSchema.safeParse({ reason }).success).toBe(false);
  });

  it("accepts a category policy with every value unset and refuses malformed allocation", () => {
    expect(
      categoryPolicyDraftSchema.safeParse({ values: {}, reason, expectedLatestVersion: 0 }).success,
    ).toBe(true);
    const allocation = {
      "2": [
        { category: "FIRST_PURCHASE", weeks: 1 },
        { category: "ORDINARY_RENEWAL", weeks: 1 },
      ],
    };
    expect(
      categoryPolicyDraftSchema.safeParse({
        values: { multiweekFirstPurchaseAllocation: allocation },
        reason,
        expectedLatestVersion: 0,
      }).success,
    ).toBe(true);
    expect(
      categoryPolicyDraftSchema.safeParse({
        values: {
          multiweekFirstPurchaseAllocation: { "2": [{ category: "REACTIVATION", weeks: 1 }] },
        },
        reason,
        expectedLatestVersion: 0,
      }).success,
    ).toBe(false);
  });

  it("validates withdrawal decisions, evidence fingerprints and own requests", () => {
    expect(
      withdrawalDecisionSchema.safeParse({ action: "APPROVE", reason, expectedVersion: 0 }).success,
    ).toBe(true);
    expect(
      withdrawalDecisionSchema.safeParse({ action: "PAY", reason, expectedVersion: 0 }).success,
    ).toBe(false);
    expect(
      withdrawalAttemptSchema.safeParse({
        outcome: "CONFIRMED",
        evidenceFingerprint: "a".repeat(64),
      }).success,
    ).toBe(true);
    expect(
      withdrawalAttemptSchema.safeParse({
        outcome: "CONFIRMED",
        evidenceFingerprint: "A".repeat(64),
      }).success,
    ).toBe(false);
    const destination = {
      asset: "USDT",
      network: "TRC20",
      wallet: "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top",
      confirmWallet: "TJEh7TX8sNj5uq4hXKyYdTrnGmeeG48top",
    };
    expect(
      ownWithdrawalSchema.safeParse({ amount: "100.00000000", password: "pw", destination })
        .success,
    ).toBe(true);
    const bad = ownWithdrawalSchema.safeParse({
      amount: "100.00000000",
      password: "pw",
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "aaaaaaaa",
        confirmWallet: "aaaaaaaa",
      },
    });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues.map((i) => i.path.join("."))).toEqual(["destination.wallet"]);
    }
    // P-09G: a token contract or burn address is refused at the schema, like a malformed wallet.
    for (const [network, wallet] of [
      ["TRC20", "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t"],
      ["BEP20", "0x000000000000000000000000000000000000dEaD"],
    ] as const) {
      const refused = ownWithdrawalSchema.safeParse({
        amount: "100.00000000",
        password: "pw",
        destination: { asset: "USDT", network, wallet, confirmWallet: wallet },
      });
      expect(refused.success).toBe(false);
      if (!refused.success)
        expect(refused.error.issues.map((i) => i.path.join("."))).toEqual(["destination.wallet"]);
    }
    for (const amount of ["100", "100.0", "0100.00000000", "-1.00000000", "100.000000001"])
      expect(ownWithdrawalSchema.safeParse({ amount, password: "pw", destination }).success).toBe(
        false,
      );
    // No owner or affiliate id can be supplied by the client.
    expect(
      ownWithdrawalSchema.safeParse({
        amount: "100.00000000",
        password: "pw",
        destination,
        affiliateId: "x",
      }).success,
    ).toBe(false);
  });

  it("validates the pricing preview query and the idempotency key alphabet", () => {
    expect(
      pricingPreviewQuerySchema.safeParse({
        plan: "ONE_STEP",
        size: "10000",
        weeks: "3",
        purpose: "RENEWAL",
      }).success,
    ).toBe(true);
    expect(
      pricingPreviewQuerySchema.safeParse({
        plan: "ONE_STEP",
        size: "10000",
        weeks: "0",
        purpose: "RENEWAL",
      }).success,
    ).toBe(false);
    expect(IDEMPOTENCY_KEY_PATTERN.test("a-b_c.d:1")).toBe(true);
    expect(IDEMPOTENCY_KEY_PATTERN.test("has space")).toBe(false);
    expect(IDEMPOTENCY_KEY_PATTERN.test("x".repeat(129))).toBe(false);
  });
});
