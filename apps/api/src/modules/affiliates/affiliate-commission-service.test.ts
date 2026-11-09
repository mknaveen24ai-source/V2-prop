import { describe, expect, it } from "vitest";
import type { DatabaseTransaction } from "@propfirm/database";
import {
  AffiliateCommissionService,
  parseAllocationParts,
} from "./affiliate-commission-service.js";

/** A transaction that records every statement and answers from a queue of canned results. */
function recorder(answers: unknown[][] = []) {
  const statements: string[] = [];
  const tx = {
    query: (text: string) => {
      statements.push(text);
      const rows = answers.shift() ?? [];
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as DatabaseTransaction;
  return { tx, statements };
}

const attributed = { id: "period", affiliateId: "affiliate", affiliateCodeId: "code" };
const input = (
  overrides: Partial<Parameters<AffiliateCommissionService["captureAtIssuance"]>[1]>,
) => ({
  attribution: attributed,
  scope: "EVALUATION" as const,
  category: "ORDINARY_RENEWAL" as const,
  weeks: 1,
  now: new Date("2026-11-03T12:00:00Z"),
  ...overrides,
});

describe("parseAllocationParts (D18 allocation shape, OI-15)", () => {
  const entry = {
    "2": [
      { category: "FIRST_PURCHASE", weeks: 1 },
      { category: "ORDINARY_RENEWAL", weeks: 1 },
    ],
    "3": [{ category: "FIRST_PURCHASE", weeks: 3 }],
  };

  it("returns the parts of a complete entry whose weeks sum to the key", () => {
    expect(parseAllocationParts(entry, 2)).toEqual([
      { category: "FIRST_PURCHASE", weeks: 1 },
      { category: "ORDINARY_RENEWAL", weeks: 1 },
    ]);
    expect(parseAllocationParts(entry, 3)).toEqual([{ category: "FIRST_PURCHASE", weeks: 3 }]);
  });

  it("is null for everything else: no default is ever invented", () => {
    expect(parseAllocationParts(entry, 4)).toBeNull();
    expect(parseAllocationParts(null, 2)).toBeNull();
    expect(parseAllocationParts([], 2)).toBeNull();
    expect(parseAllocationParts("x", 2)).toBeNull();
    expect(parseAllocationParts({ "2": [] }, 2)).toBeNull();
    expect(parseAllocationParts({ "2": [{ category: "FIRST_PURCHASE", weeks: 1 }] }, 2)).toBeNull();
    expect(parseAllocationParts({ "2": [{ category: "REACTIVATION", weeks: 2 }] }, 2)).toBeNull();
    expect(
      parseAllocationParts({ "2": [{ category: "FIRST_PURCHASE", weeks: 2, x: 1 }] }, 2),
    ).toBeNull();
    expect(
      parseAllocationParts(
        {
          "2": [
            { category: "FIRST_PURCHASE", weeks: 0 },
            { category: "ORDINARY_RENEWAL", weeks: 2 },
          ],
        },
        2,
      ),
    ).toBeNull();
    expect(
      parseAllocationParts(
        {
          "2": [
            { category: "FIRST_PURCHASE", weeks: 1.5 },
            { category: "ORDINARY_RENEWAL", weeks: 0.5 },
          ],
        },
        2,
      ),
    ).toBeNull();
    expect(parseAllocationParts({ "2": "FIRST_PURCHASE" }, 2)).toBeNull();
    expect(parseAllocationParts({ "2": [null] }, 2)).toBeNull();
  });
});

describe("captureAtIssuance gates (G2, G3, G4, FD-3)", () => {
  const service = new AffiliateCommissionService();

  it("FD-3 blocks unattributed multiweek first purchases before any statement; renewals remain unchanged", async () => {
    const { tx, statements } = recorder();
    for (const category of [
      "FIRST_PURCHASE_MULTIWEEK",
      "REACTIVATION",
      "FIRST_PURCHASE",
      "ORDINARY_RENEWAL",
    ] as const) {
      const capture = service.captureAtIssuance(
        tx,
        input({ attribution: null, category, weeks: 3 }),
      );
      if (category === "FIRST_PURCHASE" || category === "FIRST_PURCHASE_MULTIWEEK") {
        await expect(capture).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
        continue;
      }
      await expect(capture).resolves.toEqual({
        overrideState: "NONE",
        overrideVersionId: null,
        overrideRate: null,
        categoryPolicyVersionId: null,
      });
    }
    expect(statements).toHaveLength(0);
  });

  it("G2: an attributed multiweek first purchase needs a complete allocation for exactly those weeks", async () => {
    const policy = (allocation: unknown) => ({
      id: "policy-1",
      multiweek_first_purchase_allocation: allocation,
      first_funded_activation_category: null,
      reactivation_counts_toward_renewals: null,
    });
    for (const category of ["FIRST_PURCHASE_MULTIWEEK", "FIRST_PURCHASE"] as const) {
      // no ACTIVE policy at all
      await expect(
        service.captureAtIssuance(recorder([[], []]).tx, input({ category, weeks: 2 })),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
      // ACTIVE policy without that allocation
      await expect(
        service.captureAtIssuance(recorder([[], [policy(null)]]).tx, input({ category, weeks: 2 })),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
      await expect(
        service.captureAtIssuance(
          recorder([[], [policy({ "3": [{ category: "FIRST_PURCHASE", weeks: 3 }] })]]).tx,
          input({ category, weeks: 2 }),
        ),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    }
    const ok = await service.captureAtIssuance(
      recorder([[], [policy({ "2": [{ category: "FIRST_PURCHASE", weeks: 2 }] })]]).tx,
      input({ category: "FIRST_PURCHASE_MULTIWEEK", weeks: 2 }),
    );
    expect(ok).toMatchObject({ overrideState: "NONE", categoryPolicyVersionId: "policy-1" });
    // A single-week evaluation first purchase is never gated.
    const single = recorder();
    await expect(
      service.captureAtIssuance(single.tx, input({ category: "FIRST_PURCHASE", weeks: 1 })),
    ).resolves.toMatchObject({ categoryPolicyVersionId: null });
    expect(single.statements).toHaveLength(0);
  });

  it("G3: an attributed reactivation needs reactivation_counts_toward_renewals (true or false) set", async () => {
    const policy = (flag: boolean | null) => ({
      id: "policy-2",
      multiweek_first_purchase_allocation: null,
      first_funded_activation_category: null,
      reactivation_counts_toward_renewals: flag,
    });
    await expect(
      service.captureAtIssuance(
        recorder([[], []]).tx,
        input({ category: "REACTIVATION", scope: "FUNDED" }),
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    await expect(
      service.captureAtIssuance(
        recorder([[], [policy(null)]]).tx,
        input({ category: "REACTIVATION", scope: "FUNDED" }),
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    for (const flag of [true, false]) {
      await expect(
        service.captureAtIssuance(
          recorder([[], [policy(flag)]]).tx,
          input({ category: "REACTIVATION", scope: "FUNDED" }),
        ),
      ).resolves.toMatchObject({
        categoryPolicyVersionId: "policy-2",
        overrideState: "NONE",
      });
    }
  });

  it("G4: an attributed first Funded activation needs first_funded_activation_category set", async () => {
    const policy = (category: string | null) => ({
      id: "policy-3",
      multiweek_first_purchase_allocation: null,
      first_funded_activation_category: category,
      reactivation_counts_toward_renewals: null,
    });
    await expect(
      service.captureAtIssuance(
        recorder([[], []]).tx,
        input({ category: "FIRST_PURCHASE", scope: "FUNDED" }),
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    await expect(
      service.captureAtIssuance(
        recorder([[], [policy(null)]]).tx,
        input({ category: "FIRST_PURCHASE", scope: "FUNDED" }),
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    await expect(
      service.captureAtIssuance(
        recorder([[], [policy("FIRST_PURCHASE")]]).tx,
        input({ category: "FIRST_PURCHASE", scope: "FUNDED" }),
      ),
    ).resolves.toMatchObject({ categoryPolicyVersionId: "policy-3" });
  });

  it("G4 (Phase 6): the first Funded activation flag gates whatever category the policy named", async () => {
    const policy = (category: string | null) => ({
      id: "policy-4",
      multiweek_first_purchase_allocation: null,
      first_funded_activation_category: category,
      reactivation_counts_toward_renewals: null,
    });
    // Unset (or no ACTIVE policy): refused for an attributed sale, whatever the category label is.
    await expect(
      service.captureAtIssuance(
        recorder([[], []]).tx,
        input({ category: "ORDINARY_RENEWAL", scope: "FUNDED", firstFundedActivation: true }),
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    await expect(
      service.captureAtIssuance(
        recorder([[], [policy(null)]]).tx,
        input({ category: "ORDINARY_RENEWAL", scope: "FUNDED", firstFundedActivation: true }),
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    // Set: the policy version is captured on the obligation even for an ORDINARY_RENEWAL label.
    await expect(
      service.captureAtIssuance(
        recorder([[], [policy("ORDINARY_RENEWAL")], [], []]).tx,
        input({ category: "ORDINARY_RENEWAL", scope: "FUNDED", firstFundedActivation: true }),
      ),
    ).resolves.toMatchObject({ categoryPolicyVersionId: "policy-4" });
    // An unattributed sale runs no statement at all (FD-3).
    const unattributed = recorder();
    await expect(
      service.captureAtIssuance(
        unattributed.tx,
        input({ attribution: null, scope: "FUNDED", firstFundedActivation: true }),
      ),
    ).resolves.toMatchObject({ categoryPolicyVersionId: null });
    expect(unattributed.statements).toHaveLength(0);
  });

  it("G4 (Phase 6): firstFundedActivationCategory reads the ACTIVE policy and never defaults", async () => {
    const policy = (category: string | null) => ({
      id: "policy-5",
      multiweek_first_purchase_allocation: null,
      first_funded_activation_category: category,
      reactivation_counts_toward_renewals: null,
    });
    await expect(service.firstFundedActivationCategory(recorder([[], []]).tx)).resolves.toBeNull();
    await expect(
      service.firstFundedActivationCategory(recorder([[], [policy(null)]]).tx),
    ).resolves.toBeNull();
    for (const category of ["FIRST_PURCHASE", "ORDINARY_RENEWAL", "REACTIVATION"] as const)
      await expect(
        service.firstFundedActivationCategory(recorder([[], [policy(category)]]).tx),
      ).resolves.toBe(category);
    await expect(
      service.firstFundedActivationCategory(
        recorder([[], [policy("FIRST_PURCHASE_MULTIWEEK")]]).tx,
      ),
    ).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
  });

  it("only an ordinary renewal captures an override, and only an active one", async () => {
    const row = (active: boolean, rate: string | null) => [
      { id: "override-1", active, rate_pct: rate },
    ];
    // lock code row, read override
    const applied = await service.captureAtIssuance(
      recorder([[], row(true, "12.50000000")]).tx,
      input({}),
    );
    expect(applied).toEqual({
      overrideState: "APPLIED",
      overrideVersionId: "override-1",
      overrideRate: "12.50000000",
      categoryPolicyVersionId: null,
    });
    expect(
      await service.captureAtIssuance(recorder([[], row(false, null)]).tx, input({})),
    ).toMatchObject({ overrideState: "NONE", overrideVersionId: null });
    expect(await service.captureAtIssuance(recorder([[], []]).tx, input({}))).toMatchObject({
      overrideState: "NONE",
    });
    const protectedCategory = recorder();
    expect(
      await service.captureAtIssuance(protectedCategory.tx, input({ category: "FIRST_PURCHASE" })),
    ).toMatchObject({ overrideState: "NONE" });
    expect(
      protectedCategory.statements.every(
        (statement) => !statement.includes("affiliate_commission_overrides"),
      ),
    ).toBe(true);
  });

  it("recognition refuses a legacy obligation and skips an unattributed one without writing", async () => {
    const base = {
      id: "o",
      purpose: "SUBSCRIPTION_RENEWAL",
      commission_basis: "10.00000000",
      purchased_weeks: 1,
      commission_category: "ORDINARY_RENEWAL",
      attribution_period_id: null,
      affiliate_code_id: null,
      override_state: "NONE",
      override_version_id: null,
      override_rate: null,
      category_policy_version_id: null,
    };
    const legacy = recorder([[{ ...base, purchased_weeks: null }]]);
    await expect(
      service.recognizeInTransaction(legacy.tx, {
        payment: { id: "p" },
        obligation: { id: "o" },
        now: new Date(),
        ledgerReceiptId: null,
      }),
    ).rejects.toMatchObject({ code: "COMMISSION_LEGACY_OBLIGATION" });
    const none = recorder([[base]]);
    await expect(
      service.recognizeInTransaction(none.tx, {
        payment: { id: "p" },
        obligation: { id: "o" },
        now: new Date(),
        ledgerReceiptId: null,
      }),
    ).resolves.toEqual({ skipped: "NO_ATTRIBUTION" });
    expect(none.statements).toHaveLength(1);
    const attributedRow = {
      ...base,
      attribution_period_id: "period",
      affiliate_code_id: "code",
      commission_basis: "0.00000000",
    };
    const period = {
      affiliate_id: "affiliate",
      affiliate_code_id: "code",
      affiliate_user_id: "user",
    };
    const zeroNet = recorder([[attributedRow], [period]]);
    await expect(
      service.recognizeInTransaction(zeroNet.tx, {
        payment: { id: "p" },
        obligation: { id: "o" },
        now: new Date(),
        ledgerReceiptId: null,
      }),
    ).rejects.toMatchObject({ code: "COMMISSION_BASIS_NOT_POSITIVE" });
    expect(zeroNet.statements.every((statement) => !/INSERT/.test(statement))).toBe(true);
    const mismatch = recorder([[attributedRow], [{ ...period, affiliate_code_id: "other" }]]);
    await expect(
      service.recognizeInTransaction(mismatch.tx, {
        payment: { id: "p" },
        obligation: { id: "o" },
        now: new Date(),
        ledgerReceiptId: null,
      }),
    ).rejects.toMatchObject({ code: "COMMISSION_ATTRIBUTION_MISMATCH" });
    const missing = recorder([[]]);
    await expect(
      service.recognizeInTransaction(missing.tx, {
        payment: { id: "p" },
        obligation: { id: "o" },
        now: new Date(),
        ledgerReceiptId: null,
      }),
    ).rejects.toMatchObject({ code: "COMMISSION_OBLIGATION_NOT_FOUND" });
  });
});
