import { writeFile } from "node:fs/promises";
import * as trader from "./trader.js";
import * as admin from "./admin.js";
import * as support from "./support.js";

const modules = { trader, admin, support };
const sourcePaths = {
  trader: {
    overview: "/app",
    challenges: "/app/challenges",
    terminal: "/app/trading",
    history: "/app/trade-history",
    analytics: "/app/analytics",
    subscriptions: "/app/subscriptions",
    funded: "/app/funded",
    payouts: "/app/payouts",
    competitions: "/app/competitions",
    affiliates: "/app/affiliates",
    kyc: "/app/kyc",
    support: "/app/support",
    profile: "/app/profile",
    security: "/app/profile/security",
    checkout: "/app/challenges/:productId/checkout",
    invoice: "/app/checkouts/:checkoutId; /app/billing/payments/:paymentId",
    competition: "/app/competitions/:competitionId",
    leaderboard: "/app/competitions/:competitionId/leaderboard",
    "new-ticket": "/app/support/new",
    ticket: "/app/support/:ticketId",
    login: "/login",
    register: "/register",
    "verify-email": "/verify-email",
    "forgot-password": "/forgot-password",
    "reset-password": "/reset-password",
    "invalid-reset": "/reset-password (invalid/expired state)",
    "session-expired": "/login (expired-session state)",
  },
  admin: {
    reviews: "/challenge-reviews",
    review: "/challenge-reviews/:attemptId",
    "kyc-case": "/kyc/:caseId",
    tiers: "/analytics/weekly-tiers",
    bundle: "Design detail overlay for /bundles — no separate source route",
    overview: "/",
    traders: "/traders",
    trader: "/traders/:id",
    accounts: "/accounts",
    account: "/accounts/:id",
    payments: "/payment-reviews",
    payment: "/payment-reviews/:paymentId",
    "payment-reviews": "/payment-reviews",
    "payment-detail": "/payment-reviews/:paymentId",
    "challenge-reviews": "/challenge-reviews",
    "challenge-review": "/challenge-reviews/:attemptId",
    kyc: "/kyc",
    "kyc-detail": "/kyc/:caseId",
    funded: "/funded",
    payouts: "/payouts",
    billing: "/billing",
    inventory: "/inventory",
    coupons: "/coupons",
    bundles: "/bundles",
    analytics: "/analytics",
    metric: "/analytics/metrics/:metricId",
    "weekly-tiers": "/analytics/weekly-tiers",
    health: "/system-health",
    "system-health": "/system-health",
    news: "/news-calendar",
    "news-calendar": "/news-calendar",
    competitions: "/competitions",
    competition: "/competitions/:competitionId",
    admins: "/admin-users",
    "admin-users": "/admin-users",
    governance: "/governance",
    audit: "/audit",
    "break-glass": "/operations/break-glass",
    balance: "/operations/break-glass/balance",
    "balance-adjustment": "/operations/break-glass/balance",
    security: "/security",
    login: "/login",
    invitation: "/invitation",
  },
  support: {
    overview: "/",
    tickets: "/tickets",
    ticket: "/tickets/:id",
    queues: "Design supplement to / and /tickets — no new runtime route",
    competitions: "/competitions",
    security: "/security",
    login: "/login",
  },
};
const manifest = [];
let md =
  "# Prop Venturas — complete portal sitemaps\n\nAll destinations below are implemented in the standalone sample-data prototype.\nCurrent application route mappings were inspected from source; this does not\ncreate or modify those production routes. Prototype-only states are labelled.\n\n";
for (const [portal, module] of Object.entries(modules)) {
  md += `## ${portal[0].toUpperCase() + portal.slice(1)} Portal\n\n${module.routes.length} prototype destinations.\n\n| Screen | Prototype destination | Existing route / design relationship |\n| --- | --- | --- |\n`;
  for (const r of module.routes) {
    const source =
      sourcePaths[portal][r.id] || "Design supplement; verify source mapping in portal handoff";
    md += `| ${r.title.replaceAll("|", "/")} | \`#/${portal}/${r.id}\` | \`${source}\` |\n`;
    manifest.push({
      portal,
      id: r.id,
      title: r.title,
      prototype: `#/${portal}/${r.id}`,
      source,
      hidden: !!r.hidden,
      frames: [1440, 1280, 1024, 768, 390, 320].flatMap((width) =>
        ["dark", "light"].map((theme) => ({
          name: `${portal} / ${r.title} / Default / ${width} / ${theme}`,
          width,
          theme,
        })),
      ),
    });
  }
  md += "\n";
}
md +=
  "## Route coverage notes\n\n- Trader `/app/bundles` is an existing redirect to `/app/challenges`.\n- The invoice design covers checkout status and account billing-payment detail; the handoff retains both source routes.\n- Authentication failure and session-expiry destinations are distinct prototype states of existing authentication routes.\n- Operational overlays and detail tabs retain their parent production route unless source routing provides a separate child.\n- Design studio pages are review aids, outside the three production applications.\n- Full-route presentation checks and sampled interactions are recorded in VERIFICATION.md. Frame names in the JSON manifest are reconstruction specifications, not a claim that native Figma frames exist.\n";
