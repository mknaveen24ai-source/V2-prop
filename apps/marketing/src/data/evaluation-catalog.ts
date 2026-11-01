import weeklyProducts from "./weekly-products.json";
/**
 * Public display fixtures only. No eligibility, pricing or risk calculations.
 * Current duration display follows BR003 and evaluation-rules.md.
 * New sales use One-Step rule version 3; historical purchase evidence is retained.
 * Repository configuration is not evidence of public deployment or availability.
 */
export const evaluationCatalog = {
  model: "PROP_VENTURAS_ONE_STEP",
  ruleVersion: 3,
  availability: "Pre-launch — not publicly available",
  rules: [
    { label: "Profit target", value: "12%", description: "Evaluation objective" },
    { label: "Daily drawdown", value: "2%", description: "Closed-balance daily reference" },
    { label: "Maximum drawdown", value: "4% trailing", description: "No trailing lock" },
    { label: "Consistency", value: "35%", description: "Inclusive completion gate" },
    {
      label: "Evaluation Duration",
      value: "Unlimited",
      description:
        "No maximum time limit. Keep your weekly subscription active to continue trading.",
    },
  ],
  tiers: weeklyProducts,
} as const;
