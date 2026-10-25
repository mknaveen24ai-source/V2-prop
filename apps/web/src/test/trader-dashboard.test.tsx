import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TraderShellRoute } from "../routes/trader-shell-route";

const CHALLENGE_A = "10000000-0000-4000-8000-000000000001";
const CHALLENGE_B = "10000000-0000-4000-8000-000000000002";

const trader = {
  displayNumber: "1042",
  email: "avery@example.test",
  status: "ACTIVE",
  profile: {
    firstName: "Avery",
    lastName: "Stone",
    countryCode: "IN",
    marketingConsent: false,
  },
  accountSummary: {
    tradingAccounts: 2,
    activeChallenges: 1,
    fundedAccounts: 0,
    openSupportTickets: 1,
  },
};

function challengeSummary(id: string, displayId: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    challengeOrderId: `order-${id}`,
    model: "ONE_STEP",
    accountSize: "100000.00000000",
    productVersion: 3,
    status: "ACTIVE",
    currentPhase: 1,
    displayId,
    createdAt: "2026-09-01T00:00:00.000Z",
    completedAt: null,
    failedAt: null,
    ...overrides,
  };
}

function challengeDetail(
  summary: ReturnType<typeof challengeSummary>,
  overrides: Record<string, unknown> = {},
) {
  const phaseId = `20000000-0000-4000-8000-${summary.id.slice(-12)}`;
  const attemptId = `30000000-0000-4000-8000-${summary.id.slice(-12)}`;
  return {
    ...summary,
    phases: [
      {
        id: phaseId,
        challengeId: summary.id,
        phase: 1,
        status: "ACTIVE",
        profitTargetPercent: "12.00000000",
        createdAt: "2026-09-01T00:00:00.000Z",
        completedAt: null,
        currentAttempt: {
          id: attemptId,
          attempt: 1,
          displayId: summary.displayId,
          status: "ACTIVE",
          startedAt: "2026-09-02T00:00:00.000Z",
          deadlineAt: "2026-10-02T00:00:00.000Z",
          completedAt: null,
          failedAt: null,
          failureReason: null,
        },
      },
    ],
    purchaseSource: {
      type: "CHALLENGE_PURCHASE",
      publicOrderId: "ORDER-1042",
      publicCheckoutId: "CHECKOUT-1042",
      promotionType: "NONE",
    },
    progressSummary: {
      phaseId,
      attemptId,
      displayId: summary.displayId,
      status: "ACTIVE",
      startedAt: "2026-09-02T00:00:00.000Z",
      deadlineAt: "2026-10-02T00:00:00.000Z",
      target: {
        requiredPercent: "12.00000000",
        requiredNetProfit: "12000.00000000",
        currentNetProfit: "4200.12500000",
        currentEquity: "102400.50000000",
        targetEquity: "112000.00000000",
        reached: false,
      },
      consistency: {
        currentPercent: "12.50000000",
        requiredMaximumPercent: "35.00000000",
        compliant: true,
      },
      scalping: {
        currentPercent: "8.25000000",
        requiredMaximumPercent: "20.00000000",
        completionHold: false,
      },
      dailyLoss: {
        reference: "103000.00000000",
        floor: "100940.00000000",
        equity: "102400.50000000",
        remainingBuffer: "1460.50000000",
        brokerDay: "2026-09-15",
        source: "UTC_DAY_OPEN",
      },
      maximumDrawdown: {
        type: "TRAILING_BALANCE",
        reference: "104000.00000000",
        floor: "99840.00000000",
        equity: "102400.50000000",
        remainingBuffer: "2560.50000000",
      },
      warnings: 1,
      completion: {
        targetReached: false,
        eligibleForAdminReview: false,
        holdReasons: [],
      },
    },
    reviewStatus: {
      status: "NOT_REQUESTED",
      requestedAt: null,
      decision: null,
      reviewedAt: null,
    },
    resetAvailability: {
      available: false,
      activeOrderStatus: null,
    },
    ...overrides,
  };
}

const summaryA = challengeSummary(CHALLENGE_A, "1S1P001042");
const summaryB = challengeSummary(CHALLENGE_B, "1S1P001043", {
  model: "ONE_STEP",
  currentPhase: 1,
});
const detailA = challengeDetail(summaryA);
const detailB = challengeDetail(summaryB, {
  progressSummary: {
    ...challengeDetail(summaryB).progressSummary,
    displayId: "1S1P001043",
    target: {
      requiredPercent: "12.00000000",
      requiredNetProfit: "12000.00000000",
      currentNetProfit: "1000.00000000",
      currentEquity: "101000.00000000",
      targetEquity: "112000.00000000",
      reached: false,
    },
  },
});

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