await writeFile(new URL("./SITEMAPS.md", import.meta.url), md);
await writeFile(
  new URL("./route-manifest.json", import.meta.url),
  JSON.stringify(manifest, null, 2) + "\n",
);
const tokens = {
  name: "Prop Venturas",
  version: 2,
  scope: "Standalone design prototype",
  color: {
    dark: {
      canvas: "#090909",
      sidebar: "#111111",
      card: "#171717",
      surface: "#171717",
      elevated: "#202020",
      raised: "#202020",
      hover: "#292929",
      text: "#FFFFFF",
      secondary: "#A3A3A3",
      border: "#292929",
      brand: "#D94A00",
      brandHover: "#F05A12",
      brandText: "#F05A12",
      chartAccent: "#D94A00",
      onBrand: "#090909",
      onBrandHover: "#090909",
      positive: "#68d4ba",
      negative: "#ff9aab",
      warning: "#edc77e",
      info: "#a9c6ff",
      positiveSurface: "#17342d",
      negativeSurface: "#3a242a",
      warningSurface: "#392f1d",
      infoSurface: "#222e42",
    },
    light: {
      canvas: "#FAFAFA",
      sidebar: "#FFFFFF",
      card: "#F2F2F2",
      surface: "#F2F2F2",
      elevated: "#FFFFFF",
      raised: "#FFFFFF",
      hover: "#E5E5E5",
      text: "#090909",
      secondary: "#666666",
      border: "#E5E5E5",
      brand: "#D94A00",
      brandHover: "#B83E00",
      brandText: "#B83E00",
      chartAccent: "#D94A00",
      onBrand: "#090909",
      onBrandHover: "#FFFFFF",
      positive: "#14735e",
      negative: "#b33250",
      warning: "#876013",
      info: "#315fa9",
      positiveSurface: "#e5f5ef",
      negativeSurface: "#fcebf0",
      warningSurface: "#faf0da",
      infoSurface: "#eaf0fb",
    },
  },
  space: [4, 8, 12, 16, 20, 24, 32, 40, 48],
  radius: { badge: 5, control: 7, panel: 12, dialog: 14 },
  fontHeading: "Space Grotesk",
  fontBody: "Inter",
  fontNumbers: "IBM Plex Mono",
  fontWeights: [400, 500, 600, 700],
  type: {
    hero: { family: "Space Grotesk", size: 64, lineHeight: 70, weight: 700 },
    mobileHero: { family: "Space Grotesk", size: 36, lineHeight: 40, weight: 700 },
    page: { family: "Space Grotesk", size: 32, lineHeight: 38, weight: 600 },
    mobilePage: { family: "Space Grotesk", size: 26, lineHeight: 32, weight: 600 },
    panel: { family: "Space Grotesk", size: 22, lineHeight: 28, weight: 600 },
    mobilePanel: { family: "Space Grotesk", size: 20, lineHeight: 26, weight: 600 },
    body: { family: "Inter", size: 14, lineHeight: 21, weight: 400 },
    button: { family: "Inter", size: 14, lineHeight: 20, weight: 600 },
    financial: { family: "IBM Plex Mono", size: 32, lineHeight: 40, weight: 600, tabular: true },
    mobileFinancial: {
      family: "IBM Plex Mono",
      size: 26,
      lineHeight: 34,
      weight: 600,
      tabular: true,
    },
    compactMobileFinancial: {
      family: "IBM Plex Mono",
      size: 22,
      lineHeight: 28,
      weight: 600,
      tabular: true,
    },
    table: { family: "IBM Plex Mono", size: 13, lineHeight: 20, weight: 400, tabular: true },
    mobileTable: { family: "IBM Plex Mono", size: 12, lineHeight: 18, weight: 400, tabular: true },
    compact: { family: "Inter", size: 12, lineHeight: 18, weight: 400 },
    annotation: { family: "Inter", size: 10, lineHeight: 15, weight: 500 },
  },
  composition: {
    surfaces: 60,
    accent: 30,
    text: 10,
    guidance:
      "Overall visual composition guidance; not a literal area quota for each dashboard or screen.",
  },
  contrast: {
    defaultAction:
      "Use #090909 text on exact #D94A00 action fills in both themes (approximately 4.67:1).",
    darkHover: "Use #090909 text on #F05A12 (approximately 5.86:1).",
    lightHover: "Use #FFFFFF text on #B83E00 (approximately 5.63:1).",
    smallBrandText: "Use #F05A12 in dark and #B83E00 in light; keep chart/accent color #D94A00.",
    semanticColors:
      "Success, loss, warning and information colors remain independent of the orange brand accent.",
  },
  layout: {
    desktopSidebar: 224,
    laptopSidebar: 202,
    collapsedSidebar: 72,
    mobileBreakpoint: 1024,
    desktopPadding: 32,
    laptopPadding: 24,
    mobilePadding: 16,
    mobileTouchTarget: 44,
  },
  motion: { responseMs: 120, dialogMs: 180, reducedMotion: "Disable transitions and animations" },
};
await writeFile(
  new URL("./design-tokens.json", import.meta.url),
  JSON.stringify(tokens, null, 2) + "\n",
);
console.log(
  JSON.stringify({
    screens: manifest.length,
    byPortal: Object.fromEntries(Object.entries(modules).map(([k, v]) => [k, v.routes.length])),
    generated: ["SITEMAPS.md", "route-manifest.json", "design-tokens.json"],
  }),
);
