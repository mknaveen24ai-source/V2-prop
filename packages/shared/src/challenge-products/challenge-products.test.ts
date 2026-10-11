import { describe, expect, it } from "vitest";
import {
  PIPZORA_ACCOUNT_SIZES,
  PIPZORA_MODELS,
  pipzoraPrice,
  validatePipzoraCatalogue,
} from "./index.js";
describe("one-step catalog", () => {
  it("offers one model and exactly one 12% evaluation", () => {
    expect(() => validatePipzoraCatalogue()).not.toThrow();
    expect(PIPZORA_MODELS).toHaveLength(1);
    expect(PIPZORA_MODELS[0]).toMatchObject({
      modelId: "PIPZORA_ONE_STEP",
      challengeType: "ONE_STEP",
      ruleVersion: 2,
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
      consistencyPercent: "35.00000000",
    });
    expect(PIPZORA_MODELS[0]?.phases).toHaveLength(1);
    expect(PIPZORA_MODELS[0]?.phases[0]?.profitTargetPercent).toBe("12.00000000");
  });
  it("offers exactly six prices", () => {
    expect(PIPZORA_ACCOUNT_SIZES).toEqual([
      "5000.00000000",
      "10000.00000000",
      "25000.00000000",
      "50000.00000000",
      "100000.00000000",
      "200000.00000000",
    ]);
    expect(PIPZORA_ACCOUNT_SIZES.map(pipzoraPrice)).toEqual([
      "10.00000000",
      "20.00000000",
      "50.00000000",
      "100.00000000",
      "200.00000000",
      "400.00000000",
    ]);
  });
});
