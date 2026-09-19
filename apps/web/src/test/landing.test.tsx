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
  model: "TWO_STEP",
  productVersion: 3,
  accountSize: "16000.00000000",
  basePrice: "16.00000000",
  currency: "USD",
  dailyLossPercent: "2.00000000",
  maxDrawdownPercent: "4.00000000",
  phaseDurationDays: 30,
  phases: [
    { phase: 1, profitTargetPercent: "7.50000000" },
    { phase: 2, profitTargetPercent: "7.50000000" },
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
      vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ data: [], meta: { requestId: "3" } })),
    );
    renderLanding();

    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    await user.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
    expect(
      within(screen.getByRole("banner")).getByRole("link", { name: "PIPZORA home" }),
    ).toBeVisible();
  });

  it("shows challenge-product loading state", () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockReturnValue(new Promise(() => undefined)));
    renderLanding();

    expect(screen.getByRole("status")).toHaveTextContent("Loading challenge products");
  });

  it("renders only challenge-product fields returned by the API", async () => {
    const fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: [product], meta: { requestId: "4" } }));
    vi.stubGlobal("fetch", fetchSpy);
    renderLanding();

    expect(
      await screen.findByRole("heading", { level: 3, name: "Two-step challenge" }),
    ).toBeVisible();
    expect(screen.getByText("USD 16,000.00000000 account")).toBeVisible();
    expect(screen.getByText("USD 16.00000000")).toBeVisible();
    expect(screen.getByText("2%", { selector: "dd" })).toBeVisible();
    expect(screen.getByText("4%", { selector: "dd" })).toBeVisible();
    expect(screen.getAllByText("7.5% target")).toHaveLength(2);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/challenge-products",
      expect.objectContaining({ credentials: "include", method: "GET" }),
    );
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

    expect(await screen.findByText("USD 9,007,199,254,740,993.00 account")).toBeVisible();
    expect(screen.getByText("USD 9,007,199,254,740,993.10")).toBeVisible();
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
