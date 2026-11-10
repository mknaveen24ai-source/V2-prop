import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { LandingRoute } from "../routes/landing-route";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

const product = {
  id: "77d335d7-2502-43e7-9df9-cba98779e63b",
  billingFrequency: "WEEKLY",
  model: "PROP_VENTURAS_ONE_STEP",
  modelId: "PROP_VENTURAS_ONE_STEP",
  modelName: "Prop Venturas One-Step",
  modelNumber: 25,
  structuralType: "ONE_STEP",
  stepCount: 1,
  productVersion: 3,
  accountSize: "10000.00000000",
  basePrice: "9.00000000",
  currency: "USD",
  inventory: {
    mode: "UNLIMITED",
    availableQuantity: null,
    lowStock: false,
    soldOut: false,
    reservationDurationMinutes: 10,
  },
  dailyLossPercent: "2.00000000",
  overallLossPercent: "4.00000000",
  consistencyPercent: "35.00000000",
  durationDays: null,
  journeyMinimumTradingDays: 0,
  qualification: {
    specialRuleType: "NONE",
    precisionRequiredScore: null,
    precisionAveragePlannedRiskPercent: null,
    precisionMaxBestDayPercent: null,
    precisionMaxSingleDayLossPercent: null,
    axisMaxCombinedPlannedRiskPercent: null,
  },
  permissions: {
    eaBotsAllowed: true,
    scalpingAllowed: true,
    swingAllowed: true,
    overnightAllowed: true,
    weekendAllowed: true,
    copyTradingAllowed: true,
    maximumOpenPositions: null,
  },
  news: {
    provider: "FOREX_FACTORY",
    impact: "HIGH",
    windowMinutes: 3,
    strikeLimit: 2,
  },
  phases: [
    {
      phaseNumber: 1,
      profitTargetPercent: "12.00000000",
      minimumTradingDays: 0,
      requiredProfitableDays: 0,
      requiredGreenDays: 0,
      qualifyingDayPercent: null,
      requiredProfitableWeeks: 0,
      qualifyingWeekPercent: null,
    },
  ],
  active: true,
} as const;

const SIZE_25K = {
  ...product,
  id: "77d335d7-2502-43e7-9df9-cba98779e631",
  modelName: "Prop Venturas One-Step 25K",
  accountSize: "25000.00000000",
  basePrice: "19.00000000",
  phases: [{ phaseNumber: 1, profitTargetPercent: "12.00000000" }],
} as const;

const currentTrader = {
  displayNumber: "PV-000001",
  email: "trader@example.test",
  status: "ACTIVE",
  profile: { firstName: "Ada", lastName: null, countryCode: "GB" },
  accountSummary: {
    tradingAccounts: 0,
    activeChallenges: 0,
    fundedAccounts: 0,
    openSupportTickets: 0,
  },
};

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

interface ApiMock {
  readonly products?: readonly unknown[] | Error | "pending";
  readonly signedIn?: boolean;
}