function success(data: unknown): Response {
  return jsonResponse({ data, meta: { requestId: "dashboard-test" } });
}

function failure(status: number, code: string): Response {
  return jsonResponse(
    {
      error: {
        code,
        message: status === 401 ? "Authentication is required" : "Service unavailable",
      },
      meta: { requestId: "dashboard-error" },
    },
    { status },
  );
}

type RouteResult = Response | (() => Promise<Response>);

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function installFetch(overrides: Readonly<Record<string, RouteResult>> = {}) {
  const routes: Record<string, RouteResult> = {
    "/api/v1/me": success(trader),
    "/api/v1/challenges": success([summaryA]),
    [`/api/v1/challenges/${CHALLENGE_A}`]: success(detailA),
    [`/api/v1/challenges/${CHALLENGE_B}`]: success(detailB),
    ...overrides,
  };
  const fetchSpy = vi.fn<typeof fetch>().mockImplementation((input) => {
    const url = requestUrl(input);
    const route = routes[new URL(url, "https://web.example.test").pathname];
    if (route === undefined) throw new Error(`Unmocked request: ${url}`);
    return typeof route === "function" ? route() : Promise.resolve(route.clone());
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

function pendingResponse(): () => Promise<Response> {
  return () => new Promise<Response>(() => undefined);
}

function renderDashboard(initialEntry = "/app") {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/app" element={<TraderShellRoute />} />
            <Route path="/login" element={<h1>Login destination</h1>} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("authenticated trader dashboard", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  });

  it("does not infer unlimited from an unstarted finite account's absent deadline", async () => {
    installFetch({
      [`/api/v1/challenges/${CHALLENGE_A}`]: success(
        challengeDetail(summaryA, {
          progressSummary: {
            ...detailA.progressSummary,
            startedAt: null,
            deadlineAt: null,
            evaluationDurationUnlimited: false,
          },
        }),
      ),
    });
    renderDashboard();
    expect(await screen.findByText("Deadline")).toBeVisible();
    expect(screen.queryByText("Unlimited")).not.toBeInTheDocument();
  });

  it("shows unlimited duration without an evaluation countdown", async () => {
    installFetch({
      [`/api/v1/challenges/${CHALLENGE_A}`]: success(
        challengeDetail(summaryA, {
          progressSummary: {
            ...detailA.progressSummary,
            deadlineAt: null,
            evaluationDurationUnlimited: true,
          },
        }),
      ),
    });
    renderDashboard();
    expect(await screen.findByText("Unlimited")).toBeVisible();
    expect(screen.getByText("Evaluation Duration")).toBeVisible();
    expect(screen.queryByText("Deadline")).not.toBeInTheDocument();
    expect(
      screen.getByText(
        "No maximum time limit. Keep your weekly subscription active to continue trading.",
      ),
    ).toBeVisible();
  });

  it("renders the authenticated shell while session bootstrap is loading", () => {
    installFetch({
      "/api/v1/me": pendingResponse(),
      "/api/v1/challenges": pendingResponse(),
    });
    renderDashboard();

    expect(screen.getByLabelText("Loading trader dashboard")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Prop Venturas home" })).toHaveLength(1);
    expect(
      screen.getByRole("navigation", { name: "Trader navigation", hidden: true }),
    ).toBeInTheDocument();
    expect(document.title).toBe("Trader Dashboard — Prop Venturas");
  });

  it("redirects an unauthenticated /app request to login", async () => {
    installFetch({
      "/api/v1/me": failure(401, "AUTHENTICATION_REQUIRED"),
      "/api/v1/challenges": failure(401, "AUTHENTICATION_REQUIRED"),
    });
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "Login destination" })).toBeVisible();
  });

  it("keeps a recoverable session server error inside the dashboard shell", async () => {
    installFetch({ "/api/v1/me": failure(503, "SERVICE_UNAVAILABLE") });
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "Dashboard unavailable" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Login destination" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  it("loads the authenticated identity, real challenge progress, and account metrics", async () => {
    const fetchSpy = installFetch();
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "Trader dashboard" })).toBeVisible();
    expect(screen.getAllByText("Avery Stone").length).toBeGreaterThan(0);
    expect(screen.getAllByText("avery@example.test").length).toBeGreaterThan(0);
    expect(await screen.findByRole("heading", { name: "One-step challenge" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Account overview" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Risk envelope" })).toBeVisible();
    expect(screen.getByText("Current equity")).toBeVisible();
    expect(screen.getByText("Target equity")).toBeVisible();
    expect(screen.getByText("112,000.00")).toBeVisible();
    expect(screen.getAllByText("102,400.50").length).toBeGreaterThan(0);

    const identityCall = fetchSpy.mock.calls.find(([input]) =>
      requestUrl(input).endsWith("/api/v1/me"),
    );
    expect(identityCall?.[1]).toEqual(
      expect.objectContaining({ credentials: "include", method: "GET" }),
    );
  });

  it.each([
    ["TWO_STEP", "Two-step"],
    ["THREE_STEP", "Three-step"],
  ])("preserves purchased historical %s account display", async (model, label) => {
    // Historical read fixtures do not make retired products available for sale.
    const historical = challengeSummary(CHALLENGE_A, "HISTORICAL-1042", { model });
    installFetch({
      "/api/v1/challenges": success([historical]),
      [`/api/v1/challenges/${CHALLENGE_A}`]: success(challengeDetail(historical)),
    });
    renderDashboard();

    expect(await screen.findByRole("heading", { name: `${label} challenge` })).toBeVisible();
    expect(screen.getByText("112,000.00")).toBeVisible();
    expect(screen.getAllByText("HISTORICAL-1042").length).toBeGreaterThan(0);
  });

  it("shows an intentional challenge loading state after identity resolves", async () => {
    installFetch({ "/api/v1/challenges": pendingResponse() });
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "Trader dashboard" })).toBeVisible();
    expect(screen.getByLabelText("Loading challenge overview")).toBeInTheDocument();
    expect(screen.getByLabelText("Loading account overview")).toBeInTheDocument();
  });

  it("renders challenge and account empty states without zero-value placeholders", async () => {
    installFetch({ "/api/v1/challenges": success([]) });
    renderDashboard();

    expect(await screen.findByText("No challenges yet")).toBeVisible();
    expect(screen.getByText("No challenge-linked account details")).toBeVisible();
    expect(screen.getByRole("link", { name: /Explore challenges/i })).toHaveAttribute(
      "href",
      "/app/challenges",
    );
    expect(document.body).not.toHaveTextContent("NaN");
    expect(document.body).not.toHaveTextContent("undefined");
  });

  it("renders distinct challenge and account failures for a list error", async () => {
    installFetch({ "/api/v1/challenges": failure(503, "SERVICE_UNAVAILABLE") });
    renderDashboard();

    expect(
      await screen.findByRole("heading", { name: "Challenge data unavailable" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Account data unavailable" })).toBeVisible();
    expect(
      screen.getAllByText(
        "No account values were substituted. Retry when the service is available.",
      ),
    ).toHaveLength(2);
  });

  it("distinguishes a dashboard-data 401 without treating it as the session bootstrap result", async () => {
    installFetch({ "/api/v1/challenges": failure(401, "AUTHENTICATION_REQUIRED") });
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "Trader dashboard" })).toBeVisible();
    expect(screen.getAllByText("Sign-in required")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "Return to sign in" })).toHaveLength(2);
    expect(screen.queryByRole("heading", { name: "Login destination" })).not.toBeInTheDocument();
  });

  it("keeps account and challenge skeletons visible while selected detail loads", async () => {
    installFetch({ [`/api/v1/challenges/${CHALLENGE_A}`]: pendingResponse() });
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "Trader dashboard" })).toBeVisible();
    expect(await screen.findByLabelText("Loading challenge overview")).toBeInTheDocument();
    expect(screen.getByLabelText("Loading account overview")).toBeInTheDocument();
  });

  it("renders a real empty account state when progressSummary is null", async () => {
    installFetch({
      [`/api/v1/challenges/${CHALLENGE_A}`]: success(
        challengeDetail(summaryA, { progressSummary: null }),
      ),
    });
    renderDashboard();

    expect(await screen.findByText("No current account metrics")).toBeVisible();
    expect(screen.getByText("No current challenge progress")).toBeVisible();
    expect(
      screen.getByText("No current risk metrics are exposed for this challenge."),
    ).toBeVisible();
  });

  it("renders recoverable selected-detail failures in both relevant surfaces", async () => {
    installFetch({
      [`/api/v1/challenges/${CHALLENGE_A}`]: failure(503, "SERVICE_UNAVAILABLE"),
    });
    renderDashboard();

    expect(
      await screen.findByRole("heading", { name: "Challenge details unavailable" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Account details unavailable" })).toBeVisible();
  });

  it("switches multiple challenge-linked account contexts without mutating backend state", async () => {
    const user = userEvent.setup();
    const fetchSpy = installFetch({ "/api/v1/challenges": success([summaryA, summaryB]) });
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "One-step challenge" })).toBeVisible();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Account context" }),
      CHALLENGE_B,
    );

    expect(await screen.findByRole("heading", { name: "One-step challenge" })).toBeVisible();
    expect(screen.getAllByText("1S1P001043").length).toBeGreaterThan(0);
    const detailCalls = fetchSpy.mock.calls.filter(([input]) =>
      requestUrl(input).includes("/api/v1/challenges/"),
    );
    expect(detailCalls.some(([input]) => requestUrl(input).endsWith(CHALLENGE_B))).toBe(true);
    expect(detailCalls.every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("renders large financial decimals exactly without floating-point coercion", async () => {
    const exactSummary = challengeSummary(CHALLENGE_A, "1S1P001042", {
      accountSize: "900719925474099312345.12000000",
    });
    const exactDetail = challengeDetail(exactSummary);
    exactDetail.progressSummary.target.currentEquity = "900719925474099312345.12345678";
    installFetch({
      "/api/v1/challenges": success([exactSummary]),
      [`/api/v1/challenges/${CHALLENGE_A}`]: success(exactDetail),
    });
    renderDashboard();

    for (const value of await screen.findAllByText("900,719,925,474,099,312,345.12345678")) {
      expect(value).toBeVisible();
    }
    expect(screen.getAllByText("900,719,925,474,099,312,345.12").length).toBeGreaterThan(0);
  });

  it.each(["35.00000000"])("displays the current One-Step consistency limit %s", async (limit) => {
    const summary = challengeSummary(CHALLENGE_A, "1S1P001042", { model: "ONE_STEP" });
    const detail = challengeDetail(summary);
    detail.progressSummary.consistency.requiredMaximumPercent = limit;
    installFetch({
      "/api/v1/challenges": success([summary]),
      [`/api/v1/challenges/${CHALLENGE_A}`]: success(detail),
    });
    renderDashboard();
    expect(await screen.findByText("Maximum 35% · Compliant")).toBeVisible();
  });

  it("retains dashboard content across Midnight Platinum and Obsidian Mint themes", async () => {
    const user = userEvent.setup();
    installFetch();
    renderDashboard();

    expect(await screen.findByRole("heading", { name: "Trader dashboard" })).toBeVisible();
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    await user.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset["theme"]).toBe("light");
    expect(screen.getByRole("heading", { name: "Risk envelope" })).toBeVisible();
  });

  it("uses the theme-aware warning text semantic for completion hold reasons", async () => {
    const heldDetail = {
      ...detailA,
      progressSummary: {
        ...detailA.progressSummary,
        completion: {
          ...detailA.progressSummary.completion,
          holdReasons: ["SCALPING_COMPLETION_HOLD"],
        },
      },
    };
    installFetch({ [`/api/v1/challenges/${CHALLENGE_A}`]: success(heldDetail) });
    renderDashboard();

    expect(await screen.findByText("Scalping Completion Hold")).toHaveClass("text-warning-text");
  });

  it("opens the mobile navigation sheet, closes on Escape, and restores focus", async () => {
    const user = userEvent.setup();
    installFetch();
    renderDashboard();
    await screen.findByRole("heading", { name: "Trader dashboard" });
    const trigger = screen.getByRole("button", { name: "Open navigation" });

    await user.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Trader navigation" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Mobile trader navigation" })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Trader navigation" })).not.toBeInTheDocument(),
    );
    expect(trigger).toHaveFocus();
  });

  it("uses working quick-action destinations and never renders prohibited fake surfaces", async () => {
    installFetch();
    renderDashboard();
    await screen.findByRole("heading", { name: "Trader dashboard" });

    expect(screen.getByRole("link", { name: "View challenges" })).toHaveAttribute(
      "href",
      "#challenges",
    );
    expect(screen.getByRole("link", { name: "View account" })).toHaveAttribute("href", "#accounts");
    expect(
      screen
        .getAllByRole("link", { name: "Support", hidden: true })
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/app/support", "/app/support"]);
    expect(document.body).not.toHaveTextContent(
      /recent trades|equity curve|order entry|EURUSD|XAUUSD/i,
    );
    expect(screen.getByRole("link", { name: "Trading", hidden: true })).toHaveAttribute(
      "href",
      "/app/trading",
    );
  });
});
