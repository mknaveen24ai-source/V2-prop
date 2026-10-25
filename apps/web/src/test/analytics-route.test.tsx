import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type {
  TraderAnalytics,
  TraderAnalyticsDailyPoint,
  TraderSymbolCatalogEntry,
  TraderTradingAccount,
} from "@propfirm/contracts/trading";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider, useTheme } from "@propfirm/ui/theme";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app/app";
import { AnalyticsRoute } from "../routes/analytics-route";
import { AnalyticsPnlChart } from "../components/trading/analytics-pnl-chart";
import { formatAnalyticsHoldingDuration } from "../components/trading/analytics-breakdown";
import { createApiClient } from "../lib/api-client";
import { getTraderAnalytics, parseTraderAnalytics } from "../lib/trading-api";
import { toAnalyticsChartPoints } from "../lib/chart-adapter";
import * as chartAdapter from "../lib/chart-adapter";

class ChartResizeObserver implements ResizeObserver {
  readonly callback: ResizeObserverCallback;
  element: Element | null = null;
  observe = vi.fn((element: Element) => {
    this.element = element;
  });
  unobserve = vi.fn();
  disconnect = vi.fn();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    chartObservers.push(this);
  }
}
const chartObservers: ChartResizeObserver[] = [];

const ACCOUNT_ID = "PF-CHALLENGE-1042";
const SECOND_ACCOUNT = "PF-FUNDED-1042";
const trader = {
  displayNumber: "1042",
  email: "avery@example.test",
  status: "ACTIVE",
  profile: { firstName: "Avery", lastName: "Stone", countryCode: "IN" },
  accountSummary: {
    tradingAccounts: 2,
    activeChallenges: 1,
    fundedAccounts: 1,
    openSupportTickets: 0,
  },
};
const account: TraderTradingAccount = {
  publicAccountId: ACCOUNT_ID,
  purpose: "CHALLENGE",
  status: "FAILED",
  currency: "USD",
  accountSize: "100000.00000000",
  context: {
    kind: "CHALLENGE",
    challengeId: "challenge",
    challengeType: "ONE_STEP",
    challengeStatus: "FAILED",
    phaseNumber: 1,
    attemptNumber: 1,
  },
  capabilities: {
    orderTypes: ["MARKET", "LIMIT", "STOP"],
    cancelPendingOrder: true,
    closePosition: true,
    partialClose: true,
  },
};
const secondAccount: TraderTradingAccount = {
  ...account,
  publicAccountId: SECOND_ACCOUNT,
  purpose: "FUNDED",
  status: "LOCKED",
  context: {
    kind: "FUNDED",
    fundedAccountId: "funded",
    mode: "STANDARD",
    status: "LOCKED",
    fundedSize: "100000.00000000",
  },
};
const catalog: readonly TraderSymbolCatalogEntry[] = [
  {
    symbol: "EURUSD",
    digits: 5,
    tickSize: "0.00001",
    assetClass: "FOREX",
    enabled: true,
    orderTypes: ["MARKET"],
  },
  {
    symbol: "XAUUSD",
    digits: 2,
    tickSize: "0.01",
    assetClass: "METAL",
    enabled: true,
    orderTypes: ["MARKET"],
  },
];
// Intentionally distinctive backend rates and averages: rendering must not recalculate them.
const analytics: TraderAnalytics = {
  summary: {
    netRealizedPnl: "1234.12345678",
    grossRealizedPnl: "1300.00000000",
    totalCommission: "60.00000000",
    totalSwap: "5.87654322",
    totalClosedTrades: 4,
    winningTrades: 2,
    losingTrades: 1,
    breakevenTrades: 1,
    winRate: "42.1234",
    averageWin: "1000.12500000",
    averageLoss: "-30.12345678",
    largestWin: "1500.00000000",
    largestLoss: "-30.12345678",
    profitFactor: "1.2345",
    expectancy: "7.01020304",
    averageTradePnl: "7.01020304",
    averageHoldingDurationSeconds: 3600,
    bestTradingDay: { date: "2026-10-01", netRealizedPnl: "1264.24691356" },
    worstTradingDay: { date: "2026-10-05", netRealizedPnl: "-30.12345678" },
  },
  direction: {
    longTrades: 3,
    shortTrades: 1,
    longPnl: "1200.12345678",
    shortPnl: "34.00000000",
    longWinRate: "61.2345",
    shortWinRate: "11.1111",
  },
  daily: [
    {
      date: "2026-10-01",
      netRealizedPnl: "1264.24691356",
      grossRealizedPnl: "1330.00000000",
      tradeCount: 3,
      winningTrades: 2,
      losingTrades: 0,
      breakevenTrades: 1,
    },
    {
      date: "2026-10-05",
      netRealizedPnl: "-30.12345678",
      grossRealizedPnl: null,
      tradeCount: 1,
      winningTrades: 0,
      losingTrades: 1,
      breakevenTrades: 0,
    },
  ],
  symbols: [
    {
      symbol: "XAUUSD",
      tradeCount: 3,
      winningTrades: 2,
      losingTrades: 0,
      breakevenTrades: 1,
      netRealizedPnl: "1264.24691356",
      grossRealizedPnl: "1330.00000000",
      winRate: "66.6667",
      averageTradePnl: "421.4156378533",
      totalVolume: "1.12345678",
    },
    {
      symbol: "EURUSD",
      tradeCount: 1,
      winningTrades: 0,
      losingTrades: 1,
      breakevenTrades: 0,
      netRealizedPnl: "-30.12345678",
      grossRealizedPnl: null,
      winRate: "0.0000",
      averageTradePnl: "-30.12345678",
      totalVolume: "0.50000000",
    },
  ],
};
const empty: TraderAnalytics = {
  summary: {
    netRealizedPnl: "0.00000000",
    grossRealizedPnl: "0.00000000",
    totalCommission: "0.00000000",
    totalSwap: "0.00000000",
    totalClosedTrades: 0,
    winningTrades: 0,
    losingTrades: 0,
    breakevenTrades: 0,
    winRate: null,
    averageWin: null,
    averageLoss: null,
    largestWin: null,
    largestLoss: null,
    profitFactor: null,
    expectancy: null,
    averageTradePnl: null,
    averageHoldingDurationSeconds: null,
    bestTradingDay: null,
    worstTradingDay: null,
  },
  direction: {
    longTrades: 0,
    shortTrades: 0,
    longPnl: "0.00000000",
    shortPnl: "0.00000000",
    longWinRate: null,
    shortWinRate: null,
  },
  daily: [],
  symbols: [],
};

