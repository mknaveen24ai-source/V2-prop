export const CONTACT_EMAIL = "founder@pipzora.online";
export const EARLY_ACCESS_URL = `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("PIPZORA early access request")}&body=${encodeURIComponent("Hello PIPZORA,\n\nI would like to hear about early access to the simulated trading platform.\n\nThank you.")}`;
export const SITE_ORIGIN = "https://pipzora.online";
export const SOCIAL_IMAGE = `${SITE_ORIGIN}/images/og-pipzora.png`;
export const SOCIAL_IMAGE_ALT =
  "PIPZORA — Simulated trading. Built around clarity. Pre-launch One-Step evaluations with virtual balances.";
export const WEBSITE_JSON_LD = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "PIPZORA",
  url: SITE_ORIGIN,
});
export const THEME_KEY = "pipzora-marketing-theme";

export const publicPages = [
  {
    path: "/",
    label: "Home",
    title: "PIPZORA — Simulated Trading Evaluations Built Around Clarity",
    description:
      "Explore PIPZORA's pre-launch simulated trading platform, one-step evaluations, published risk limits and trader analytics.",
  },
  {
    path: "/about",
    label: "About",
    title: "About PIPZORA — A Clearer Approach to Simulated Trading",
    description:
      "Learn about PIPZORA's mission, product philosophy and approach to building a transparent simulated trading experience.",
  },
  {
    path: "/platform",
    label: "Platform",
    title: "Simulated Trading Platform — PIPZORA",
    description:
      "Explore the PIPZORA platform in development: simulated execution, position management, risk monitoring and a focused trader workspace.",
  },
  {
    path: "/evaluation",
    label: "Evaluation",
    title: "One-Step Evaluation & Risk Rules — PIPZORA",
    description:
      "Review five weekly pre-launch evaluation sizes and current one-step rules: 12% target, 2% daily drawdown, 4% trailing drawdown and 35% consistency.",
  },
  {
    path: "/analytics",
    label: "Analytics",
    title: "Trader Performance Analytics — PIPZORA",
    description:
      "Explore closed-trade analytics in development, including net PnL, win rate, profit factor, daily PnL and symbol performance.",
  },
  {
    path: "/ai-roadmap",
    label: "AI roadmap",
    title: "Planned AI Roadmap — PIPZORA",
    description:
      "See proposed Claude API integrations for post-trade summaries, risk explanations and support. Planned, not yet live.",
  },
  {
    path: "/contact",
    label: "Contact",
    title: "Contact & Early Access — PIPZORA",
    description:
      "Contact PIPZORA at founder@pipzora.online to ask about the simulated trading platform or request early-access information.",
  },
  {
    path: "/privacy",
    label: "Privacy",
    title: "Website Privacy Notice — PIPZORA",
    description:
      "Read the draft privacy notice for PIPZORA's static pre-launch website, optional local theme preference and external email communication.",
  },
  {
    path: "/terms",
    label: "Terms",
    title: "Pre-Launch Website Terms — PIPZORA",
    description:
      "Read PIPZORA's draft pre-launch website terms, simulated trading context and the commercial details awaiting confirmation.",
  },
  {
    path: "/risk-disclosure",
    label: "Risk disclosure",
    title: "Simulated Trading Risk Disclosure — PIPZORA",
    description:
      "Understand virtual balances, hypothetical results, simulation limitations and the absence of any guarantee of trading success.",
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
