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
  model: "PIPZORA_DELTA",
  modelId: "PIPZORA_DELTA",
  modelName: "Pipzora Delta",
  modelNumber: 9,
  structuralType: "TWO_STEP",
  stepCount: 2,
  productVersion: 3,
  accountSize: "10000.00000000",
  basePrice: "15.00000000",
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
  consistencyPercent: "20.00000000",
  durationDays: 30,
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
      profitTargetPercent: "7.50000000",
      minimumTradingDays: 0,
      requiredProfitableDays: 0,
      requiredGreenDays: 0,
      qualifyingDayPercent: null,
      requiredProfitableWeeks: 0,
      qualifyingWeekPercent: null,
    },
    {
      phaseNumber: 2,
      profitTargetPercent: "7.50000000",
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

  it("renders the complete public page and its primary navigation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ data: [], meta: { requestId: "1" } })),
    );

    renderLanding();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "A HIGHERSTANDARDFOR TRADERS.",
    );
    expect(screen.getByRole("navigation", { name: "Public navigation" })).toBeInTheDocument();
    expect(
      within(screen.getByRole("banner")).getByRole("link", { name: "PIPZORA home" }),
    ).toHaveTextContent("PIPZORA");
    expect(
      within(screen.getByRole("banner")).getByRole("link", { name: "View Programs" }),
    ).toHaveAttribute("href", "#programs");
    expect(
      screen.getByRole("heading", { level: 2, name: /find your starting point/i }),
    ).toBeInTheDocument();
    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("link", { name: "PIPZORA home" })).toHaveTextContent("PIPZORA");
    expect(footer).toHaveTextContent("Clear objectives.");
    expect(document.title).toBe("PIPZORA — A Higher Standard for Traders");
    expect(document.body).not.toHaveTextContent(/[®™]/);
    await screen.findByText("No challenges are currently available");
  });

  it("opens accessible mobile navigation", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ data: [], meta: { requestId: "2" } })),
    );
    renderLanding();

    await user.click(screen.getByRole("button", { name: "Open navigation" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "Mobile public navigation" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Navigate PIPZORA" })).toBeInTheDocument();
  });

  it("expands a factual FAQ answer and exposes its state", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse({ data: [], meta: { requestId: "faq" } })),
    );
    renderLanding();

    const question = screen.getByRole("button", { name: "Where can I see the loss limits?" });
    expect(question).toHaveAttribute("aria-expanded", "false");
    await user.click(question);
    expect(question).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/daily loss and maximum drawdown limits/i)).toBeVisible();
  });

  it("keeps the landing compatible with dark and light themes", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse({ data: [product], meta: { requestId: "3" } })),
    );
    renderLanding();

    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(await screen.findByRole("heading", { name: "Pipzora Delta" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    expect(
      within(screen.getByRole("banner")).getByRole("link", { name: "PIPZORA home" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Pipzora Delta" })).toBeVisible();
  });

  it("shows challenge-product loading state", () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockReturnValue(new Promise(() => undefined)));
    renderLanding();

    expect(screen.getByRole("status")).toHaveTextContent("Loading challenge products");
  });

  it("renders only challenge-product fields returned by the API", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [product], meta: { requestId: "4" } }));
    vi.stubGlobal("fetch", fetchSpy);
    renderLanding();

    expect(await screen.findByRole("heading", { level: 3, name: "Pipzora Delta" })).toBeVisible();
    expect(screen.getByText("USD 10,000.00")).toBeVisible();
    expect(screen.getByText("USD 15.00")).toBeVisible();
    expect(screen.getByText("Accounts available")).toBeVisible();
    expect(screen.getByText("10-minute checkout hold.")).toBeVisible();
    expect(screen.getByText("2%", { selector: "dd" })).toBeVisible();
    expect(screen.getByText("4%", { selector: "dd" })).toBeVisible();
    expect(screen.getByText("≤ 20%", { selector: "dd" })).toBeVisible();
    expect(screen.getAllByText("30 days")).toHaveLength(3);
    expect(screen.getAllByText("7.5%")).toHaveLength(2);
    expect(screen.getByText("Day-count gate")).toBeVisible();
    await user.click(screen.getByText("All trading conditions"));
    expect(
      screen.getByText(
        "EA / bots, Scalping, Swing trading, Overnight holding, Weekend holding, Copy trading",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(/3 min before\/after via Forex Factory; breach after 2 strikes/i),
    ).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/challenge-products",
      expect.objectContaining({ credentials: "include", method: "GET" }),
    );
  });

  it("shows model-specific phase timing and qualification gates", async () => {
    const vector = {
      ...product,
      id: "77d335d7-2502-43e7-9df9-cba98779e632",
      model: "PIPZORA_VECTOR",
      modelId: "PIPZORA_VECTOR",
      modelName: "Pipzora Vector",
      modelNumber: 3,
      structuralType: "ONE_STEP",
      stepCount: 1,
      consistencyPercent: "25.00000000",
      durationDays: 45,
      phases: [
        {
          phaseNumber: 1,
          profitTargetPercent: "8.00000000",
          minimumTradingDays: 20,
          requiredProfitableDays: 0,
          requiredGreenDays: 12,
          qualifyingDayPercent: "0.30000000",
          requiredProfitableWeeks: 0,
          qualifyingWeekPercent: null,
        },
      ],
    } as const;
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(jsonResponse({ data: [vector], meta: { requestId: "rules" } })),
    );
    renderLanding();

    const heading = await screen.findByRole("heading", { name: "Pipzora Vector" });
    const card = heading.closest('[data-slot="card"]');
    expect(card).not.toBeNull();
    const rules = within(card as HTMLElement);
    expect(rules.getByText("≤ 25%", { selector: "dd" })).toBeVisible();
    expect(rules.getAllByText("45 days")).toHaveLength(2);
    expect(rules.getByText("20", { selector: "strong" })).toBeVisible();
    expect(rules.getByText("12 green days at ≥ 0.3%")).toBeVisible();
  });

  it("preserves monetary decimal strings beyond JavaScript's safe integer range", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse({
          data: [
            {
              ...product,
              accountSize: "9007199254740993.00",
              basePrice: "9007199254740993.10",
            },
          ],
          meta: { requestId: "exact-decimals" },
        }),
      ),
    );
    renderLanding();

    expect(await screen.findByText("USD 9,007,199,254,740,993.00")).toBeVisible();
    expect(screen.getByText("USD 9,007,199,254,740,993.10")).toBeVisible();
  });

  it("filters live cards by step count and canonical account size", async () => {
    const user = userEvent.setup();
    const pulse = {
      ...product,
      id: "77d335d7-2502-43e7-9df9-cba98779e631",
      model: "PIPZORA_PULSE",
      modelId: "PIPZORA_PULSE",
      modelName: "Pipzora Pulse",
      modelNumber: 1,
      structuralType: "ONE_STEP",
      stepCount: 1,
      accountSize: "5000.00000000",
      basePrice: "10.00000000",
      phases: [{ phaseNumber: 1, profitTargetPercent: "15.00000000" }],
    } as const;
    const ascend = {
      ...product,
      id: "77d335d7-2502-43e7-9df9-cba98779e633",
      model: "PIPZORA_ASCEND",
      modelId: "PIPZORA_ASCEND",
      modelName: "Pipzora Ascend",
      modelNumber: 17,
      structuralType: "THREE_STEP",
      stepCount: 3,
      phases: [
        { phaseNumber: 1, profitTargetPercent: "6.00000000" },
        { phaseNumber: 2, profitTargetPercent: "6.00000000" },
        { phaseNumber: 3, profitTargetPercent: "6.00000000" },
      ],
    } as const;
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          jsonResponse({ data: [pulse, product, ascend], meta: { requestId: "filters" } }),
        ),
    );
    renderLanding();

    expect(await screen.findByText("3 of 3 challenge options shown")).toBeVisible();
    await user.click(screen.getByRole("radio", { name: "1 step" }));
    expect(screen.getByRole("heading", { name: "Pipzora Pulse" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Pipzora Delta" })).not.toBeInTheDocument();
    expect(screen.getByText("1 of 3 challenge options shown")).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "All steps" }));
    await user.click(screen.getByRole("radio", { name: "$10K" }));
    expect(screen.getByRole("heading", { name: "Pipzora Delta" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Pipzora Ascend" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Pipzora Pulse" })).not.toBeInTheDocument();
    expect(screen.getByText("2 of 3 challenge options shown")).toBeVisible();
  });

  it("renders backend inventory states and disables unavailable cards", async () => {
    const limited = {
      ...product,
      id: "77d335d7-2502-43e7-9df9-cba98779e634",
      modelName: "Pipzora Delta Limited",
      inventory: {
        mode: "LIMITED",
        availableQuantity: 3,
        lowStock: true,
        soldOut: false,
        reservationDurationMinutes: 10,
      },
    } as const;
    const soldOut = {
      ...product,
      id: "77d335d7-2502-43e7-9df9-cba98779e635",
      modelName: "Pipzora Delta Sold Out",
      inventory: {
        mode: "LIMITED",
        availableQuantity: 0,
        lowStock: false,
        soldOut: true,
        reservationDurationMinutes: 10,
      },
    } as const;
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          jsonResponse({ data: [limited, soldOut], meta: { requestId: "inventory" } }),
        ),
    );
    renderLanding();

    expect(await screen.findByText("Only 3 left")).toBeVisible();
    const soldOutHeading = screen.getByRole("heading", { name: "Pipzora Delta Sold Out" });
    const soldOutCard = soldOutHeading.closest('[data-slot="card"]');
    expect(soldOutCard).not.toBeNull();
    expect(within(soldOutCard as HTMLElement).getByText("Sold out")).toBeVisible();
    expect(
      within(soldOutCard as HTMLElement).getByRole("button", { name: "Not available" }),
    ).toBeDisabled();
  });

  it("renders a neutral empty catalog", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ data: [], meta: { requestId: "5" } })),
    );
    renderLanding();

    expect(await screen.findByText("No challenges are currently available")).toBeVisible();
    expect(screen.queryByText("$25K")).not.toBeInTheDocument();
  });

  it("keeps the page usable on challenge network failure and retries", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(jsonResponse({ data: [], meta: { requestId: "6" } }));
    vi.stubGlobal("fetch", fetchSpy);
    renderLanding();

    expect(await screen.findByText("Challenge catalog unavailable")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("No challenges are currently available")).toBeVisible();
  });
});
