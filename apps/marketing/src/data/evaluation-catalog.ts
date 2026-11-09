import weeklyProducts from "./weekly-products.json";
/**
 * Public display fixtures only. No eligibility, pricing or risk calculations.
 * Prices are generated into weekly-products.json from the approved evaluation price table in
 * packages/shared/src/challenge-products/rolling-prices.ts by scripts/weekly-catalog.mjs.
 * The rule version is the published rule version in packages/shared/src/challenge-products/index.ts.
 * Repository configuration is not evidence of public deployment or availability.
 */
export const evaluationCatalog = {
  ruleVersion: 4,
  availability: "Pre-launch — not publicly available",
  plans: [
    {
      id: "ONE_STEP",
      name: "One-Step",
      target: "12%",
      phases: "One phase",
      summary: "One phase with a 12% profit target.",
    },
    {
      id: "TWO_STEP",
      name: "Two-Step",
      target: "6% + 6%",
      phases: "Two phases",
      summary: "Two phases, each with a 6% profit target.",
    },
  ],
  rules: [
    {
      label: "Profit target",
      value: "12% or 6% + 6%",
      description: "One-Step: one phase of 12%. Two-Step: two phases of 6% each.",
      headline: true,
      card: false,
    },
    {
      label: "Daily drawdown",
      value: "2%",
      description: "Referenced to verified end-of-day equity at 00:00 UTC",
      headline: true,
      card: true,
    },
    {
      label: "Maximum drawdown",
      value: "4% trailing",
      description: "No trailing lock",
      headline: true,
      card: true,
    },
    {
      label: "Consistency",
      value: "35%",
      description: "Inclusive completion gate",
      headline: true,
      card: true,
    },
    {
      label: "Subscription",
      value: "168-hour weeks",
      description: "1 to 4 per purchase, any day",
      headline: false,
      card: true,
    },
    {
      label: "Inactivity",
      value: "240 hours",
      description: "Closes after 240 hours without a qualifying order or trade",
      headline: false,
      card: false,
    },
    {
      label: "Duration",
      value: "Continuous while subscribed and active",
      description:
        "Trading stops when a subscription expires. An account unpaid for 240 hours after expiry, or inactive for 240 hours, closes.",
      headline: false,
      card: false,
    },
  ],
  tiers: weeklyProducts,
} as const;