/** Routes the landing's two public calls: the live catalog and the session probe. */
function mockApi({ products = [], signedIn = false }: ApiMock = {}) {
  const spy = vi.fn<typeof fetch>((input) => {
    const url = urlOf(input);
    if (url.endsWith("/api/v1/me")) {
      return Promise.resolve(
        signedIn
          ? jsonResponse({ data: currentTrader, meta: { requestId: "me" } })
          : jsonResponse({ error: { code: "UNAUTHORIZED" } }, { status: 401 }),
      );
    }
    if (products === "pending") return new Promise<Response>(() => undefined);
    if (products instanceof Error) return Promise.reject(products);
    return Promise.resolve(jsonResponse({ data: products, meta: { requestId: "catalog" } }));
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

function renderLanding() {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter>
          <LandingRoute />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("public landing", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  });

  it("renders the hero, Ink navigation and anonymous CTAs into the registration flow", async () => {
    mockApi({ products: [] });
    renderLanding();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "To be exceptional, you have to be the exception.",
    );
    expect(screen.getByText(/the funded few follow a process/i)).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Markets" })).getAllByRole("listitem"),
    ).toHaveLength(4);

    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("link", { name: "Prop Venturas home" })).toHaveAttribute(
      "href",
      "/",
    );
    expect(within(banner).getByRole("link", { name: "Create account" })).toHaveAttribute(
      "href",
      "/register",
    );
    const nav = within(screen.getByRole("navigation", { name: "Public navigation" }));
    expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("link", { name: "Challenges" })).toHaveAttribute("href", "#challenges");
    expect(nav.getByRole("link", { name: "Payouts" })).toHaveAttribute("href", "/legal/payout");
    expect(nav.getByRole("link", { name: "Rules" })).toHaveAttribute("href", "#rules");
    expect(nav.getByRole("link", { name: "FAQ" })).toHaveAttribute("href", "#faq");
    expect(nav.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");

    const hero = screen.getByRole("heading", { level: 1 }).closest("section") as HTMLElement;
    expect(within(hero).getByRole("link", { name: "Buy an Account" })).toHaveAttribute(
      "href",
      "/register",
    );
    expect(within(hero).getByRole("link", { name: "View challenges" })).toHaveAttribute(
      "href",
      "#challenges",
    );
    expect(document.title).toBe("Prop Venturas — Fund Traders Further");
    expect(document.body).not.toHaveTextContent(/[®™]/);
    await screen.findByText("No challenges are currently available");
  });

  it("keeps every in-page anchor target and the risk and policy links on the page", async () => {
    mockApi({ products: [product] });
    renderLanding();
    await screen.findByRole("radio", { name: /\$10,000/ });

    for (const id of ["challenges", "how-it-works", "principles", "rules", "faq"]) {
      expect(document.getElementById(id), id).not.toBeNull();
    }
    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("link", { name: "Risk Disclosure" })).toHaveAttribute(
      "href",
      "/legal/risk-disclosure",
    );
    expect(within(footer).getByRole("link", { name: "Terms" })).toHaveAttribute(
      "href",
      "/legal/terms",
    );
    expect(footer).toHaveTextContent(/simulated trading accounts/i);
    expect(screen.getByRole("region", { name: "Choose your account size" })).toHaveTextContent(
      /simulated trading accounts/i,
    );
  });

  it("renders the account-size selector from the live catalog with exact weekly fees", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockApi({ products: [SIZE_25K, product] });
    renderLanding();

    const first = await screen.findByRole("radio", { name: /\$10,000/ });
    expect(first).toBeChecked();
    expect(screen.getByRole("radio", { name: /\$25,000/ })).not.toBeChecked();
    expect(screen.getAllByRole("radio", { name: /\$\d/ })).toHaveLength(2);
    // Fees come from the catalog decimal strings: "9.00000000" -> $9.00, never typed.
    expect(screen.getAllByText("$9.00").length).toBeGreaterThan(0);
    expect(screen.getAllByText("$19.00").length).toBeGreaterThan(0);
    // Rules come from the catalog too.
    expect(screen.getAllByText("2%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("4% trailing").length).toBeGreaterThan(0);
    expect(screen.getAllByText("≤ 35%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("12%").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Weekly").length).toBeGreaterThan(0);

    // Anonymous visitors continue to registration with whichever size is selected.
    const selector = within(screen.getByRole("region", { name: "Choose your account size" }));
    expect(selector.getByRole("link", { name: "Buy an Account" })).toHaveAttribute(
      "href",
      "/register",
    );
    await user.click(screen.getByRole("radio", { name: /\$25,000/ }));
    expect(selector.getByText("$25,000 account")).toBeVisible();
    expect(selector.getByRole("link", { name: "Buy an Account" })).toHaveAttribute(
      "href",
      "/register",
    );
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/challenge-products",
      expect.objectContaining({ credentials: "include", method: "GET" }),
    );
  });

  it("preserves monetary decimal strings beyond JavaScript's safe integer range", async () => {
    mockApi({ products: [{ ...product, basePrice: "9007199254740993.10" }] });
    renderLanding();

    expect((await screen.findAllByText("$9,007,199,254,740,993.10")).length).toBeGreaterThan(0);
  });

  it("sends a signed-in visitor to checkout for the selected live product", async () => {
    const user = userEvent.setup();
    mockApi({ products: [SIZE_25K, product], signedIn: true });
    renderLanding();

    const banner = screen.getByRole("banner");
    await waitFor(() =>
      expect(within(banner).getByRole("link", { name: "Dashboard" })).toHaveAttribute(
        "href",
        "/app",
      ),
    );
    expect(within(banner).queryByRole("link", { name: "Create account" })).not.toBeInTheDocument();
    const hero = screen.getByRole("heading", { level: 1 }).closest("section") as HTMLElement;
    expect(within(hero).getByRole("link", { name: "Buy an Account" })).toHaveAttribute(
      "href",
      "/app/challenges",
    );

    const selector = within(
      await screen.findByRole("region", { name: "Choose your account size" }),
    );
    expect(selector.getByRole("link", { name: "Buy an Account" })).toHaveAttribute(
      "href",
      `/app/challenges/${product.id}/checkout`,
    );
    await user.click(screen.getByRole("radio", { name: /\$25,000/ }));
    expect(selector.getByRole("link", { name: "Buy an Account" })).toHaveAttribute(
      "href",
      `/app/challenges/${SIZE_25K.id}/checkout`,
    );
  });

  it("offers only purchasable, current weekly tiers", async () => {
    const soldOut = {
      ...SIZE_25K,
      id: "77d335d7-2502-43e7-9df9-cba98779e635",
      accountSize: "50000.00000000",
      inventory: {
        mode: "LIMITED",
        availableQuantity: 0,
        lowStock: false,
        soldOut: true,
        reservationDurationMinutes: 10,
      },
    } as const;
    const oneTime = {
      ...product,
      id: "obsolete-one-time",
      accountSize: "100000.00000000",
      billingFrequency: "ONE_TIME",
    } as const;
    mockApi({ products: [soldOut, oneTime, product] });
    renderLanding();

    await screen.findByRole("radio", { name: /\$10,000/ });
    expect(screen.queryByRole("radio", { name: /\$50,000/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /\$100,000/ })).not.toBeInTheDocument();
    expect(screen.getByText(/some account sizes are currently unavailable/i)).toBeVisible();
  });

  it("shows an accessible loading state while the hero stays usable", () => {
    mockApi({ products: "pending" });
    renderLanding();

    expect(screen.getByRole("status")).toHaveTextContent("Loading challenge accounts");
    expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("renders a neutral empty catalog", async () => {
    mockApi({ products: [] });
    renderLanding();

    expect(await screen.findByText("No challenges are currently available")).toBeVisible();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
  });

  it("keeps the page usable on catalog network failure and retries", async () => {
    const user = userEvent.setup();
    let catalogCalls = 0;
    const fetchSpy = vi.fn<typeof fetch>((input) => {
      if (urlOf(input).endsWith("/api/v1/me")) {
        return Promise.resolve(jsonResponse({ error: {} }, { status: 401 }));
      }
      catalogCalls += 1;
      return catalogCalls === 1
        ? Promise.reject(new TypeError("offline"))
        : Promise.resolve(jsonResponse({ data: [product], meta: { requestId: "retry" } }));
    });
    vi.stubGlobal("fetch", fetchSpy);
    renderLanding();

    expect(await screen.findByText("Challenge catalog unavailable")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("The rest of the page remains available.");
    expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("radio", { name: /\$10,000/ })).toBeChecked();
    expect(catalogCalls).toBe(2);
  });

  it("expands a factual FAQ answer and exposes its state", async () => {
    const user = userEvent.setup();
    mockApi({ products: [] });
    renderLanding();

    const question = screen.getByRole("button", { name: "Where can I see the loss limits?" });
    expect(question).toHaveAttribute("aria-expanded", "false");
    await user.click(question);
    expect(question).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/daily loss and maximum drawdown limits/i)).toBeVisible();
  });
});
