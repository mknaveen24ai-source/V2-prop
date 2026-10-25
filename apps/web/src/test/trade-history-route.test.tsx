import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type {
  TraderCompletedTrade,
  TraderSymbolCatalogEntry,
  TraderTradingAccount,
} from "@propfirm/contracts/trading";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app/app";
import { TradeHistoryRoute } from "../routes/trade-history-route";
import { createApiClient } from "../lib/api-client";
import { listTraderTradeHistory, parseTraderTradeHistory } from "../lib/trading-api";
import { formatDateTime } from "../lib/date-display";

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
    challengeId: "20000000-0000-4000-8000-000000000001",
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
    fundedAccountId: "PF-FUNDED-PUBLIC",
    mode: "STANDARD",
    status: "LOCKED",
    fundedSize: "100000.00000000",
  },
};
// Metadata supplied by the existing catalog, not a second production precision map.
const symbols: readonly TraderSymbolCatalogEntry[] = [
  {
    symbol: "EURUSD",
    digits: 5,
    tickSize: "0.00001",
    assetClass: "FOREX",
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  },
  {
    symbol: "USDJPY",
    digits: 3,
    tickSize: "0.001",
    assetClass: "FOREX",
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  },
  {
    symbol: "XAUUSD",
    digits: 2,
    tickSize: "0.01",
    assetClass: "METAL",
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  },
  {
    symbol: "US30",
    digits: 1,
    tickSize: "0.1",
    assetClass: "INDEX",
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  },
  {
    symbol: "JP225",
    digits: 0,
    tickSize: "1",
    assetClass: "INDEX",
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  },
];
const trade: TraderCompletedTrade = {
  tradeId: "30000000-0000-4000-8000-000000000001",
  symbol: "XAUUSD",
  side: "BUY",
  initialVolume: "1.00000000",
  closedVolume: "1.00000000",
  entryPrice: "2300.12345678",
  averageExitPrice: "2319.1200000000000000",
  grossRealizedPnl: "1900.00000000",
  netRealizedPnl: "1890.97000000",
  commission: "9.03000000",
  swap: "0.00000000",
  openedAt: "2026-10-01T08:00:00.000Z",
  closedAt: "2026-10-01T11:00:00.000Z",
  closeReason: "MANUAL",
  executionCount: 4,
  executions: [
    {
      id: "40000000-0000-4000-8000-000000000001",
      executionType: "OPEN",
      side: "BUY",
      volume: "1.00000000",
      executionPrice: "2300.12345678",
      commission: "1.00000000",
      swap: "0.00000000",
      grossRealizedPnl: null,
      netRealizedPnl: null,
      executedAt: "2026-10-01T08:00:00.000Z",
    },
    {
      id: "40000000-0000-4000-8000-000000000002",
      executionType: "PARTIAL_CLOSE",
      side: "SELL",
      volume: "0.40000000",
      executionPrice: "2310.12000000",
      commission: "3.61000000",
      swap: "0.00000000",
      grossRealizedPnl: "400.00000000",
      netRealizedPnl: "395.99000000",
      executedAt: "2026-10-01T09:00:00.000Z",
    },
    {
      id: "40000000-0000-4000-8000-000000000003",
      executionType: "PARTIAL_CLOSE",
      side: "SELL",
      volume: "0.30000000",
      executionPrice: "2320.12000000",
      commission: "1.71000000",
      swap: "0.00000000",
      grossRealizedPnl: "600.00000000",
      netRealizedPnl: "597.99000000",
      executedAt: "2026-10-01T10:00:00.000Z",
    },
    {
      id: "40000000-0000-4000-8000-000000000004",
      executionType: "CLOSE",
      side: "SELL",
      volume: "0.30000000",
      executionPrice: "2330.12000000",
      commission: "2.71000000",
      swap: "0.00000000",
      grossRealizedPnl: "900.00000000",
      netRealizedPnl: "896.99000000",
      executedAt: "2026-10-01T11:00:00.000Z",
    },
  ],
};

