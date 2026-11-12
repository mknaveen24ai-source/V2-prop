import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  PropVenturasBrand,
  PropVenturasMark,
  PropVenturasWordmark,
} from "../brand/prop-venturas-brand.js";
import {
  AccountSizeSelector,
  BrandLoader,
  LandingNav,
  TradingHero,
  type SelectorPlan,
  type SelectorTier,
} from "./index.js";

const plans: readonly SelectorPlan[] = [
  { id: "ONE_STEP", name: "One-Step", phases: "One phase", target: "T1" },
  { id: "TWO_STEP", name: "Two-Step", phases: "Two phases", target: "T2" },
];
const tiers: Readonly<Record<string, readonly SelectorTier[]>> = {
  ONE_STEP: [
    { accountSize: "10000", displaySize: "$10,000", weeklyFee: "14.99000000" },
    { accountSize: "25000", displaySize: "$25,000", weeklyFee: "29.99000000" },
  ],
  TWO_STEP: [{ accountSize: "10000", displaySize: "$10,000", weeklyFee: "12.50000000" }],
};

describe("brand mark and wordmark", () => {
  it("uses unique mask ids per instance so multiple marks do not collide", () => {
    const html = renderToStaticMarkup(
      <>
        <PropVenturasMark />
        <PropVenturasMark />
        <PropVenturasMark tone="signal" />
      </>,
    );
    const ids = [...html.matchAll(/<mask[^>]*\sid="([^"]+)"/gu)].map((m) => m[1]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(html).toContain("M0 0H50A35 35 0 0 1 50 70H24V100H0Z M24 18L40.5 47L57 18Z");
    expect(html).toContain("var(--pv-signal, #FF4D1A)");
  });

  it("keeps the accessible API: role/label when meaningful, aria-hidden when decorative", () => {
    const meaningful = renderToStaticMarkup(<PropVenturasWordmark size="lg" />);
    expect(meaningful).toContain('role="img"');
    expect(meaningful).toContain('aria-label="Prop Venturas"');
    expect(meaningful).toContain("Prop Venturas</span>");
    const decorative = renderToStaticMarkup(<PropVenturasBrand decorative variant="lockup" />);
    expect(decorative).toContain('aria-hidden="true"');
    expect(decorative).toContain("FUND TRADERS FURTHER");
  });

  it("uses the horizon cut from 24px cap height and the compact master below it", () => {
    const small = renderToStaticMarkup(<PropVenturasWordmark size="md" />);
    const large = renderToStaticMarkup(<PropVenturasWordmark size="xl" />);
    expect(small).not.toContain("<mask");
    expect(small).toContain("M24.45 50H46.45L76 100H54Z");
    expect(large).toContain("<mask");
    expect(large).toContain("M30.36 60H52.36L76 100H54Z");
  });
});

describe("BrandLoader", () => {
  it("renders an aria-hidden, non-interactive overlay with the horizon sweep", () => {
    const html = renderToString(<BrandLoader />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("pv-loader__sweep");
    expect(html).not.toMatch(/tabindex|href=|<button/iu);
  });
});

describe("TradingHero", () => {
  it("renders headline, slots, ticker and images from props", () => {
    const html = renderToStaticMarkup(
      <TradingHero
        description={<p>Sub copy</p>}
        headline={{ lines: ["Line one,", "line two"], accent: "accent." }}
        king={{ src: "/k.webp", srcSet: "/k-480.webp 480w" }}
        primaryAction={{
          label: "Buy an Account",
          render: ({ className, children }) => (
            <a className={className} href="/buy">
              {children}
            </a>
          ),
        }}
        revealDelayMs={1000}
        secondaryAction={{
          label: "View challenges",
          render: ({ className, children }) => (
            <a className={className} href="/challenges">
              {children}
            </a>
          ),
        }}
        ticker={["Forex", "Gold"]}
        towers={{ src: "/t.webp", srcSet: "/t-640.webp 640w, /t-960.webp 960w", sizes: "40vw" }}
      />,
    );
    expect(html).toContain("<h1");
    expect(html).toContain("accent.");
    expect(html).toContain("pv-hero__line--accent");
    expect(html).toContain('href="/buy"');
    expect(html).toContain("Buy an Account");
    expect(html).toContain("View challenges");
    expect(html).toContain("--pv-reveal-delay:1000ms");
    expect(html).toContain('srcSet="/t-640.webp 640w, /t-960.webp 960w"');
    expect(html).toContain("85.60 MM");
    expect(html).toContain("53.98 MM");
    expect(html).toContain("Forex");
  });
});

describe("LandingNav", () => {
  it("marks the active item and renders the action slot", () => {
    const html = renderToStaticMarkup(
      <LandingNav
        action={{
          label: "Create account",
          render: ({ className, children }) => (
            <a className={className} href="/register">
              {children}
            </a>
          ),
        }}
        items={[
          { label: "Home", href: "/", active: true },
          { label: "FAQ", href: "/faq" },
        ]}
        logo={<a href="/">logo</a>}
      />,
    );
    expect(html).toContain('aria-current="page"');
    expect(html.match(/aria-current/gu)).toHaveLength(1);
    expect(html).toContain("pv-nav__link--active");
    expect(html).toContain("Create account");
  });
});

describe("AccountSizeSelector", () => {
  function render(props: { defaultPlanId?: string; defaultAccountSize?: string } = {}) {
    return renderToStaticMarkup(
      <AccountSizeSelector
        plans={plans}
        renderCta={({ className, children, selection }) => (
          <a
            className={className}
            data-selection={`${selection.planId}:${selection.accountSize}`}
            href="/buy"
          >
            {children}
          </a>
        )}
        rules={[{ label: "Daily drawdown", value: "R1" }]}
        tiers={tiers}
        {...props}
      />,
    );
  }

  it("renders two native radio groups with the first plan and size checked", () => {
    const html = render();
    expect(html.match(/type="radio"/gu)).toHaveLength(4); // 2 plans + 2 sizes
    expect(html.match(/<fieldset/gu)).toHaveLength(2);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="ONE_STEP"/u);
    expect(html).toMatch(/<input[^>]*checked=""[^>]*value="10000"/u);
    expect(html).not.toMatch(/<input[^>]*checked=""[^>]*value="25000"/u);
  });

  it("formats exact fees, shows plan target and rules, and hands the selection to the CTA", () => {
    const html = render({ defaultAccountSize: "25000" });
    expect(html).toContain("$14.99");
    expect(html).toContain("$29.99");
    expect(html).not.toContain("14.99000000");
    expect(html).toContain("T1");
    expect(html).toContain("Daily drawdown");
    expect(html).toContain('data-selection="ONE_STEP:25000"');
    expect(html).toContain("Buy an Account");
  });

  it("honours defaultPlanId and falls back when the size is not offered", () => {
    const html = render({ defaultPlanId: "TWO_STEP", defaultAccountSize: "25000" });
    expect(html).toContain('data-selection="TWO_STEP:10000"');
    expect(html).toContain("$12.50");
  });
});
