import { describe, expect, it } from "vitest";
import {
  PROP_VENTURAS_ACCOUNT_SIZES,
  PROP_VENTURAS_MODELS,
  propVenturasPrice,
  weeklyProduct,
  validatePropVenturasCatalogue,
} from "./index.js";
describe("one-step catalog", () => {
  it("offers one model and exactly one 12% evaluation", () => {
    expect(() => validatePropVenturasCatalogue()).not.toThrow();
    expect(PROP_VENTURAS_MODELS).toHaveLength(1);
    expect(PROP_VENTURAS_MODELS[0]).toMatchObject({
      modelId: "PROP_VENTURAS_ONE_STEP",
      challengeType: "ONE_STEP",
      ruleVersion: 3,
      durationDays: null,
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
      consistencyPercent: "35.00000000",
    });
    expect(PROP_VENTURAS_MODELS[0]?.phases).toHaveLength(1);
    expect(PROP_VENTURAS_MODELS[0]?.phases[0]?.profitTargetPercent).toBe("12.00000000");
  });
  it("offers exactly five weekly prices", () => {
    expect(PROP_VENTURAS_ACCOUNT_SIZES).toEqual([
      "10000.00000000",
      "25000.00000000",
      "50000.00000000",
      "100000.00000000",
      "200000.00000000",
    ]);
    expect(PROP_VENTURAS_ACCOUNT_SIZES.map(propVenturasPrice)).toEqual([
      "9.00000000",
      "19.00000000",
      "29.00000000",
      "49.00000000",
      "99.00000000",
    ]);
  });
  it("rejects 5K and obsolete models and fixes every unlock at 3x", () => {
    expect(() => weeklyProduct("5000")).toThrow("WEEKLY_PRODUCT_NOT_SALEABLE");
    expect(() => weeklyProduct("10000", "PROP_VENTURAS_UNSUPPORTED")).toThrow();
    expect(PROP_VENTURAS_ACCOUNT_SIZES.map((size) => weeklyProduct(size).unlockFee)).toEqual([
      "27.00000000",
      "57.00000000",
      "87.00000000",
      "147.00000000",
      "297.00000000",
    ]);
  });
});