function success(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    headers: { "content-type": "application/json" },
  });
}
function failure(status = 500): Response {
  return new Response(
    JSON.stringify({ error: { code: "UNAVAILABLE", message: "Request failed" } }),
    {
      status,
      headers: { "content-type": "application/json" },
    },
  );
}
function requestUrl(input: RequestInfo | URL): URL {
  return new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    "https://web.example.test",
  );
}
type AnalyticsHandler = (url: URL, init?: RequestInit) => Response | Promise<Response>;
function installFetch(
  options: Readonly<{
    data?: TraderAnalytics;
    accounts?: readonly TraderTradingAccount[];
    analytics?: AnalyticsHandler;
    session?: () => Response | Promise<Response>;
    bootstrap?: () => Response | Promise<Response>;
  }> = {},
) {
  const fetchSpy = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = requestUrl(input);
    if (url.pathname === "/api/v1/me") return options.session?.() ?? success(trader);
    if (url.pathname === "/api/v1/trading/accounts")
      return options.bootstrap?.() ?? success(options.accounts ?? [account]);
    if (url.pathname === "/api/v1/trading/symbols") return success(catalog);
    if (url.pathname.endsWith("/analytics"))
      return options.analytics?.(url, init) ?? success(options.data ?? analytics);
    throw new Error(`Unexpected request: ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}
function analyticsCalls(fetchSpy: ReturnType<typeof installFetch>) {
  return fetchSpy.mock.calls
    .map(([input, init]) => ({ url: requestUrl(input), init }))
    .filter(({ url }) => url.pathname.endsWith("/analytics"));
}
function renderPage(fullApp = false) {
  return render(
    <ThemeProvider storageKey="analytics-theme">
      <TooltipProvider>
        <MemoryRouter initialEntries={["/app/analytics"]}>
          {fullApp ? (
            <App />
          ) : (
            <Routes>
              <Route path="/app/analytics" element={<AnalyticsRoute />} />
              <Route path="/login" element={<h1>Sign in</h1>} />
              <Route path="/app/trading" element={<h1>Trading terminal</h1>} />
            </Routes>
          )}
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
function ready() {
  return screen.findByRole("table", { name: "Symbol performance" }, { timeout: 4000 });
}
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<Value>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function mutate(path: readonly string[], replacement: unknown): unknown {
  const copy = structuredClone(analytics) as unknown as Record<string, unknown>;
  let target = copy;
  for (const key of path.slice(0, -1)) target = target[key] as Record<string, unknown>;
  target[path.at(-1)!] = replacement;
  return copy;
}

beforeEach(() => {
  vi.clearAllMocks();
  chartObservers.length = 0;
  vi.stubGlobal("ResizeObserver", ChartResizeObserver);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const chart = this.closest('[data-slot="chart"]');
    return chart === null
      ? new DOMRect()
      : new DOMRect(0, 0, 800, chart.closest('[role="img"]') === null ? 288 : 12);
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.closest('[data-slot="chart"]') === null ? 0 : 800;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.closest('[data-slot="chart"]') === null ? 0 : 288;
  });
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Analytics route", () => {
  it("registers the sole analytics route, active nav entry, and document title", async () => {
    installFetch();
    renderPage(true);
    await ready();
    expect(screen.getByRole("heading", { level: 1, name: "Analytics" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Analytics", hidden: true })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Analytics", hidden: true })).toHaveAttribute(
      "href",
      "/app/analytics",
    );
    expect(screen.getByRole("link", { name: "Analytics", hidden: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Trading", hidden: true })).not.toHaveAttribute(
      "aria-current",
    );
    expect(document.title).toBe("Analytics — Prop Venturas");
  }, 10_000);
  it("exposes the active Analytics entry in mobile navigation and restores keyboard focus", async () => {
    installFetch();
    renderPage();
    await ready();
    const trigger = screen.getByRole("button", { name: "Open navigation" });
    await userEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "Trader navigation" });
    expect(within(dialog).getByRole("link", { name: "Analytics" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
  it("shows loading skeletons and waits for authentication before bootstrap", async () => {
    const pending = deferred<Response>();
    const fetchSpy = installFetch({ session: () => pending.promise });
    renderPage();
    expect(screen.getByRole("status", { name: "Loading analytics" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(analyticsCalls(fetchSpy)).toHaveLength(0);
    await act(async () => {
      pending.resolve(success(trader));
      await pending.promise;
    });
    await ready();
  });
  it("shows request loading until analytics arrives", async () => {
    const pending = deferred<Response>();
    installFetch({ analytics: () => pending.promise });
    renderPage();
    await screen.findByLabelText("Analytics filters");
    expect(screen.getByRole("status", { name: "Loading analytics" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await act(async () => {
      pending.resolve(success(analytics));
      await pending.promise;
    });
    await ready();
  });
  it("renders the exact empty state and Trading CTA without a chart or KPIs", async () => {
    installFetch({ data: empty });
    renderPage();
    expect(await screen.findByText("No trading analytics yet")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your performance metrics, win rate, and charts will appear here after you close trades.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Performance metrics" })).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="chart"]')).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Trading" })).toHaveAttribute(
      "href",
      "/app/trading",
    );
    await userEvent.click(screen.getByRole("link", { name: "Go to Trading" }));
    expect(await screen.findByRole("heading", { name: "Trading terminal" })).toBeInTheDocument();
  });
  it("does not request analytics for an accountless trader", async () => {
    const fetchSpy = installFetch({ accounts: [] });
    renderPage();
    expect(await screen.findByText("No trading accounts yet")).toBeInTheDocument();
    expect(analyticsCalls(fetchSpy)).toHaveLength(0);
  });
  it("renders exactly six primary cards and uses backend percentages, ratios, and decimals", async () => {
    installFetch();
    renderPage();
    await ready();
    const metrics = screen.getByRole("region", { name: "Performance metrics" });
    expect(
      within(metrics)
        .getAllByRole("heading")
        .map((node) => node.textContent),
    ).toEqual([
      "Net PnL",
      "Win Rate",
      "Profit Factor",
      "Total Trades",
      "Average Trade PnL",
      "Best Day",
    ]);
    expect(within(metrics).getByText("USD 1,234.12345678")).toBeInTheDocument();
    expect(within(metrics).getByText("42.1234%")).toBeInTheDocument();
    expect(within(metrics).getByText("1.2345")).toBeInTheDocument();
    expect(within(metrics).getByText("4")).toBeInTheDocument();
    expect(within(metrics).getByText("USD 7.01020304")).toBeInTheDocument();
    expect(within(metrics).getByText("USD 1,264.24691356")).toBeInTheDocument();
  });
  it.each([
    ["1.00000000", "text-success"],
    ["-1.00000000", "text-danger"],
    ["0.00000000", "text-foreground"],
    ["-0.00000000", "text-foreground"],
    ["0.00000001", "text-success"],
    ["-0.00000001", "text-danger"],
  ] as const)("styles exact PnL %s with %s", async (value, color) => {
    installFetch({
      data: { ...analytics, summary: { ...analytics.summary, netRealizedPnl: value } },
    });
    renderPage();
    await ready();
    expect(within(screen.getByRole("region", { name: "Net PnL" })).getByText(/^USD /)).toHaveClass(
      color,
    );
  });
  it("renders every nullable metric as a dash without inventing zero", async () => {
    installFetch({
      data: {
        ...analytics,
        summary: { ...empty.summary, grossRealizedPnl: null, totalClosedTrades: 4 },
        direction: { ...analytics.direction, longWinRate: null, shortWinRate: null },
      },
    });
    renderPage();
    await ready();
    for (const label of ["Win Rate", "Profit Factor", "Average Trade PnL", "Best Day"]) {
      expect(
        within(screen.getByRole("region", { name: label })).getAllByText("—").length,
      ).toBeGreaterThan(0);
    }
    const details = screen.getByRole("region", { name: "Outcomes and trading days" });
    fireEvent.click(within(details).getByText("Trade statistics"));
    for (const label of [
      "Gross PnL",
      "Average Win",
      "Average Loss",
      "Largest Win",
      "Largest Loss",
      "Expectancy",
      "Best Day",
      "Worst Day",
      "Average Holding Duration",
    ]) {
      expect(within(details).getByText(label).parentElement).toHaveTextContent("—");
    }
    expect(within(screen.getByRole("region", { name: "Long" })).getByText("—")).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Short" })).getByText("—"),
    ).toBeInTheDocument();
  });
  it("shows outcome counts, backend win rate, day extrema, and integer holding duration", async () => {
    installFetch();
    renderPage();
    await ready();
    const summary = screen.getByRole("region", { name: "Outcomes and trading days" });
    expect(within(summary).getByRole("img")).toHaveAttribute(
      "aria-label",
      "2 wins, 1 losses, 1 breakeven trades",
    );
    expect(within(summary).getByText("Wins").parentElement).toHaveTextContent("2");
    expect(within(summary).getByText("Losses").parentElement).toHaveTextContent("1");
    expect(within(summary).getByText("Breakeven").parentElement).toHaveTextContent("1");
    expect(within(summary).getByText("42.1234%")).toBeInTheDocument();
    expect(within(summary).getByText("USD 1,264.24691356")).toBeInTheDocument();
    expect(within(summary).getByText("Worst Day").parentElement).toHaveTextContent(
      "USD -30.12345678",
    );
    expect(within(summary).getByText("2026-10-01 · UTC")).toBeInTheDocument();
    expect(within(summary).getByText("2026-10-05 · UTC")).toBeInTheDocument();
    expect(within(summary).getByText("1h")).toBeInTheDocument();
  });
  it("shows only reported UTC activity days and keeps keyboard tooltip amounts exact", async () => {
    installFetch({
      data: {
        ...analytics,
        daily: [
          { ...analytics.daily[0]!, netRealizedPnl: "9007199254740993.00000001" },
          analytics.daily[1]!,
        ],
      },
    });
    renderPage();
    await ready();
    const activity = screen.getByRole("region", { name: "Trading activity" });
    expect(activity).toHaveTextContent("Twelve weeks through 2026-10-05");
    expect(within(activity).getAllByRole("button")).toHaveLength(2);
    const day = within(activity).getByRole("button", {
      name: "2026-10-01: 3 closed trades, net PnL USD 9,007,199,254,740,993.00000001",
    });
    day.focus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "2026-10-01: 3 closed trades, net PnL USD 9,007,199,254,740,993.00000001",
    );
    expect(within(activity).queryByRole("button", { name: /2026-10-02/ })).not.toBeInTheDocument();
  });
  it("renders both directions using backend counts, win rates, and PnL", async () => {
    installFetch();
    renderPage();
    await ready();
    const long = screen.getByRole("region", { name: "Long" });
    const short = screen.getByRole("region", { name: "Short" });
    expect(within(long).getByText("3")).toBeInTheDocument();
    expect(within(long).getByText("61.2345%")).toBeInTheDocument();
    expect(within(long).getByText("USD 1,200.12345678")).toBeInTheDocument();
    expect(within(short).getByText("1")).toBeInTheDocument();
    expect(within(short).getByText("11.1111%")).toBeInTheDocument();
    expect(within(short).getByText("USD 34.00")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "3 long trades, 1 short trades" })).toBeInTheDocument();
  });
  it("preserves backend symbol ordering and exact values inside a keyboard scrollable semantic table", async () => {
    installFetch();
    renderPage();
    const table = await ready();
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((node) => node.textContent),
    ).toEqual(["Symbol", "Trades", "Win Rate", "Net PnL", "Average Trade", "Volume"]);
    expect(
      within(table)
        .getAllByRole("rowheader")
        .map((node) => node.textContent),
    ).toEqual(["XAUUSD", "EURUSD"]);
    expect(within(table).getByText("66.6667%")).toBeInTheDocument();
    expect(within(table).getByText("0%")).toBeInTheDocument();
    expect(within(table).getByText("USD 421.4156378533")).toBeInTheDocument();
    expect(within(table).getByText("1.12345678")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Scrollable symbol performance" })).toHaveClass(
      "overflow-x-auto",
      "max-w-full",
    );
    expect(screen.getByRole("region", { name: "Scrollable symbol performance" })).toHaveAttribute(
      "tabindex",
      "0",
    );
    expect(within(table).getAllByRole("rowheader")[0]).toHaveClass("sticky", "left-0");
  });
  it("keeps high-precision text exact while the chart receives separate lossy coordinates", async () => {
    const precise = "9007199254740993.00000001";
    installFetch({
      data: {
        ...analytics,
        summary: { ...analytics.summary, netRealizedPnl: precise },
        daily: [{ ...analytics.daily[0]!, netRealizedPnl: precise }],
      },
    });
    renderPage();
    await ready();
    expect(
      within(screen.getByRole("region", { name: "Net PnL" })).getByText(
        "USD 9,007,199,254,740,993.00000001",
      ),
    ).toBeInTheDocument();
    expect(
      toAnalyticsChartPoints([{ ...analytics.daily[0]!, netRealizedPnl: precise }], {
        positive: "success",
        negative: "danger",
        neutral: "neutral",
      })[0]!.value,
    ).toBe(9007199254740994);
    expect(
      within(screen.getByRole("region", { name: "Daily PnL" })).getByText(/Daily net PnL/),
    ).toHaveTextContent("USD 9,007,199,254,740,993.00000001");
    fireEvent.click(screen.getByText("Daily values"));
    expect(
      within(screen.getByRole("table", { name: "Daily PnL values" })).getByText(
        "USD 9,007,199,254,740,993.00000001",
      ),
    ).toBeInTheDocument();
  });
  it.each([
    ["7D", 7],
    ["30D", 30],
    ["90D", 90],
  ] as const)("uses one frozen timestamp for %s preset bounds", async (preset, days) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-07T10:11:12.789Z"));
    const fetchSpy = installFetch();
    renderPage();
    await ready();
    fireEvent.click(screen.getByRole("radio", { name: preset }));
    await ready();
    const query = analyticsCalls(fetchSpy).at(-1)!.url.searchParams;
    expect(query.get("to")).toBe("2026-10-07T10:11:12.789Z");
    expect(query.get("from")).toBe(
      new Date(Date.parse("2026-10-07T10:11:12.789Z") - days * 86_400_000).toISOString(),
    );
    expect(screen.getByRole("radio", { name: preset })).toHaveAttribute("aria-checked", "true");
  });
  it("clears both bounds with All while retaining the symbol filter", async () => {
    const fetchSpy = installFetch();
    renderPage();
    await ready();
    await userEvent.click(screen.getByRole("combobox", { name: "Symbol" }));
    await userEvent.click(screen.getByRole("option", { name: "EURUSD" }));
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: "7D" }));
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: "All" }));
    await ready();
    const query = analyticsCalls(fetchSpy).at(-1)!.url.searchParams;
    expect(query.get("symbol")).toBe("EURUSD");
    expect(query.has("from")).toBe(false);
    expect(query.has("to")).toBe(false);
    expect(screen.getByLabelText("From")).toHaveValue("");
    expect(screen.getByLabelText("To")).toHaveValue("");
  });
  it("captures a fresh single timestamp when the selected preset is clicked again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-07T10:11:12.789Z"));
    const fetchSpy = installFetch();
    renderPage();
    await ready();
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));
    await ready();
    vi.setSystemTime(new Date("2026-10-07T11:11:12.789Z"));
    fireEvent.click(screen.getByRole("radio", { name: "7D" }));
    await ready();
    const calls = analyticsCalls(fetchSpy);
    expect(calls).toHaveLength(3);
    expect(calls.at(-1)!.url.searchParams.get("to")).toBe("2026-10-07T11:11:12.789Z");
    expect(calls.at(-1)!.url.searchParams.get("from")).toBe("2026-09-30T11:11:12.789Z");
    expect(screen.getByRole("radio", { name: "7D" })).toHaveAttribute("aria-checked", "true");
  });
  it("converts custom local date inputs to UTC and clears preset selection", async () => {
    const fetchSpy = installFetch();
    renderPage();
    await ready();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-01T10:30" } });
    await ready();
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-10-06T15:45" } });
    await ready();
    const query = analyticsCalls(fetchSpy).at(-1)!.url.searchParams;
    expect(query.get("from")).toBe(new Date("2026-10-01T10:30").toISOString());
    expect(query.get("to")).toBe(new Date("2026-10-06T15:45").toISOString());
    expect(screen.getByRole("radio", { name: "All" })).toHaveAttribute("aria-checked", "false");
  });
  it("supports keyboard navigation and selection in the range toggle group", async () => {
    const fetchSpy = installFetch();
    renderPage();
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: "7D" }));
    await ready();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "30D" })).toHaveFocus();
    await userEvent.keyboard(" ");
    await ready();
    expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute("aria-checked", "true");
    const query = analyticsCalls(fetchSpy).at(-1)!.url.searchParams;
    expect(Date.parse(query.get("to")!) - Date.parse(query.get("from")!)).toBe(30 * 86_400_000);
  });
  it("prevents an invalid date range request and hides the prior data immediately", async () => {
    const fetchSpy = installFetch();
    renderPage();
    await ready();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-06T12:00" } });
    await ready();
    const count = analyticsCalls(fetchSpy).length;
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-10-01T12:00" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Check the date range");
    expect(screen.getByLabelText("From")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("table", { name: "Symbol performance" })).not.toBeInTheDocument();
    expect(analyticsCalls(fetchSpy)).toHaveLength(count);
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await userEvent.click(screen.getByRole("radio", { name: "All" }));
    await ready();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("changes the symbol without deriving or filtering analytics locally", async () => {
    const pending = deferred<Response>();
    let calls = 0;
    const fetchSpy = installFetch({
      analytics: () => (++calls === 1 ? success(analytics) : pending.promise),
    });
    renderPage();
    await ready();
    await userEvent.click(screen.getByRole("combobox", { name: "Symbol" }));
    await userEvent.click(screen.getByRole("option", { name: "EURUSD" }));
    expect(screen.queryByRole("table", { name: "Symbol performance" })).not.toBeInTheDocument();
    expect(analyticsCalls(fetchSpy).at(-1)!.url.searchParams.get("symbol")).toBe("EURUSD");
    await act(async () => {
      pending.resolve(success(analytics));
      await pending.promise;
    });
    await ready();
  });
  it("refreshes with a new request, invalidates the old display, and cleans up its chart", async () => {
    const pending = deferred<Response>();
    let calls = 0;
    const fetchSpy = installFetch({
      analytics: () => (++calls === 1 ? success(analytics) : pending.promise),
    });
    renderPage();
    await ready();
    const observer = chartObservers.find(
      (item) => item.element?.closest('[aria-label="Daily PnL"]') !== null,
    )!;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(screen.queryByRole("region", { name: "Performance metrics" })).not.toBeInTheDocument();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-slot="chart"]')).not.toBeInTheDocument();
    expect(analyticsCalls(fetchSpy)).toHaveLength(2);
    await act(async () => {
      pending.resolve(success(analytics));
      await pending.promise;
    });
    await ready();
  });
  it("shows an API alert and retries the same selection", async () => {
    let calls = 0;
    const fetchSpy = installFetch({
      analytics: () => (++calls === 1 ? failure() : success(analytics)),
    });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Analytics unavailable");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await ready();
    expect(analyticsCalls(fetchSpy)).toHaveLength(2);
    expect(analyticsCalls(fetchSpy)[0]!.url.href).toBe(analyticsCalls(fetchSpy)[1]!.url.href);
  });
  it("retries failed account bootstrap without requesting analytics early", async () => {
    let calls = 0;
    const fetchSpy = installFetch({
      bootstrap: () => (++calls === 1 ? failure() : success([account])),
    });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Trading accounts unavailable");
    expect(analyticsCalls(fetchSpy)).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "Retry accounts" }));
    await ready();
  });
  it("redirects an expired analytics session using the established session boundary", async () => {
    installFetch({ analytics: () => failure(401) });
    renderPage();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });
  it("rejects numeric financial responses visibly", async () => {
    installFetch({ analytics: () => success(mutate(["summary", "netRealizedPnl"], 1234)) });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("Analytics unavailable");
    expect(screen.queryByRole("region", { name: "Performance metrics" })).not.toBeInTheDocument();
  });
  it("switches accounts immediately, aborts A, and ignores its late response after B is ready", async () => {
    const late = deferred<Response>();
    const next = deferred<Response>();
    let calls = 0;
    const fetchSpy = installFetch({
      accounts: [account, secondAccount],
      analytics: (url) => {
        if (url.pathname.includes(SECOND_ACCOUNT)) return next.promise;
        return ++calls === 1 ? success(analytics) : late.promise;
      },
    });
    renderPage();
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Trading account" }));
    await userEvent.click(screen.getByRole("option", { name: new RegExp(SECOND_ACCOUNT) }));
    expect(screen.queryByRole("region", { name: "Performance metrics" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(analyticsCalls(fetchSpy).at(-1)!.url.pathname).toContain(SECOND_ACCOUNT),
    );
    const oldSignal = analyticsCalls(fetchSpy)[1]!.init?.signal;
    expect(oldSignal).toBeInstanceOf(AbortSignal);
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => {
      next.resolve(
        success({
          ...analytics,
          summary: { ...analytics.summary, netRealizedPnl: "-50.00000000" },
        }),
      );
      await next.promise;
    });
    await ready();
    await act(async () => {
      late.resolve(success(analytics));
      await late.promise;
    });
    expect(
      within(screen.getByRole("region", { name: "Net PnL" })).getByText("USD -50.00"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Net PnL" })).queryByText("USD 1,234.12345678"),
    ).not.toBeInTheDocument();
  });
  it.each(["success", "error"] as const)(
    "ignores a stale filter %s after a newer filter resolves",
    async (outcome) => {
      const stale = deferred<Response>();
      const latest = deferred<Response>();
      let calls = 0;
      const fetchSpy = installFetch({
        analytics: () => {
          calls += 1;
          return calls === 1 ? success(analytics) : calls === 2 ? stale.promise : latest.promise;
        },
      });
      renderPage();
      await ready();
      await userEvent.click(screen.getByRole("radio", { name: "7D" }));
      await userEvent.click(screen.getByRole("radio", { name: "30D" }));
      expect(screen.queryByRole("region", { name: "Performance metrics" })).not.toBeInTheDocument();
      expect(analyticsCalls(fetchSpy)[1]!.init?.signal?.aborted).toBe(true);
      await act(async () => {
        latest.resolve(
          success({
            ...analytics,
            summary: { ...analytics.summary, netRealizedPnl: "99.00000000" },
          }),
        );
        await latest.promise;
      });
      await ready();
      await act(async () => {
        stale.resolve(outcome === "success" ? success(analytics) : failure(401));
        await stale.promise;
      });
      expect(
        within(screen.getByRole("region", { name: "Net PnL" })).getByText("USD 99.00"),
      ).toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "30D" })).toHaveAttribute("aria-checked", "true");
    },
  );
  it("aborts the analytics request on unmount and suppresses a late rejection", async () => {
    const pending = deferred<Response>();
    const fetchSpy = installFetch({ analytics: () => pending.promise });
    const view = renderPage();
    await screen.findByLabelText("Analytics filters");
    await waitFor(() => expect(analyticsCalls(fetchSpy)).toHaveLength(1));
    const signal = analyticsCalls(fetchSpy)[0]!.init?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      pending.reject(new Error("Aborted request"));
      await pending.promise.catch(() => undefined);
    });
  });
});

describe("Analytics API runtime contract", () => {
  it("preserves and freezes the full backend contract without converting financial strings", () => {
    const parsed = parseTraderAnalytics(analytics);
    expect(parsed).toEqual(analytics);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.summary)).toBe(true);
    expect(Object.isFrozen(parsed.direction)).toBe(true);
    expect(Object.isFrozen(parsed.daily[0])).toBe(true);
    expect(Object.isFrozen(parsed.symbols[0])).toBe(true);
    expect(Object.isFrozen(parsed.summary.bestTradingDay)).toBe(true);
    expect(parsed.summary.netRealizedPnl).toBe("1234.12345678");
    expect(parseTraderAnalytics(empty)).toEqual(empty);
  });
  it.each([
    ...[
      "netRealizedPnl",
      "grossRealizedPnl",
      "totalCommission",
      "totalSwap",
      "winRate",
      "averageWin",
      "averageLoss",
      "largestWin",
      "largestLoss",
      "profitFactor",
      "expectancy",
      "averageTradePnl",
    ].map((field) => ["summary", field]),
    ...["longPnl", "shortPnl", "longWinRate", "shortWinRate"].map((field) => ["direction", field]),
    ...["netRealizedPnl", "grossRealizedPnl"].map((field) => ["daily", "0", field]),
    ...["netRealizedPnl", "grossRealizedPnl", "winRate", "averageTradePnl", "totalVolume"].map(
      (field) => ["symbols", "0", field],
    ),
    ["summary", "bestTradingDay", "netRealizedPnl"],
    ["summary", "worstTradingDay", "netRealizedPnl"],
  ])("rejects numeric financial fields at %s/%s/%s", (...path: string[]) => {
    expect(() => parseTraderAnalytics(mutate(path, 12.34))).toThrow("invalid response");
  });
  it.each([
    ["summary", "totalClosedTrades"],
    ["summary", "winningTrades"],
    ["summary", "losingTrades"],
    ["summary", "breakevenTrades"],
    ["direction", "longTrades"],
    ["direction", "shortTrades"],
    ["daily", "0", "tradeCount"],
    ["daily", "0", "winningTrades"],
    ["symbols", "0", "tradeCount"],
    ["symbols", "0", "losingTrades"],
  ])("requires nonnegative safe integer counts at %s/%s/%s", (...path: string[]) => {
    for (const bad of [-1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1, null, undefined]) {
      expect(() => parseTraderAnalytics(mutate(path, bad))).toThrow();
    }
  });
  it("accepts zero holding seconds and explicit null duration", () => {
    expect(
      parseTraderAnalytics(mutate(["summary", "averageHoldingDurationSeconds"], 0)).summary
        .averageHoldingDurationSeconds,
    ).toBe(0);
    expect(
      parseTraderAnalytics(mutate(["summary", "averageHoldingDurationSeconds"], null)).summary
        .averageHoldingDurationSeconds,
    ).toBeNull();
  });
  it.each([
    "NaN",
    "Infinity",
    "1e3",
    " 1.00",
    "1.00 ",
    "01.2",
    "",
    "--1",
    "+1",
    "0x10",
    "1.2.3",
    "1".repeat(129),
  ])("rejects malformed financial decimal %s", (value) => {
    expect(() => parseTraderAnalytics(mutate(["summary", "netRealizedPnl"], value))).toThrow();
  });
  it("rejects missing required properties, unknown keys, malformed arrays, symbols, and dates", () => {
    const cases = [
      mutate(["summary", "netRealizedPnl"], undefined),
      mutate(["summary", "averageWin"], undefined),
      { ...analytics, extra: true },
      { ...analytics, summary: { ...analytics.summary, extra: true } },
      { ...analytics, direction: { ...analytics.direction, extra: true } },
      mutate(["daily", "0", "extra"], true),
      mutate(["symbols", "0", "extra"], true),
      mutate(["summary", "bestTradingDay", "extra"], true),
      mutate(["daily"], {}),
      mutate(["symbols"], null),
      mutate(["symbols", "0", "symbol"], "UNKNOWN"),
      mutate(["daily", "0", "date"], "2026-02-30"),
      mutate(["summary", "bestTradingDay", "date"], "2026-10-01T00:00:00Z"),
      { ...analytics, daily: [...analytics.daily].reverse() },
      { ...analytics, daily: [analytics.daily[0], analytics.daily[0]] },
      { ...analytics, symbols: [analytics.symbols[0], analytics.symbols[0]] },
    ];
    for (const value of cases) expect(() => parseTraderAnalytics(value)).toThrow();
  });
  it("requests the existing authenticated endpoint with optional query and AbortSignal", async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(success(analytics));
    const client = createApiClient({
      baseUrl: "https://api.example.test",
      fetchImplementation: fetchSpy,
    });
    const controller = new AbortController();
    const options = {
      symbol: "XAUUSD",
      from: "2026-10-01T10:00:00.000Z",
      to: "2026-10-07T10:00:00.000Z",
      signal: controller.signal,
    } as const;
    expect(await getTraderAnalytics("public/account", options, client)).toEqual(analytics);
    const [input, init] = fetchSpy.mock.calls[0]!;
    const url = requestUrl(input);
    expect(url.pathname).toBe("/api/v1/trading/accounts/public%2Faccount/analytics");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      symbol: "XAUUSD",
      from: options.from,
      to: options.to,
    });
    expect(init?.signal).toBe(controller.signal);
    expect(init?.credentials).toBe("include");
    expect(init?.method).toBe("GET");
    fetchSpy.mockResolvedValueOnce(success(empty));
    await getTraderAnalytics(ACCOUNT_ID, undefined, client);
    expect(requestUrl(fetchSpy.mock.calls[1]![0]).search).toBe("");
  });
  it("validates query dates, ranges, and symbols before issuing a request", async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const client = createApiClient({ baseUrl: "", fetchImplementation: fetchSpy });
    for (const options of [
      { symbol: "UNKNOWN" },
      { from: "2026-10-01" },
      { to: "not-a-date" },
      { from: "2026-02-30T10:00:00.000Z" },
      { from: "2026-10-07T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" },
    ])
      await expect(
        getTraderAnalytics(ACCOUNT_ID, options as Parameters<typeof getTraderAnalytics>[1], client),
      ).rejects.toThrow();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Display-only analytics chart adapter", () => {
  const colors = { positive: "success", negative: "danger", neutral: "neutral" };
  it("maps actual trading days to a histogram without filling calendar gaps", () => {
    expect(toAnalyticsChartPoints(analytics.daily, colors)).toEqual([
      { time: "2026-10-01", value: 1264.24691356, color: "success" },
      { time: "2026-10-05", value: -30.12345678, color: "danger" },
    ]);
    expect(analytics.daily[0]!.netRealizedPnl).toBe("1264.24691356");
  });
  it.each(["NaN", "Infinity", "1e4", "1x", "", " 1", "+1", "01", "1".repeat(400), 12.34])(
    "rejects invalid or nonfinite chart decimal %s",
    (value) => {
      const point = {
        ...analytics.daily[0],
        netRealizedPnl: value,
      } as unknown as TraderAnalyticsDailyPoint;
      expect(() => toAnalyticsChartPoints([point], colors)).toThrow(
        "Invalid analytics chart decimal",
      );
    },
  );
  it("uses exact-string signs for positive, negative, zero, negative zero, and tiny decimals", () => {
    for (const [value, color] of [
      ["0", "neutral"],
      ["-0.00000000", "neutral"],
      ["1", "success"],
      ["-1", "danger"],
      ["0.00000001", "success"],
      ["-0.00000001", "danger"],
    ]) {
      expect(
        toAnalyticsChartPoints([{ ...analytics.daily[0]!, netRealizedPnl: value! }], colors)[0]!
          .color,
      ).toBe(color);
    }
  });
  it("rejects impossible, duplicate, and out-of-order trading days", () => {
    for (const points of [
      [{ ...analytics.daily[0]!, date: "2026-02-30" }],
      [analytics.daily[0]!, analytics.daily[0]!],
      [...analytics.daily].reverse(),
    ])
      expect(() => toAnalyticsChartPoints(points, colors)).toThrow("Invalid analytics chart date");
  });
});

function ToggleChartTheme() {
  const { toggleTheme } = useTheme();
  return (
    <button type="button" onClick={toggleTheme}>
      Toggle chart theme
    </button>
  );
}
function renderChart(points: readonly TraderAnalyticsDailyPoint[] = analytics.daily) {
  return render(
    <ThemeProvider>
      <ToggleChartTheme />
      <AnalyticsPnlChart
        points={points}
        netRealizedPnl={analytics.summary.netRealizedPnl}
        currency="USD"
      />
    </ThemeProvider>,
  );
}

describe("Analytics shadcn charts and accessibility", () => {
  it("switches chart styles with the keyboard while keeping exact PnL text and tooltips", async () => {
    const user = userEvent.setup();
    const exact = "9007199254740993.00000001";
    const view = renderChart([
      { ...analytics.daily[0]!, netRealizedPnl: exact },
      analytics.daily[1]!,
    ]);
    const bars = screen.getByRole("radio", { name: "Show PnL bars" });
    const line = screen.getByRole("radio", { name: "Show PnL line" });
    expect(bars).toHaveAttribute("aria-checked", "true");
    bars.focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(line).toHaveFocus());
    await user.keyboard(" ");
    await waitFor(() => expect(line).toHaveAttribute("aria-checked", "true"));
    expect(view.container.querySelector(".recharts-line-curve")).toBeInTheDocument();
    fireEvent.mouseMove(view.container.querySelector(".recharts-wrapper")!, {
      clientX: 400,
      clientY: 140,
    });
    await waitFor(() =>
      expect(view.container.querySelector('[data-slot="chart-tooltip"]')).toHaveTextContent(
        "USD 9,007,199,254,740,993.00000001",
      ),
    );
    fireEvent.click(screen.getByText("Daily values"));
    expect(
      within(screen.getByRole("table", { name: "Daily PnL values" })).getByText(
        "USD 9,007,199,254,740,993.00000001",
      ),
    ).toBeVisible();
    await user.click(bars);
    expect(view.container.querySelectorAll(".recharts-bar-rectangle path")).toHaveLength(2);
  });

  it("renders a shadcn bar chart on actual trading days and exposes exact accessible values", () => {
    const view = renderChart();
    const chart = view.container.querySelector('[data-slot="chart"]')!;
    expect(chart).toHaveAttribute("aria-hidden", "true");
    expect(chart.querySelectorAll(".recharts-bar-rectangle path")).toHaveLength(2);
    expect(chart).toHaveTextContent("10-01");
    expect(chart).toHaveTextContent("10-05");
    expect(chart).not.toHaveTextContent("10-02");
    expect(screen.getByText(/Daily net PnL for 2 trading days/)).toHaveTextContent(
      "USD 1,234.12345678",
    );
    fireEvent.click(screen.getByText("Daily values"));
    expect(
      within(screen.getByRole("table", { name: "Daily PnL values" })).getByText("USD -30.12345678"),
    ).toBeInTheDocument();
  });
  it("inherits both themes through semantic variables without recreating the chart", () => {
    const view = renderChart();
    const chart = view.container.querySelector('[data-slot="chart"]')!;
    const svg = chart.querySelector(".recharts-surface");
    const observerCount = chartObservers.length;
    const fills = () =>
      [...chart.querySelectorAll(".recharts-bar-rectangle path")].map((node) =>
        node.getAttribute("fill"),
      );
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    expect(fills()).toEqual(["var(--color-positive)", "var(--color-negative)"]);
    expect(chart.querySelector("style")).toHaveTextContent('[data-theme="dark"]');
    expect(chart.querySelector("style")).toHaveTextContent("--color-positive: var(--success)");
    fireEvent.click(screen.getByRole("button", { name: "Toggle chart theme" }));
    expect(document.documentElement.dataset["theme"]).toBe("light");
    expect(chart.querySelector(".recharts-surface")).toBe(svg);
    expect(fills()).toEqual(["var(--color-positive)", "var(--color-negative)"]);
    expect(chartObservers).toHaveLength(observerCount);
  });
  it("resizes with ResizeObserver, pauses at zero width, and disconnects on cleanup", () => {
    const view = renderChart();
    const observer = chartObservers[0]!;
    const chart = view.container.querySelector('[data-slot="chart"]')!;
    expect(chart.querySelector("svg")).toHaveAttribute("width", "800");
    const resize = (width: number) =>
      act(() => {
        observer.callback(
          [{ contentRect: { width, height: 288 } }] as unknown as ResizeObserverEntry[],
          observer,
        );
      });
    resize(600);
    expect(chart.querySelector("svg")).toHaveAttribute("width", "600");
    resize(0);
    expect(chart.querySelector("svg")).not.toBeInTheDocument();
    resize(320);
    expect(chart.querySelector("svg")).toHaveAttribute("width", "320");
    view.unmount();
    expect(observer.observe).toHaveBeenCalledTimes(1);
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector("svg")).not.toBeInTheDocument();
  });
  it("isolates chart render failures from metrics and navigation and recovers on refresh", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const mapping = vi.spyOn(chartAdapter, "toAnalyticsChartPoints").mockImplementation(() => {
      throw new Error("Graph render failure");
    });
    installFetch();
    renderPage();
    await ready();
    expect(screen.getByRole("status")).toHaveTextContent("The daily chart is unavailable");
    expect(screen.getByRole("region", { name: "Net PnL" })).toHaveTextContent("USD 1,234.12345678");
    expect(screen.getByRole("link", { name: "Analytics", hidden: true })).toBeInTheDocument();
    mapping.mockRestore();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await ready();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Daily PnL" }).querySelector(".recharts-surface"),
    ).toBeInTheDocument();
  });
  it("isolates observer initialization failure from the shell", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor() {
          throw new Error("Observer unavailable");
        }
      },
    );
    installFetch();
    renderPage();
    await ready();
    expect(screen.getByRole("status")).toHaveTextContent("The daily chart is unavailable");
    expect(screen.getByRole("region", { name: "Net PnL" })).toHaveTextContent("USD 1,234.12345678");
  });
  it("isolates invalid chart dates and keeps exact daily values available", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    renderChart([{ ...analytics.daily[0]!, date: "2026-02-30" }]);
    expect(screen.getByRole("status")).toHaveTextContent("The daily chart is unavailable");
    fireEvent.click(screen.getByText("Daily values"));
    expect(
      within(screen.getByRole("table", { name: "Daily PnL values" })).getByText(
        "USD 1,264.24691356",
      ),
    ).toBeInTheDocument();
  });
  it("does not render a misleading graph when there are no daily points", () => {
    const view = renderChart([]);
    expect(view.container.querySelector('[data-slot="chart"]')).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("No daily values available");
    expect(chartObservers).toHaveLength(0);
  });
  it.each([
    ["9007199254740993.00000001", "USD 9,007,199,254,740,993.00000001"],
    ["-0.00000001", "USD -0.00000001"],
  ])("keeps backend amount %s exact in the shadcn tooltip", async (value, expected) => {
    const view = renderChart([{ ...analytics.daily[0]!, netRealizedPnl: value }]);
    const wrapper = view.container.querySelector(".recharts-wrapper")!;
    fireEvent.mouseMove(wrapper, { clientX: 400, clientY: 140 });
    await waitFor(() =>
      expect(view.container.querySelector('[data-slot="chart-tooltip"]')).toHaveTextContent(
        expected,
      ),
    );
    expect(view.container.querySelector('[data-slot="chart-tooltip"]')).toHaveTextContent(
      "2026-10-01 · UTC",
    );
    expect(view.container.querySelector('[data-slot="chart-tooltip"]')).toHaveTextContent(
      "3 closed trades",
    );
  });
  it("renders outcome and direction count segments with shadcn charts", async () => {
    installFetch();
    renderPage();
    await ready();
    const outcomes = screen.getByRole("img", { name: "2 wins, 1 losses, 1 breakeven trades" });
    expect(outcomes.querySelector('[data-slot="chart"]')).toHaveAttribute("aria-hidden", "true");
    expect(outcomes.querySelectorAll(".recharts-bar-rectangle path")).toHaveLength(3);
    const direction = screen.getByRole("img", { name: "3 long trades, 1 short trades" });
    expect(direction.querySelectorAll(".recharts-bar-rectangle path")).toHaveLength(2);
    expect(screen.getByRole("region", { name: "Win Rate" })).toHaveTextContent("42.1234%");
  });
  it.each([
    [3600, "1h"],
    [90, "1m 30s"],
    [null, "—"],
    [0, "0s"],
    [90061, "1d 1h 1m 1s"],
  ] as const)("formats holding duration %s as %s", (seconds, expected) => {
    expect(formatAnalyticsHoldingDuration(seconds)).toBe(expected);
  });
});
