import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi } from "vitest";
import { App } from "../app";
import { render as renderPrerender } from "../entry-server";
import { formatWeeklyFee } from "@propfirm/ui/landing";
import {
  CONTACT_EMAIL,
  EARLY_ACCESS_URL,
  publicPages,
  SITE_ORIGIN,
  THEME_KEY,
  TRADER_REGISTER_URL,
} from "../data/site";
import { evaluationCatalog } from "../data/evaluation-catalog";

function visit(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const routeHeadings = [
  ["/", /To be exceptional,\s*you have to be the\s*exception\./],
  ["/about", /A clearer way to approach trading/],
  ["/platform", /A workspace with a clear point of view/],
  ["/evaluation", /Two plans. Published parameters/],
  ["/analytics", /A better view of your process/],
  ["/ai-roadmap", /Assistance with a considered role/],
  ["/contact", /A conversation starts here/],
  ["/privacy", /Simple website. Clear data practices/],
  ["/terms", /Understand what is available today/],
  ["/risk-disclosure", /Know the limits of a simulation/],
  ["/refund", /Refund terms are not published yet/],
  ["/payout-terms", /Payout terms are not published yet/],
] as const;

describe("public routes and metadata", () => {
  it.each(routeHeadings)(
    "renders %s with shared navigation and unique metadata",
    (path, heading) => {
      visit(path);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(heading);
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(screen.getByRole("banner")).toBeInTheDocument();
      expect(screen.getByRole("contentinfo")).toBeInTheDocument();
      const page = publicPages.find((page) => page.path === path);
      expect(document.title).toBe(page?.title);
      expect(document.querySelector('meta[name="description"]')).toHaveAttribute(
        "content",
        page?.description,
      );
      expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `${SITE_ORIGIN}${path}`,
      );
      expect(document.querySelector('meta[property="og:url"]')).toHaveAttribute(
        "content",
        `${SITE_ORIGIN}${path}`,
      );
      expect(document.querySelector('meta[name="twitter:title"]')).toHaveAttribute(
        "content",
        page?.title,
      );
      expect(
        within(screen.getByRole("contentinfo")).getByRole("link", { name: "Risk disclosure" }),
      ).toHaveAttribute("href", "/risk-disclosure");
    },
  );

  it("offers exactly the twelve public pages, with distinct titles and descriptions", () => {
    expect(publicPages.map((page) => page.path)).toEqual(routeHeadings.map(([path]) => path));
    expect(new Set(publicPages.map((page) => page.title)).size).toBe(12);
    expect(new Set(publicPages.map((page) => page.description)).size).toBe(12);
  });

  it("preserves native initial focus and focuses content after a route change", async () => {
    visit();
    expect(screen.getByRole("main")).not.toHaveFocus();
    await userEvent.setup().click(
      within(screen.getByRole("navigation", { name: "Primary navigation" })).getByRole("link", {
        name: "Payouts",
      }),
    );
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("navigates through the primary links and updates metadata without duplicates", async () => {
    const user = userEvent.setup();
    visit();
    await user.click(
      within(screen.getByRole("navigation", { name: "Primary navigation" })).getByRole("link", {
        name: "Challenges",
      }),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Two plans. Published parameters.",
    );
    expect(document.title).toBe(publicPages[3].title);
    expect(document.querySelectorAll('meta[name="description"]')).toHaveLength(1);
    expect(document.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
  });

  it("maps the header navigation to existing routes and anchors with an active page marker", () => {
    visit();
    const nav = within(screen.getByRole("navigation", { name: "Primary navigation" }));
    expect(
      nav.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Home", "/"],
      ["Challenges", "/evaluation"],
      ["Payouts", "/payout-terms"],
      ["Rules", "/evaluation#rules"],
      ["FAQ", "/#faq"],
    ]);
    expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("link", { name: "Challenges" })).not.toHaveAttribute("aria-current");
    // The same five links stay visible on narrow screens; there is no hidden menu to operate.
    expect(screen.queryByRole("button", { name: "Open navigation" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create account" })).toHaveAttribute(
      "href",
      TRADER_REGISTER_URL,
    );
  });

  it("marks the current route in the header and keeps anchor targets on the page", async () => {
    const user = userEvent.setup();
    visit();
    expect(document.getElementById("faq")).toBeInTheDocument();
    const nav = within(screen.getByRole("navigation", { name: "Primary navigation" }));
    await user.click(nav.getByRole("link", { name: "Rules" }));
    expect(document.getElementById("rules")).toBeInTheDocument();
    expect(nav.getByRole("link", { name: "Rules" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("link", { name: "Challenges" })).not.toHaveAttribute("aria-current");
  });

  it("applies the URL fragment to the active header link after mount, not in prerendered HTML", () => {
    const prerendered = renderPrerender("/");
    expect(prerendered.content).toMatch(/aria-current="page"[^>]*>Home</);
    visit("/#faq");
    const nav = within(screen.getByRole("navigation", { name: "Primary navigation" }));
    expect(nav.getByRole("link", { name: "FAQ" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("link", { name: "Home" })).not.toHaveAttribute("aria-current");
  });

  it("marks the same link in prerendered HTML for a fragment URL as for the bare path", () => {
    const withFragment = renderPrerender("/#faq").content;
    expect(withFragment).toBe(renderPrerender("/").content);
    expect(renderPrerender("/evaluation#rules").content).toMatch(
      /aria-current="page"[^>]*>Challenges</,
    );
  });

  it("makes all legal pages reachable from the footer", () => {
    visit();
    const footer = within(screen.getByRole("contentinfo"));
    expect(footer.getByRole("link", { name: "Privacy notice" })).toHaveAttribute(
      "href",
      "/privacy",
    );
    expect(footer.getByRole("link", { name: "Website terms" })).toHaveAttribute("href", "/terms");
    expect(footer.getByRole("link", { name: "Risk disclosure" })).toHaveAttribute(
      "href",
      "/risk-disclosure",
    );
  });

  it("renders a useful noindex unknown page without advertising another public route", () => {
    visit("/does-not-exist");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Let's find your way back.",
    );
    expect(document.querySelector('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex, follow",
    );
  });
});

describe("evaluation and claim safety", () => {
  it("renders the selector from the catalog with exact fees, rules and the Buy an Account link", async () => {
    const user = userEvent.setup();
    visit("/evaluation");
    const sizes = ["$10,000", "$25,000", "$50,000", "$100,000", "$200,000"];
    const prices = {
      ONE_STEP: ["$14.99", "$29.99", "$49.99", "$69.99", "$119.99"],
      TWO_STEP: ["$11.99", "$23.99", "$39.99", "$55.99", "$95.99"],
    } as const;
    const names = { ONE_STEP: "One-Step", TWO_STEP: "Two-Step" } as const;
    const targets = { ONE_STEP: "12%", TWO_STEP: "6% + 6%" } as const;
    // Two plan radios and five size radios, native radio semantics.
    expect(screen.getAllByRole("radio")).toHaveLength(7);
    for (const plan of ["ONE_STEP", "TWO_STEP"] as const) {
      await user.click(screen.getByRole("radio", { name: new RegExp(names[plan]) }));
      const group = within(screen.getByRole("group", { name: `${names[plan]} account size` }));
      const radios = group.getAllByRole("radio");
      expect(radios).toHaveLength(5);
      radios.forEach((radio, index) => {
        const label = radio.closest("label")!;
        const area = within(label);
        // Rendered fee equals the catalog value and the approved table.
        const fee = formatWeeklyFee(evaluationCatalog.tiers[plan][index]!.weeklyFee);
        expect(fee).toBe(prices[plan][index]);
        expect(area.getByText(sizes[index]!)).toBeInTheDocument();
        expect(area.getByText(prices[plan][index]!)).toBeInTheDocument();
        for (const value of [targets[plan], "2%", "4% trailing", "35%", "168-hour weeks"])
          expect(area.getByText(value)).toBeInTheDocument();
        expect(area.queryByText("Pre-launch")).not.toBeInTheDocument();
      });
    }
    // Selecting a size updates the summary and keeps the CTA on the sign-up route.
    await user.click(screen.getByRole("radio", { name: /\$200,000/ }));
    expect(screen.getByText("$200,000 account")).toBeInTheDocument();
    expect(screen.getAllByText("$95.99").length).toBeGreaterThanOrEqual(2);
    const ctas = screen.getAllByRole("link", { name: "Buy an Account" });
    expect(ctas.length).toBeGreaterThanOrEqual(1);
    for (const cta of ctas) expect(cta).toHaveAttribute("href", TRADER_REGISTER_URL);
    expect(screen.queryByRole("link", { name: /early access/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Pre-launch — not publicly available")).not.toBeInTheDocument();
    // Risk and legal context stays beside the call to action.
    const disclosure = document.querySelector(".pv-selector__disclosure");
    expect(disclosure).toHaveTextContent(/Simulated trading with virtual balances/);
    for (const [name, href] of [
      ["Risk disclosure", "/risk-disclosure"],
      ["Website terms", "/terms"],
      ["Refund policy", "/refund"],
    ] as const)
      expect(within(disclosure as HTMLElement).getByRole("link", { name })).toHaveAttribute(
        "href",
        href,
      );
    expect(evaluationCatalog.ruleVersion).toBe(4);
    expect(evaluationCatalog.rules).toContainEqual(
      expect.objectContaining({
        label: "Duration",
        value: "Continuous while subscribed and active",
      }),
    );
    expect(
      screen.getByText(/Day-boundary rollover behavior still requires launch verification/),
    ).toBeInTheDocument();
    expect(screen.getByText("No trailing lock")).toBeInTheDocument();
    expect(
      screen.getByText(/Trader shares progress through 60%, 70%, 80%, 90% and 100%/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/later partial\s+requests must be at least 2% of the original principal/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /This page describes the approved product configuration\.\s+Read the Website terms/,
      ),
    ).toBeInTheDocument();
  });

  it("carries no retired calendar-billing or unlock wording on the evaluation page", () => {
    visit("/evaluation");
    const text = document.body.textContent ?? "";
    for (const stale of [
      /Saturday/,
      /Sunday/,
      /next Monday/i,
      /3×/,
      /seven-day/i,
      /closed-balance/i,
      /Unlimited/,
      /three.step/i,
    ])
      expect(text).not.toMatch(stale);
  });

  it("clearly labels the conceptual platform preview without fabricated trading data", () => {
    visit("/platform");
    expect(
      screen.getByText("Illustrative Platform Preview — Under Development"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No live prices, customer accounts or trading results/),
    ).toBeInTheDocument();
  });

  it("lists supported analytics without fake performance statistics", () => {
    visit("/analytics");
    for (const metric of [
      "Net PnL",
      "Win rate",
      "Profit factor",
      "Average trade",
      "Daily PnL",
      "Trading history",
      "Symbol performance",
      "Long / short comparison",
    ])
      expect(screen.getByText(metric, { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/no numerical examples or customer results/)).toBeInTheDocument();
  });

  it("labels all five AI proposals as planned and separates them from execution", () => {
    visit("/ai-roadmap");
    expect(screen.getByText("PLANNED — NOT YET LIVE")).toBeInTheDocument();
    expect(screen.getAllByText("Planned", { exact: true })).toHaveLength(5);
    expect(
      screen.getByText(/Claude is not the real-time execution or risk decision engine/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/No partnership, endorsement or startup-program acceptance/),
    ).toBeInTheDocument();
  });

  it.each(["/privacy", "/terms"])(
    "identifies founder and legal publication checks on %s",
    (path) => {
      visit(path);
      expect(
        screen.getByText("Draft — founder and legal confirmation required before publication"),
      ).toBeInTheDocument();
    },
  );

  it("explains simulation, virtual balances and hypothetical results", () => {
    visit("/risk-disclosure");
    for (const heading of [
      "Simulated trading",
      "Virtual account balances",
      "Hypothetical results",
      "No guarantee of success",
    ])
      expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(screen.getByText(/does not provide live brokerage execution/)).toBeInTheDocument();
  });
});

describe("honest email CTA and theme", () => {
  it("shows the correct email and a functional prefilled mailto", () => {
    visit("/contact");
    expect(screen.getAllByRole("link", { name: CONTACT_EMAIL })[0]).toHaveAttribute(
      "href",
      `mailto:${CONTACT_EMAIL}`,
    );
    const url = new URL(EARLY_ACCESS_URL);
    expect(url.protocol).toBe("mailto:");
    expect(url.pathname).toBe(CONTACT_EMAIL);
    expect(url.searchParams.get("subject")).toBe("Prop Venturas early access request");
    expect(url.searchParams.get("body")).toContain("early access");
    expect(screen.getByRole("link", { name: "Request Early Access" })).toHaveAttribute(
      "href",
      EARLY_ACCESS_URL,
    );
  });

  it("keeps the early-access mailto on the contact page only", () => {
    for (const path of ["/", "/evaluation", "/platform"]) {
      const view = visit(path);
      expect(
        screen.queryByRole("button", { name: "Request Early Access" }),
      ).not.toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Request Early Access" })).not.toBeInTheDocument();
      for (const link of screen.getAllByRole("link"))
        expect(link.getAttribute("href")).not.toBe(EARLY_ACCESS_URL);
      view.unmount();
    }
  });

  it("sends Buy an Account and Create account on the home page to the trader app sign-up", () => {
    visit();
    for (const name of ["Buy an Account", "Create account"])
      for (const link of screen.getAllByRole("link", { name }))
        expect(link).toHaveAttribute("href", TRADER_REGISTER_URL);
    expect(screen.getAllByRole("link", { name: "Buy an Account" }).length).toBeGreaterThanOrEqual(
      2,
    );
    expect(screen.getByRole("link", { name: "View challenges" })).toHaveAttribute(
      "href",
      "/evaluation",
    );
    expect(screen.queryByText(/Under development\. Public evaluations/)).not.toBeInTheDocument();
    expect(screen.queryByText("Pre-launch · Simulated trading")).not.toBeInTheDocument();
    // Simulation and legal language stays beside the primary action.
    expect(screen.getAllByText(/Simulated trading with virtual balances/).length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByRole("link", { name: "Refund policy" }).length).toBeGreaterThan(0);
  });

  it("renders the hero headline, ticker and brand loader without blocking content", () => {
    visit();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "To be exceptional, you have to be the exception.",
    );
    const markets = within(screen.getByRole("list", { name: "Markets" }));
    expect(markets.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Forex",
      "Gold",
      "Indices",
      "Crypto",
    ]);
    expect(document.querySelector("[data-pv-loader]")).toHaveAttribute("aria-hidden", "true");
    expect(document.getElementById("evaluations")).toBeInTheDocument();
  });

  it("links to the trader app only for sign-up and nowhere else operational", () => {
    visit();
    for (const link of screen.getAllByRole("link")) {
      const href = link.getAttribute("href") ?? "";
      if (/login|register|signup|checkout|payment/.test(href))
        expect(href).toBe(TRADER_REGISTER_URL);
    }
    expect(
      screen.queryByRole("button", { name: /login|sign.?up|buy|purchase/i }),
    ).not.toBeInTheDocument();
  });

  it("switches theme, stores only the preference, and keeps it across navigation", async () => {
    const user = userEvent.setup();
    visit();
    await user.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("light");
    expect(window.localStorage.length).toBe(1);
    await user.click(
      within(screen.getByRole("navigation", { name: "Primary navigation" })).getByRole("link", {
        name: "Challenges",
      }),
    );
    expect(screen.getByRole("button", { name: "Switch to dark theme" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Switch to dark theme" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  });

  it("restores an existing light preference", () => {
    window.localStorage.setItem(THEME_KEY, "light");
    visit();
    expect(screen.getByRole("button", { name: "Switch to dark theme" })).toBeInTheDocument();
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
  });

  it("keeps theme controls functional when storage is denied", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage denied");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("Storage denied");
    });
    visit();
    await userEvent.setup().click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
  });
});

describe("runtime isolation", () => {
  it.each(routeHeadings)("never calls a backend or opens a socket on %s", (path) => {
    const request = vi.fn(() => {
      throw new Error("Unexpected network request");
    });
    const socket = vi.fn(function () {
      throw new Error("Unexpected WebSocket");
    });
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("WebSocket", socket);
    visit(path);
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(request).not.toHaveBeenCalled();
    expect(socket).not.toHaveBeenCalled();
  });
});