function success(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: { requestId: "history-test" } }), {
    headers: { "content-type": "application/json" },
  });
}
function failure(status = 500): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: status === 401 ? "AUTHENTICATION_REQUIRED" : "INTERNAL_ERROR",
        message: "Request failed",
      },
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}
function url(input: RequestInfo | URL): URL {
  return new URL(
    typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    "https://web.example.test",
  );
}
type HistoryHandler = (url: URL, init?: RequestInit) => Response | Promise<Response>;
function historyResponse(
  trades: readonly TraderCompletedTrade[] = [trade],
  offset = 0,
  hasMore = false,
  limit = 25,
): Response {
  return success({ trades, pagination: { limit, offset, hasMore } });
}
function installFetch(
  options: Readonly<{
    accounts?: readonly TraderTradingAccount[];
    trades?: readonly TraderCompletedTrade[];
    catalog?: readonly TraderSymbolCatalogEntry[];
    history?: HistoryHandler;
    session?: () => Response | Promise<Response>;
    bootstrap?: () => Response;
  }> = {},
) {
  const fetchSpy = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const requestUrl = url(input);
    if (requestUrl.pathname === "/api/v1/me") return options.session?.() ?? success(trader);
    if (requestUrl.pathname === "/api/v1/trading/accounts")
      return options.bootstrap?.() ?? success(options.accounts ?? [account]);
    if (requestUrl.pathname === "/api/v1/trading/symbols")
      return success(options.catalog ?? symbols);
    if (requestUrl.pathname.endsWith("/trade-history"))
      return (
        options.history?.(requestUrl, init) ??
        historyResponse(options.trades ?? [trade], Number(requestUrl.searchParams.get("offset")))
      );
    throw new Error("Unexpected request: " + requestUrl.pathname);
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}
function historyCalls(fetchSpy: ReturnType<typeof installFetch>): URL[] {
  return fetchSpy.mock.calls
    .map(([input]) => url(input))
    .filter((value) => value.pathname.endsWith("/trade-history"));
}
function renderPage(fullApp = false) {
  return render(
    <ThemeProvider storageKey="trade-history-theme">
      <TooltipProvider>
        <MemoryRouter initialEntries={["/app/trade-history"]}>
          {fullApp ? (
            <App />
          ) : (
            <Routes>
              <Route path="/app/trade-history" element={<TradeHistoryRoute />} />
              <Route path="/login" element={<h1>Sign in</h1>} />
            </Routes>
          )}
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
async function ready() {
  return screen.findByRole("table", { name: "Trade history" }, { timeout: 4_000 });
}
function deferred<ResponseType>() {
  let resolve!: (value: ResponseType) => void;
  const promise = new Promise<ResponseType>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const pageTrades = Array.from({ length: 25 }, (_, index) => ({
  ...trade,
  tradeId: `30000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
}));

beforeEach(() => {
  window.localStorage.clear();
  document.cookie = "pf_csrf=history-csrf";
});

describe("Trade History route", () => {
  it("registers /app/trade-history and the active trader navigation item with the document title", async () => {
    installFetch();
    renderPage(true);
    await ready();
    expect(screen.getByRole("heading", { level: 1, name: "Trade History" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Trade History", hidden: true })).toHaveAttribute(
      "href",
      "/app/trade-history",
    );
    expect(screen.getByRole("link", { name: "Trade History", hidden: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "Trading", hidden: true })).not.toHaveAttribute(
      "aria-current",
    );
    expect(document.title).toBe("Trade History — Prop Venturas");
  });
  it("shows a skeleton and waits for the session before reading accounts or history", async () => {
    const session = deferred<Response>();
    const fetchSpy = installFetch({ session: () => session.promise });
    renderPage();
    expect(screen.getByLabelText("Loading trade history")).toHaveAttribute("aria-busy", "true");
    expect(historyCalls(fetchSpy)).toHaveLength(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      session.resolve(success(trader));
      await session.promise;
    });
    await ready();
  });
  it("shows history loading until the selected account request completes", async () => {
    const pending = deferred<Response>();
    installFetch({ history: () => pending.promise });
    renderPage();
    await screen.findByLabelText("Trade history filters");
    expect(screen.getByLabelText("Loading trade history")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeDisabled();
    await act(async () => {
      pending.resolve(historyResponse());
      await pending.promise;
    });
    await ready();
  });
  it("renders the existing empty component without invented trades", async () => {
    installFetch({ trades: [] });
    renderPage();
    expect(await screen.findByText("No completed trades yet.")).toBeInTheDocument();
    expect(screen.getByText(/Your closed trades will appear here/)).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Trade history" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });
  it("handles an accountless trader without requesting history", async () => {
    const fetchSpy = installFetch({ accounts: [] });
    renderPage();
    expect(await screen.findByText("No trading accounts yet")).toBeInTheDocument();
    expect(historyCalls(fetchSpy)).toHaveLength(0);
  });
  it("renders authoritative summary decimals and standard local timestamps for FAILED accounts", async () => {
    installFetch();
    renderPage();
    const table = await ready();
    expect(within(table).getByText("XAUUSD")).toBeInTheDocument();
    expect(within(table).getByText("BUY")).toBeInTheDocument();
    expect(within(table).getByText("1.00")).toBeInTheDocument();
    expect(within(table).getByText("2,300.12")).toBeInTheDocument();
    expect(within(table).getByText("2,319.12")).toBeInTheDocument();
    expect(within(table).getByText("USD 1,890.97")).toHaveClass("text-success");
    expect(within(table).getByText("USD 1,900.00")).toBeInTheDocument();
    expect(within(table).getByText(formatDateTime(trade.closedAt))).toBeInTheDocument();
    expect(within(table).getByText("Manual")).toBeInTheDocument();
  });
  it.each([
    ["EURUSD", "1.12345678", "1.12346"],
    ["USDJPY", "150.12345678", "150.123"],
    ["XAUUSD", "2300.12345678", "2,300.12"],
    ["US30", "45000.12345678", "45,000.1"],
    ["JP225", "39500.98765432", "39,501"],
  ] as const)(
    "uses catalog price precision for %s in summaries and executions",
    async (symbol, entryPrice, expected) => {
      const variant = {
        ...trade,
        symbol,
        entryPrice,
        averageExitPrice: entryPrice,
        executions: trade.executions.map((fill) => ({ ...fill, executionPrice: entryPrice })),
      };
      installFetch({ trades: [variant] });
      renderPage();
      const table = await ready();
      expect(within(table).getAllByText(expected)).toHaveLength(2);
      await userEvent.click(screen.getByRole("button", { name: /Show executions/ }));
      expect(
        within(screen.getByRole("table", { name: `Executions for ${symbol} trade` })).getAllByText(
          expected,
        ),
      ).toHaveLength(4);
    },
  );
  it("preserves nonzero volume places independently of price precision", async () => {
    installFetch({
      trades: [{ ...trade, initialVolume: "0.12345678", closedVolume: "0.12345678" }],
    });
    renderPage();
    expect(within(await ready()).getByText("0.12345678")).toBeInTheDocument();
  });
  it("shows unavailable prices when the catalog has no precision entry", async () => {
    installFetch({ catalog: [] });
    renderPage();
    const row = within(await ready()).getAllByRole("row")[1]!;
    const cells = within(row).getAllByRole("cell");
    expect(cells[3]).toHaveTextContent("—");
    expect(cells[4]).toHaveTextContent("—");
  });
  it.each([
    ["1.00000000", "text-success"],
    ["-1.00000000", "text-danger"],
    ["0.00000000", "text-foreground"],
    ["-0.00000000", "text-foreground"],
    ["0.00000001", "text-success"],
    ["-0.00000001", "text-danger"],
  ] as const)("styles exact net PnL %s as %s", async (netRealizedPnl, expectedClass) => {
    installFetch({ trades: [{ ...trade, side: "SELL", netRealizedPnl }] });
    renderPage();
    const row = within(await ready()).getAllByRole("row")[1]!;
    expect(within(row).getByText("SELL")).toBeInTheDocument();
    expect(within(row).getAllByRole("cell")[5]?.firstElementChild).toHaveClass(expectedClass);
  });
  it("shows unavailable legacy summaries as dashes", async () => {
    installFetch({
      trades: [
        {
          ...trade,
          averageExitPrice: null,
          closedVolume: null,
          netRealizedPnl: null,
          grossRealizedPnl: null,
          commission: null,
          swap: null,
          closeReason: null,
        },
      ],
    });
    renderPage();
    const cells = within(within(await ready()).getAllByRole("row")[1]!).getAllByRole("cell");
    expect(cells[5]).toHaveTextContent("—");
    expect(cells[10]).toHaveTextContent("—");
  });
  it("expands one trade into OPEN, two individual partial closes, and a final CLOSE, with OPEN PnL unavailable", async () => {
    installFetch();
    renderPage();
    const table = await ready();
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    const button = screen.getByRole("button", { name: /Show executions/ });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const fills = screen.getByRole("table", { name: "Executions for XAUUSD trade" });
    expect(within(fills).getAllByRole("row")).toHaveLength(5);
    expect(within(fills).getAllByText("PARTIAL_CLOSE")).toHaveLength(2);
    expect(within(fills).getByText("0.40")).toBeInTheDocument();
    expect(within(fills).getAllByText("0.30")).toHaveLength(2);
    const openingCells = within(within(fills).getAllByRole("row")[1]!).getAllByRole("cell");
    expect(openingCells[6]).toHaveTextContent("—");
    expect(openingCells[7]).toHaveTextContent("—");
    expect(within(fills).getByText("USD 395.99")).toBeInTheDocument();
    expect(screen.getByText("Total commission")).toBeInTheDocument();
    await userEvent.click(button);
    expect(
      screen.queryByRole("table", { name: "Executions for XAUUSD trade" }),
    ).not.toBeInTheDocument();
  });
  it.each([
    ["TAKE_PROFIT", "Take profit"],
    ["STOP_LOSS", "Stop loss"],
    ["BREACH_LIQUIDATION", "Liquidation"],
    ["MANUAL", "Manual"],
    ["NEWS_WINDOW", "News restriction"],
    ["COMPETITION_END", "Competition end"],
  ] as const)(
    "renders final close reason %s independently of partial executions",
    async (closeReason, label) => {
      installFetch({ trades: [{ ...trade, closeReason }] });
      renderPage();
      expect(within(await ready()).getByText(label)).toBeInTheDocument();
    },
  );
  it("switches owned account, hides previous rows immediately, and ignores a late response from that account", async () => {
    const late = deferred<Response>();
    const newAccount = deferred<Response>();
    let firstCalls = 0;
    const fetchSpy = installFetch({
      accounts: [account, secondAccount],
      history: (requestUrl) => {
        if (requestUrl.pathname.includes(SECOND_ACCOUNT)) return newAccount.promise;
        firstCalls += 1;
        return firstCalls === 1 ? historyResponse() : late.promise;
      },
    });
    renderPage();
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Trading account" }));
    await userEvent.click(screen.getByRole("option", { name: new RegExp(SECOND_ACCOUNT) }));
    expect(screen.queryByText("USD 1,890.97")).not.toBeInTheDocument();
    await waitFor(() => expect(historyCalls(fetchSpy).at(-1)?.pathname).toContain(SECOND_ACCOUNT));
    await act(async () => {
      newAccount.resolve(
        historyResponse([
          { ...trade, symbol: "EURUSD", side: "SELL", netRealizedPnl: "-50.00000000" },
        ]),
      );
      await newAccount.promise;
    });
    await ready();
    const oldSignal = fetchSpy.mock.calls.find(
      ([input, init]) => url(input).pathname.includes(ACCOUNT_ID) && init?.signal?.aborted,
    )?.[1]?.signal;
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => {
      late.resolve(historyResponse());
      await late.promise;
    });
    expect(screen.getByText("USD -50.00")).toBeInTheDocument();
    expect(screen.queryByText("USD 1,890.97")).not.toBeInTheDocument();
    expect(historyCalls(fetchSpy).at(-1)?.searchParams.get("offset")).toBe("0");
  });
  it("paginates with Previous/Next using only requested offset pages", async () => {
    const fetchSpy = installFetch({
      history: (requestUrl) => {
        const offset = Number(requestUrl.searchParams.get("offset"));
        return historyResponse(offset === 0 ? pageTrades : [trade], offset, offset === 0);
      },
    });
    renderPage();
    await ready();
    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Trades 26–26");
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Previous" }));
    await screen.findByText("Trades 1–25");
    expect(historyCalls(fetchSpy).map((value) => value.searchParams.get("offset"))).toEqual([
      "0",
      "25",
      "0",
    ]);
  });
  it.each(["symbol", "side", "from", "to", "account"] as const)(
    "resets offset on %s changes and forwards the filter",
    async (filter) => {
      const fetchSpy = installFetch({
        accounts: [account, secondAccount],
        history: (requestUrl) =>
          historyResponse(pageTrades, Number(requestUrl.searchParams.get("offset")), true),
      });
      renderPage();
      await ready();
      await userEvent.click(screen.getByRole("button", { name: "Next" }));
      await screen.findByText("Trades 26–50");
      if (filter === "symbol" || filter === "side") {
        await userEvent.click(
          screen.getByRole("combobox", { name: filter === "symbol" ? "Symbol" : "Side" }),
        );
        await userEvent.click(
          screen.getByRole("option", {
            name: filter === "symbol" ? "EURUSD" : "SELL",
          }),
        );
      } else if (filter === "account") {
        await userEvent.click(screen.getByRole("combobox", { name: "Trading account" }));
        await userEvent.click(screen.getByRole("option", { name: new RegExp(SECOND_ACCOUNT) }));
      } else {
        fireEvent.change(screen.getByLabelText(filter === "from" ? "From" : "To"), {
          target: { value: "2026-10-01T10:30" },
        });
      }
      await screen.findByText("Trades 1–25");
      const last = historyCalls(fetchSpy).at(-1)!;
      expect(last.searchParams.get("offset")).toBe("0");
      if (filter === "symbol") expect(last.searchParams.get("symbol")).toBe("EURUSD");
      if (filter === "side") expect(last.searchParams.get("side")).toBe("SELL");
      if (filter === "account") expect(last.pathname).toContain(SECOND_ACCOUNT);
      if (filter === "from" || filter === "to")
        expect(last.searchParams.get(filter)).toBe(new Date("2026-10-01T10:30").toISOString());
    },
  );
  it("rejects an inverted date range visibly without showing the previous result or sending it to the API", async () => {
    const fetchSpy = installFetch();
    renderPage();
    await ready();
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-02T12:00" } });
    await ready();
    const count = historyCalls(fetchSpy).length;
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-10-01T12:00" } });
    expect(await screen.findByText("Check the date range")).toBeInTheDocument();
    expect(screen.getByLabelText("From")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("table", { name: "Trade history" })).not.toBeInTheDocument();
    expect(historyCalls(fetchSpy)).toHaveLength(count);
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-10-03T12:00" } });
    await ready();
    expect(historyCalls(fetchSpy).at(-1)?.searchParams.has("to")).toBe(true);
  });
  it("shows error, retries, and refreshes authoritative history", async () => {
    let calls = 0;
    const fetchSpy = installFetch({
      history: () => {
        calls += 1;
        return calls === 1 ? failure() : historyResponse();
      },
    });
    renderPage();
    expect(await screen.findByText("Trade history unavailable")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry history" }));
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await ready();
    expect(historyCalls(fetchSpy)).toHaveLength(3);
  });
  it("retries an unavailable account/catalog bootstrap", async () => {
    let attempts = 0;
    installFetch({
      bootstrap: () => {
        attempts += 1;
        return attempts === 1 ? failure() : success([account]);
      },
    });
    renderPage();
    expect(await screen.findByText("Trading accounts unavailable")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry accounts" }));
    await ready();
  });
  it("redirects an expired session from the history request through existing session handling", async () => {
    installFetch({ history: () => failure(401) });
    renderPage();
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });
  it("surfaces numeric financial API values as an error without rendering them", async () => {
    installFetch({
      history: () =>
        success({
          trades: [{ ...trade, netRealizedPnl: 246 }],
          pagination: { limit: 25, offset: 0, hasMore: false },
        }),
    });
    renderPage();
    expect(await screen.findByText("Trade history unavailable")).toBeInTheDocument();
    expect(screen.queryByRole("table", { name: "Trade history" })).not.toBeInTheDocument();
  });
  it("provides a keyboard-focusable horizontal scroll region and accessible disclosure state", async () => {
    installFetch();
    renderPage();
    await ready();
    const region = screen.getByRole("region", { name: "Completed trade table" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveClass("overflow-x-auto");
    const disclosure = screen.getByRole("button", { name: /Show executions/ });
    disclosure.focus();
    await userEvent.keyboard("{Enter}");
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(disclosure.getAttribute("aria-controls")!)).toBeInTheDocument();
  });
});

describe("strict trade history REST parsing", () => {
  const data = { trades: [trade], pagination: { limit: 25, offset: 0, hasMore: false } };
  it.each([
    "initialVolume",
    "closedVolume",
    "entryPrice",
    "averageExitPrice",
    "grossRealizedPnl",
    "netRealizedPnl",
    "commission",
    "swap",
  ] as const)("rejects numeric summary field %s", (field) => {
    expect(() =>
      parseTraderTradeHistory({ ...data, trades: [{ ...trade, [field]: 246 }] }),
    ).toThrow("invalid response");
  });
  it.each([
    "volume",
    "executionPrice",
    "commission",
    "swap",
    "grossRealizedPnl",
    "netRealizedPnl",
  ] as const)("rejects numeric execution field %s", (field) => {
    const executions = trade.executions.map((item, index) =>
      index === 1 ? { ...item, [field]: 246 } : item,
    );
    expect(() => parseTraderTradeHistory({ ...data, trades: [{ ...trade, executions }] })).toThrow(
      "invalid response",
    );
  });
  it("preserves large aggregate strings and weighted prices beyond eight fractional places", () => {
    expect(
      parseTraderTradeHistory({
        ...data,
        trades: [
          {
            ...trade,
            netRealizedPnl: "19999999999999998.24691356",
            averageExitPrice: "2319.1234567890123456789",
          },
        ],
      }).trades[0],
    ).toMatchObject({
      netRealizedPnl: "19999999999999998.24691356",
      averageExitPrice: "2319.1234567890123456789",
    });
  });
  it.each([
    { ...trade, executionCount: 3 },
    { ...trade, symbol: "USTEC" },
    { ...trade, side: "LONG" },
    { ...trade, closeReason: "PARTIAL_CLOSE" },
    { ...trade, netRealizedPnl: "1e3" },
    { ...trade, entryPrice: "NaN" },
    { ...trade, openedAt: "2026-10-01" },
    { ...trade, closedAt: "2026-02-30T11:00:00.000Z" },
    { ...trade, providerReference: "private" },
    {
      ...trade,
      executions: [{ ...trade.executions[0], executionType: "PENDING_TRIGGER" }],
      executionCount: 1,
    },
    { ...trade, executions: [{ ...trade.executions[0], netRealizedPnl: "1" }], executionCount: 1 },
  ])("rejects malformed or private history fields %j", (invalid) => {
    expect(() => parseTraderTradeHistory({ ...data, trades: [invalid] })).toThrow(
      "invalid response",
    );
  });
  it.each([
    { limit: 101, offset: 0, hasMore: false },
    { limit: 25, offset: 100001, hasMore: false },
    { limit: 25, offset: 0, hasMore: "false" },
    { limit: 25, offset: 0, hasMore: true },
  ])("rejects inconsistent pagination %j", (pagination) => {
    expect(() => parseTraderTradeHistory({ ...data, pagination })).toThrow("invalid response");
  });
  it("uses the encoded public route and GET credentials without CSRF, forwarding all query fields and cancellation", async () => {
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(historyResponse([], 50));
    const signal = new AbortController().signal;
    const client = createApiClient({
      baseUrl: "https://api.example.test",
      fetchImplementation: fetchSpy,
      readCookies: () => "pf_csrf=token",
    });
    await listTraderTradeHistory(
      "PF/PUBLIC",
      {
        limit: 25,
        offset: 50,
        symbol: "XAUUSD",
        side: "SELL",
        from: "2026-10-01T10:00:00+02:00",
        to: "2026-10-02T10:00:00Z",
        signal,
      },
      client,
    );
    const [input, init] = fetchSpy.mock.calls[0]!;
    const requestUrl = url(input);
    expect(requestUrl.pathname).toBe("/api/v1/trading/accounts/PF%2FPUBLIC/trade-history");
    expect(requestUrl.searchParams.get("offset")).toBe("50");
    expect(requestUrl.searchParams.get("symbol")).toBe("XAUUSD");
    expect(requestUrl.searchParams.get("side")).toBe("SELL");
    expect(requestUrl.searchParams.get("from")).toBe("2026-10-01T10:00:00+02:00");
    expect(requestUrl.searchParams.get("to")).toBe("2026-10-02T10:00:00Z");
    expect(init).toMatchObject({ method: "GET", credentials: "include", signal });
    expect(new Headers(init?.headers).has("x-csrf-token")).toBe(false);
  });
  it.each([{ limit: 101 }, { limit: 0 }, { limit: 1.5 }, { offset: -1 }, { offset: 100001 }])(
    "rejects invalid bounded pagination %j before fetching",
    async (options) => {
      const fetchSpy = vi.fn<typeof fetch>();
      const client = createApiClient({
        baseUrl: "https://api.example.test",
        fetchImplementation: fetchSpy,
      });
      await expect(listTraderTradeHistory(ACCOUNT_ID, options, client)).rejects.toThrow(
        "Invalid trade history query",
      );
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );
});
