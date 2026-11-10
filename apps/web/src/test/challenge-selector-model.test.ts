import { describe, expect, it } from "vitest";
import { buildSelectorModel } from "../components/marketing/challenge-selector-model";
import type { ChallengeProduct } from "../lib/public-api";

function makeProduct(overrides: Partial<ChallengeProduct> = {}): ChallengeProduct {
  return {
    id: "product-1",
    model: "ONE_STEP",
    billingFrequency: "WEEKLY",
    modelId: "model-a",
    modelName: "Model A",
    modelNumber: 1,
    productVersion: 1,
    accountSize: "10000.00000000",
    basePrice: "9.00000000",
    currency: "USD",
    dailyLossPercent: "2.00000000",
    maxDrawdownPercent: "4.00000000",
    consistencyPercent: null,
    phaseDurationDays: null,
    journeyMinimumTradingDays: undefined,
    qualification: undefined,
    permissions: undefined,
    news: undefined,
    phases: [
      {
        phase: 1,
        profitTargetPercent: "8.00000000",
        minimumTradingDays: undefined,
        requiredProfitableDays: undefined,
        requiredGreenDays: undefined,
        qualifyingDayPercent: undefined,
        requiredProfitableWeeks: undefined,
        qualifyingWeekPercent: undefined,
      },
    ],
    inventory: {
      mode: "UNLIMITED",
      availableQuantity: null,
      lowStock: false,
      soldOut: false,
      reservationDurationMinutes: 10,
    },
    active: true,
    ...overrides,
  };
}

const soldOut: ChallengeProduct["inventory"] = {
  mode: "LIMITED",
  availableQuantity: 0,
  lowStock: false,
  soldOut: true,
  reservationDurationMinutes: 10,
};

describe("buildSelectorModel", () => {
  it("offers the newest purchasable version of each size", () => {
    const model = buildSelectorModel([
      makeProduct({ id: "old", productVersion: 1 }),
      makeProduct({ id: "new", productVersion: 2 }),
    ]);

    expect(model.hasUnavailable).toBe(false);
    expect(model.tiers["model-a"]).toEqual([
      { accountSize: "10000", displaySize: "$10,000", weeklyFee: "9.00000000" },
    ]);
    expect(model.products.get("model-a:10000")?.id).toBe("new");
  });

  it("does not fall back to a superseded version when the newest is sold out", () => {
    const model = buildSelectorModel([
      makeProduct({ id: "old", productVersion: 1 }),
      makeProduct({ id: "new", productVersion: 2, inventory: soldOut }),
      makeProduct({ id: "other", productVersion: 1, accountSize: "25000.00000000" }),
    ]);

    expect(model.hasUnavailable).toBe(true);
    expect(model.tiers["model-a"]?.map((tier) => tier.accountSize)).toEqual(["25000"]);
    expect(model.products.has("model-a:10000")).toBe(false);
    expect(model.products.get("model-a:25000")?.id).toBe("other");
  });

  it("drops a plan whose every size is unavailable", () => {
    const model = buildSelectorModel([makeProduct({ inventory: soldOut })]);

    expect(model.plans).toEqual([]);
    expect(model.hasUnavailable).toBe(true);
  });

  it("treats equal percentages with different trailing zeros as uniform", () => {
    const model = buildSelectorModel([
      makeProduct({ id: "a", dailyLossPercent: "2.0" }),
      makeProduct({ id: "b", accountSize: "25000", dailyLossPercent: "2.00" }),
    ]);

    expect(model.rules).toContainEqual({ label: "Daily loss", value: "2%" });
    expect(model.plans[0]?.target).toBe("8%");
  });

  it("orders plans by model number", () => {
    const model = buildSelectorModel([
      makeProduct({ modelId: "model-b", modelNumber: 2 }),
      makeProduct({ modelId: "model-a", modelNumber: 1 }),
    ]);

    expect(model.plans.map((plan) => plan.id)).toEqual(["model-a", "model-b"]);
  });
});
