import { describe, expect, it } from "vitest";
import {
  PIPZORA_ACCOUNT_SIZES,
  PIPZORA_MODELS,
  pipzoraPrice,
  validatePipzoraCatalogue,
} from "./index.js";

describe("canonical Pipzora challenge catalogue", () => {
  it("contains 24 unique models split 8/8/8", () => {
    expect(() => validatePipzoraCatalogue()).not.toThrow();
    expect(new Set(PIPZORA_MODELS.map((model) => model.modelId))).toHaveLength(24);
    expect(PIPZORA_MODELS.filter((model) => model.challengeType === "ONE_STEP")).toHaveLength(8);
    expect(PIPZORA_MODELS.filter((model) => model.challengeType === "TWO_STEP")).toHaveLength(8);
    expect(PIPZORA_MODELS.filter((model) => model.challengeType === "THREE_STEP")).toHaveLength(8);
  });

  it("offers only the canonical size prices", () => {
    expect(PIPZORA_ACCOUNT_SIZES).toEqual(["5000.00000000", "10000.00000000"]);
    expect(pipzoraPrice("5000.00000000")).toBe("10.00000000");
    expect(pipzoraPrice("10000.00000000")).toBe("15.00000000");
  });

  it("persists special and journey rules without structural-type inference", () => {
    const precision = PIPZORA_MODELS.find((model) => model.modelId === "PIPZORA_PRECISION");
    const axis = PIPZORA_MODELS.find((model) => model.modelId === "PIPZORA_AXIS");
    const horizon = PIPZORA_MODELS.find((model) => model.modelId === "PIPZORA_HORIZON");
    const odyssey = PIPZORA_MODELS.find((model) => model.modelId === "PIPZORA_ODYSSEY");
    expect(precision).toMatchObject({ specialRule: "PRECISION_SCORE", durationDays: null });
    expect(axis).toMatchObject({ specialRule: "AXIS_IDEA_RISK" });
    expect(horizon).toMatchObject({ journeyMinimumTradingDays: 15 });
    expect(odyssey).toMatchObject({ journeyMinimumTradingDays: 21 });
  });
});
