export const CONTACT_EMAIL = "founder@propventuras.com";
export const EARLY_ACCESS_URL = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Prop Venturas early access request")}&body=${encodeURIComponent("Hello Prop Venturas,\n\nI would like to hear about early access to the simulated trading platform.\n\nThank you.")}`;
export const SITE_ORIGIN = "https://propventuras.com";
/** Trader web app. The marketing site links out only; it never calls the app (CSP connect-src none). */
export const TRADER_APP_ORIGIN = "https://app.propventuras.com";
/** Sign-up route of the trader app; it takes no return or selection parameters. */
export const TRADER_REGISTER_URL = `${TRADER_APP_ORIGIN}/register`;
export const SOCIAL_IMAGE = `${SITE_ORIGIN}/images/og-prop-venturas.png`;
export const SOCIAL_IMAGE_ALT =
  "Prop Venturas — Simulated trading. Built around clarity. Pre-launch evaluations with virtual balances.";
export const WEBSITE_JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Prop Venturas",
  url: SITE_ORIGIN,
});
export const THEME_KEY = "prop-venturas-marketing-theme";

export const publicPages = [
  {
    path: "/",
    label: "Home",
    title: "Prop Venturas — Simulated Trading Evaluations Built Around Clarity",
    description:
      "Buy a One-Step or Two-Step simulated trading evaluation from Prop Venturas, with weekly pricing, published risk limits and trader analytics.",
  },
  {
    path: "/about",
    label: "About",
    title: "About Prop Venturas — A Clearer Approach to Simulated Trading",
    description:
      "Learn about Prop Venturas's mission, product philosophy and approach to building a transparent simulated trading experience.",
  },
  {
    path: "/platform",
    label: "Platform",
    title: "Simulated Trading Platform — Prop Venturas",
    description:
      "Explore the Prop Venturas platform in development: simulated execution, position management, risk monitoring and a focused trader workspace.",
  },
  {
    path: "/evaluation",
    label: "Evaluation",
    title: "One-Step & Two-Step Evaluation Rules — Prop Venturas",
    description:
      "Choose from five evaluation sizes on two plans: One-Step 12% target, Two-Step 6% + 6% targets, 2% daily drawdown, 4% trailing drawdown and 35% consistency.",
  },
  {
    path: "/analytics",
    label: "Analytics",
    title: "Trader Performance Analytics — Prop Venturas",
    description:
      "Explore closed-trade analytics in development, including net PnL, win rate, profit factor, daily PnL and symbol performance.",
  },
  {
    path: "/ai-roadmap",
    label: "AI roadmap",
    title: "Planned AI Roadmap — Prop Venturas",
    description:
      "See proposed Claude API integrations for post-trade summaries, risk explanations and support. Planned, not yet live.",
  },
  {
    path: "/contact",
    label: "Contact",
    title: "Contact & Early Access — Prop Venturas",
    description:
      "Contact Prop Venturas at founder@propventuras.com to ask about the simulated trading platform or request early-access information.",
  },
  {
    path: "/privacy",
    label: "Privacy",
    title: "Website Privacy Notice — Prop Venturas",
    description:
      "Read the draft privacy notice for Prop Venturas's static pre-launch website, optional local theme preference and external email communication.",
  },
  {
    path: "/terms",
    label: "Terms",
    title: "Pre-Launch Website Terms — Prop Venturas",
    description:
      "Read Prop Venturas's draft pre-launch website terms, simulated trading context and the commercial details awaiting confirmation.",
  },
  {
    path: "/risk-disclosure",
    label: "Risk disclosure",
    title: "Simulated Trading Risk Disclosure — Prop Venturas",
    description:
      "Understand virtual balances, hypothetical results, simulation limitations and the absence of any guarantee of trading success.",
  },
  {
    path: "/refund",
    label: "Refund policy",
    title: "Refund Policy — Prop Venturas",
    description:
      "The Prop Venturas refund policy page: the current published version, its effective date and version history, once the final text is published.",
  },
  {
    path: "/payout-terms",
    label: "Payout terms",
    title: "Payout Terms — Prop Venturas",
    description:
      "The Prop Venturas payout terms page: the current published version, its effective date and version history, once the final text is published.",
  },
] as const;

export const primaryPages = publicPages.filter((page) =>
  ["/about", "/platform", "/evaluation", "/analytics", "/ai-roadmap", "/contact"].includes(
    page.path,
  ),
);

export function pageForPath(path: string) {
  const normalized = path === "/" ? path : path.replace(/\/+$/, "");
  return publicPages.find((page) => page.path === normalized);
}
