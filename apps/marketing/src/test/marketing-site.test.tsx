import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi } from "vitest";
import { App } from "../app";
import { CONTACT_EMAIL, EARLY_ACCESS_URL, publicPages, SITE_ORIGIN, THEME_KEY } from "../data/site";
import { evaluationCatalog } from "../data/evaluation-catalog";

function visit(path = "/") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

const routeHeadings = [
  ["/", /Simulated trading.*Built around.*clarity/],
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
      expect(screen.getByRole("link", { name: "Risk disclosure" })).toHaveAttribute(
        "href",
        "/risk-disclosure",
      );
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
        name: "About",
      }),
    );
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("navigates through the primary links and updates metadata without duplicates", async () => {
    const user = userEvent.setup();
    visit();
    await user.click(
      within(screen.getByRole("navigation", { name: "Primary navigation" })).getByRole("link", {
        name: "Evaluation",
      }),
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Two plans. Published parameters.",
    );
    expect(document.title).toBe(publicPages[3].title);
    expect(document.querySelectorAll('meta[name="description"]')).toHaveLength(1);
    expect(document.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
  });

  it("opens mobile navigation, navigates, and closes the sheet", async () => {
    const user = userEvent.setup();
    visit();
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    const menu = screen.getByRole("dialog", { name: "Explore Prop Venturas" });
    expect(within(menu).getByRole("navigation", { name: "Mobile navigation" })).toBeInTheDocument();
    await user.click(within(menu).getByRole("link", { name: "Analytics" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "A better view of your process.",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("main")).toHaveFocus();
  });

  it("restores menu-trigger focus when mobile navigation is dismissed without routing", async () => {
    const user = userEvent.setup();
    visit();
    const trigger = screen.getByRole("button", { name: "Open navigation" });
    await user.click(trigger);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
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
  it("shows ten virtual-balance tiers in two named plan groups and reviewed rules", () => {
    visit("/evaluation");
    const sizes = ["$10,000", "$25,000", "$50,000", "$100,000", "$200,000"];
    const prices = {
      "One-Step": ["$14.99", "$29.99", "$49.99", "$69.99", "$119.99"],
      "Two-Step": ["$11.99", "$23.99", "$39.99", "$55.99", "$95.99"],
    } as const;
    const targets = { "One-Step": "12%", "Two-Step": "6% + 6%" } as const;
    const tiers = screen.getAllByRole("region", { name: /simulated evaluation$/ });
    expect(tiers).toHaveLength(10);
    for (const plan of ["One-Step", "Two-Step"] as const) {
      const group = screen.getByRole("region", { name: plan });
      expect(within(group).getByRole("heading", { level: 3, name: plan })).toBeInTheDocument();
      const planTiers = within(group).getAllByRole("region", { name: /simulated evaluation$/ });
      expect(planTiers).toHaveLength(5);
      expect(
        planTiers.map((tier) => within(tier).getByRole("heading", { level: 4 }).textContent),
      ).toEqual(sizes);
      planTiers.forEach((tier, index) => {
        const area = within(tier);
        expect(area.getByText("Pre-launch")).toBeInTheDocument();
        expect(area.getByText(`${prices[plan][index]} per week`)).toBeInTheDocument();
        for (const value of [targets[plan], "2%", "4% trailing", "35%", "168-hour weeks"])
          expect(area.getByText(value)).toBeInTheDocument();
        expect(area.getByRole("link")).toHaveAttribute("href", EARLY_ACCESS_URL);
      });
    }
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
    expect(screen.getByText(/the published Terms govern any purchase/)).toBeInTheDocument();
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

  it("opens an honest early-access dialog without submissions or false success", async () => {
    const user = userEvent.setup();
    visit();
    await user.click(screen.getAllByRole("button", { name: "Request Early Access" })[0]!);
    const dialog = screen.getByRole("dialog", { name: "Request Early Access" });
    expect(within(dialog).getByRole("link", { name: "Open email draft" })).toHaveAttribute(
      "href",
      EARLY_ACCESS_URL,
    );
    expect(
      within(dialog).getByText(/does not submit or save an access request/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByText(/successfully|joined the waitlist|request received/i),
    ).not.toBeInTheDocument();
    expect(window.localStorage.length).toBe(0);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("has no login, signup, checkout or purchase destinations", () => {
    visit();
    for (const link of screen.getAllByRole("link"))
      expect(link.getAttribute("href")).not.toMatch(/login|register|signup|checkout|payment/);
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
        name: "About",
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
