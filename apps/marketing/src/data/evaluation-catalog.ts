import weeklyProducts from "./weekly-products.json";
/**
 * Public display fixtures only. No eligibility, pricing or risk calculations.
 * Reviewed at e75ff64 against docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md,
 * docs/P0-004B-AUTO-QUALIFICATION.md and migrations 0031 / 0032.
 * New sales use One-Step v2; purchased v1 and historical models keep their rules.
 * Repository configuration is not evidence of public deployment or availability.
 */
export const evaluationCatalog = {
  model: "PIPZORA_ONE_STEP",
  ruleVersion: 2,
  availability: "Pre-launch — not publicly available",
  rules: [
    { label: "Profit target", value: "12%", description: "Evaluation objective" },
    { label: "Daily drawdown", value: "2%", description: "Closed-balance daily reference" },
    { label: "Maximum drawdown", value: "4% trailing", description: "No trailing lock" },
    { label: "Consistency", value: "35%", description: "Inclusive completion gate" },
  ],
  tiers: weeklyProducts,
} as const;
