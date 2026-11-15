import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { TraderRealtimeServerFrame } from "@propfirm/contracts/trading";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TradingTerminalRoute } from "../routes/trading-terminal-route";
import { installDesktopMediaQuery } from "./match-media";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("lightweight-charts", () => ({
  CandlestickSeries: {},
  createChart: () => ({
    addSeries: () => ({ setData: vi.fn(), update: vi.fn(), applyOptions: vi.fn() }),
    applyOptions: vi.fn(),
    resize: vi.fn(),
    remove: vi.fn(),
    timeScale: () => ({ fitContent: vi.fn() }),
  }),
}));

const ACCOUNT_ID = "PF-TRADING-ACCOUNT-1042";
const ORDER_ID = "10000000-0000-4000-8000-000000000001";

const trader = Object.freeze({
  displayNumber: "1042",
  email: "avery@example.test",
  status: "ACTIVE",
  profile: { firstName: "Avery", lastName: "Stone", countryCode: "IN" },
  accountSummary: {
    tradingAccounts: 1,
    activeChallenges: 1,
    fundedAccounts: 0,
    openSupportTickets: 0,
  },
});

const account = Object.freeze({
  publicAccountId: ACCOUNT_ID,
  purpose: "CHALLENGE",
  status: "ACTIVE",
  currency: "USD",
  accountSize: "100000.00000000",
  context: {
    kind: "CHALLENGE",
    challengeId: "20000000-0000-4000-8000-000000000001",
    challengeType: "ONE_STEP",
    challengeStatus: "ACTIVE",
    phaseNumber: 1,
    attemptNumber: 1,
  },
  capabilities: {
    orderTypes: ["MARKET", "LIMIT", "STOP"],
    cancelPendingOrder: true,
    closePosition: true,
    partialClose: true,
  },
});

const symbols = Object.freeze([
  {
    symbol: "EURUSD",
    assetClass: "FOREX",
    digits: 5,
    tickSize: "0.00001",
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  },
  {
    symbol: "XAUUSD",
    assetClass: "METAL",
    digits: 2,
    tickSize: "0.01",
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  },
]);

const snapshot = Object.freeze({
  publicAccountId: ACCOUNT_ID,
  purpose: "CHALLENGE",
  status: "ACTIVE",
  currency: "USD",
  accountSize: "100000.00000000",
  balance: "100000.00000000",
  realizedPnl: "0.00000000",
  riskAvailability: "UNAVAILABLE",
  riskAsOf: null,
  equity: null,
  floatingPnl: null,
  usedMargin: null,
  freeMargin: null,
});

const pendingOrder = Object.freeze({
  id: ORDER_ID,
  clientCommandId: "pending-command",
  orderType: "LIMIT",
  side: "BUY",
  symbol: "EURUSD",
  requestedVolume: "1.00000000",
  requestedPrice: "1.12000000",
  stopLoss: null,
  takeProfit: null,
  status: "PENDING",
  createdAt: "2026-09-18T08:00:00.000Z",
  activatedAt: null,
  triggeredAt: null,
  filledAt: null,
  cancelledAt: null,
  rejectedAt: null,
  rejectionCode: null,
  version: "1",
});

const acceptedOrder = Object.freeze({
  ...pendingOrder,
  clientCommandId: "00000000-0000-4000-8000-000000000001",
  orderType: "MARKET",
  requestedPrice: null,
  status: "ACCEPTED",
  activatedAt: "2026-09-18T08:01:00.000Z",
});

const position = Object.freeze({
  id: "30000000-0000-4000-8000-000000000001",
  symbol: "EURUSD",
  side: "BUY",
  initialVolume: "1.00000000",
  openVolume: "1.00000000",
  entryPrice: "1.12100000",
  requiredMargin: "100.00000000",
  stopLoss: null,
  takeProfit: null,
  openedAt: "2026-09-18T08:02:00.000Z",
  status: "OPEN",
  version: "1",
});

const realtimeAccount = Object.freeze({
  publicAccountId: ACCOUNT_ID,
  status: "ACTIVE",
  balance: "100000.00000000",
  riskAvailability: "AVAILABLE",
  riskAsOf: "2026-09-18T08:03:00.000Z",
  equity: "100010.00000000",
  floatingPnl: "10.00000000",
  usedMargin: "100.00000000",
  freeMargin: "99910.00000000",
});

const quote = Object.freeze({
  symbol: "EURUSD",
  bid: "1.12345678",
  ask: "1.12355678",
  providerTimestamp: "2026-09-18T08:03:00.000Z",
  engineTimestamp: "2026-09-18T08:03:00.010Z",
  sequence: "84",
});

function success(data: unknown): Response {
  return new Response(JSON.stringify({ data, meta: { requestId: "day44-test" } }), {
    headers: { "content-type": "application/json" },
  });
}

function failure(status: number, code: string): Response {
  return new Response(
    JSON.stringify({
      error: { code, message: "Request failed" },
      meta: { requestId: "error" },
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

type MockRoute =
  Response | ((input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>);

function requestPath(input: RequestInfo | URL): string {
  return new URL(requestUrl(input), "https://web.example.test").pathname;
}

function requestUrl(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function requestJson(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as unknown;
}

function installFetch(overrides: Readonly<Record<string, MockRoute>> = {}) {
  const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
  const history = (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
      "https://web.example.test",
    );
    const symbol = url.pathname.split("/").at(-2);
    return success({
      symbol,
      interval: url.searchParams.get("interval"),
      bars: [
        {
          openTime: "2026-09-18T07:00:00.000Z",
          open: "1.1234",
          high: "1.1245",
          low: "1.123",
          close: "1.1241",
          isOpen: false,
        },
      ],
    });
  };
  const routes: Record<string, MockRoute> = {
    "GET /api/v1/me": success(trader),
    "GET /api/v1/trading/accounts": success([account]),
    ["GET " + accountBase + "/entitlement"]: success({
      validUntil: "2099-10-13T00:00:00.000Z",
      asOf: "2026-10-13T00:00:00.000Z",
      exposureAllowed: true,
      reason: null,
      independentRiskStatus: "ACTIVE",
      session: {
        code: "MARKET_OPEN",
        executable: true,
        exposureAllowed: true,
        mandatoryCloseAt: null,
        fridayMarketCloseAt: null,
      },
      unresolvedClosures: [],
    }),
    "GET /api/v1/trading/symbols": success(symbols),
    "GET /api/v1/trading/symbols/EURUSD/bars": history,
    "GET /api/v1/trading/symbols/XAUUSD/bars": history,
    ["GET " + accountBase + "/snapshot"]: success(snapshot),
    ["GET " + accountBase + "/orders"]: success([pendingOrder]),
    ["GET " + accountBase + "/positions"]: success([position]),
    "POST /api/v1/realtime/ticket": success({ ticket: "opaque-ticket-1", expiresIn: 30 }),
    ["POST " + accountBase + "/orders"]: success(acceptedOrder),
    ["POST " + accountBase + "/orders/" + ORDER_ID + "/cancel"]: success({
      ...pendingOrder,
      status: "CANCELLED",
      cancelledAt: "2026-09-18T08:04:00.000Z",
    }),
    ...overrides,
  };
  const fetchSpy = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const key = (init?.method ?? "GET") + " " + requestPath(input);
    const route = routes[key];
    if (route === undefined) throw new Error("Unmocked request: " + key);
    return route instanceof Response ? route.clone() : route(input, init);
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

class FakeBrowserSocket {
  static instances: FakeBrowserSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly sent: string[] = [];

  constructor(readonly url: string) {
    FakeBrowserSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  message(frame: TraderRealtimeServerFrame): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }
}

function renderTerminal() {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={["/app/trading"]}>
          <Routes>
            <Route path="/app/trading" element={<TradingTerminalRoute />} />
            <Route path="/login" element={<h1>Login destination</h1>} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

async function connectRealtime(): Promise<FakeBrowserSocket> {
  await waitFor(() => expect(FakeBrowserSocket.instances).toHaveLength(1));
  const socket = FakeBrowserSocket.instances[0];
  if (socket === undefined) throw new Error("Expected realtime socket");
  act(() => {
    socket.open();
    socket.message({ v: 1, type: "AUTH_OK", accounts: [ACCOUNT_ID] });
    socket.message({ v: 1, type: "SNAPSHOT", accounts: [realtimeAccount], quotes: [] });
    socket.message({
      v: 1,
      type: "SNAPSHOT",
      accounts: [realtimeAccount],
      quotes: [
        {
          ...quote,
          providerTimestamp: new Date().toISOString(),
          engineTimestamp: new Date().toISOString(),
        },
      ],
    });
  });
  return socket;
}

beforeEach(() => {
  FakeBrowserSocket.instances = [];
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  vi.stubEnv("NEXT_PUBLIC_REALTIME_URL", "wss://realtime.example.test/realtime");
  vi.stubGlobal("WebSocket", FakeBrowserSocket);
  vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
  document.cookie = "pf_csrf=day44-csrf-proof; path=/";
});

describe("Day 44 trading terminal", () => {
  const precisionCases = [
    {
      symbol: "EURUSD",
      assetClass: "FOREX",
      digits: 5,
      tickSize: "0.00001",
      bid: "1.08500",
      ask: "1.08510",
      displayBid: "1.08500",
      displayAsk: "1.08510",
    },
    {
      symbol: "GBPUSD",
      assetClass: "FOREX",
      digits: 5,
      tickSize: "0.00001",
      bid: "1.29415",
      ask: "1.29420",
      displayBid: "1.29415",
      displayAsk: "1.29420",
    },
    {
      symbol: "USDJPY",
      assetClass: "FOREX",
      digits: 3,
      tickSize: "0.001",
      bid: "149.300",
      ask: "149.310",
      displayBid: "149.300",
      displayAsk: "149.310",
    },
    {
      symbol: "XAUUSD",
      assetClass: "METAL",
      digits: 2,
      tickSize: "0.01",
      bid: "2650.40",
      ask: "2650.50",
      displayBid: "2,650.40",
      displayAsk: "2,650.50",
    },
    {
      symbol: "US30",
      assetClass: "INDEX",
      digits: 1,
      tickSize: "0.1",
      bid: "42000",
      ask: "42001.1",
      displayBid: "42,000.0",
      displayAsk: "42,001.1",
    },
    {
      symbol: "US500",
      assetClass: "INDEX",
      digits: 2,
      tickSize: "0.01",
      bid: "5700.5",
      ask: "5700.6",
      displayBid: "5,700.50",
      displayAsk: "5,700.60",
    },
    {
      symbol: "JP225",
      assetClass: "INDEX",
      digits: 0,
      tickSize: "1",
      bid: "38500.00000000",
      ask: "38501.00000000",
      displayBid: "38,500",
      displayAsk: "38,501",
    },
  ] as const;
  const precisionCatalog = precisionCases.map(({ symbol, assetClass, digits, tickSize }) => ({
    symbol,
    assetClass,
    digits,
    tickSize,
    enabled: true,
    orderTypes: ["MARKET", "LIMIT", "STOP"],
  }));

  it("uses each watchlist row and selected workspace symbol precision across switches", async () => {
    const historyRoutes = Object.fromEntries(
      precisionCases.map((entry) => [
        `GET /api/v1/trading/symbols/${entry.symbol}/bars`,
        success({ symbol: entry.symbol, interval: "1h", bars: [] }),
      ]),
    );
    installFetch({ ...historyRoutes, "GET /api/v1/trading/symbols": success(precisionCatalog) });
    renderTerminal();
    const socket = await connectRealtime();
    act(() => {
      for (const entry of precisionCases)
        socket.message({
          v: 1,
          type: "QUOTE",
          quote: {
            ...quote,
            symbol: entry.symbol,
            bid: entry.bid,
            ask: entry.ask,
            engineTimestamp: new Date().toISOString(),
          },
        });
    });
    for (const entry of precisionCases) {
      const row = screen.getByRole("button", { name: new RegExp(entry.symbol) });
      expect(row).toHaveTextContent(entry.displayBid);
      expect(row).toHaveTextContent(entry.displayAsk);
      await userEvent.click(row);
      expect(screen.getByRole("heading", { name: entry.symbol })).toBeVisible();
      expect(screen.getByText("Bid", { selector: "dt" }).nextElementSibling).toHaveTextContent(
        entry.displayBid,
      );
      expect(screen.getByText("Ask", { selector: "dt" }).nextElementSibling).toHaveTextContent(
        entry.displayAsk,
      );
    }
  }, 30_000);

  it("formats mixed-symbol orders and positions from their own catalog entries, with USD margin and separate volume", async () => {
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    installFetch({
      "GET /api/v1/trading/symbols": success(precisionCatalog),
      ["GET " + accountBase + "/orders"]: success(
        precisionCases.map((entry, index) => ({
          ...pendingOrder,
          id: `order-${index}`,
          symbol: entry.symbol,
          requestedVolume: "0.50000000",
          requestedPrice: entry.bid,
          stopLoss: entry.bid,
          takeProfit: entry.ask,
        })),
      ),
      ["GET " + accountBase + "/positions"]: success(
        precisionCases.map((entry, index) => ({
          ...position,
          id: `position-${index}`,
          symbol: entry.symbol,
          initialVolume: "1.00000000",
          openVolume: "0.50000000",
          entryPrice: entry.bid,
          stopLoss: entry.bid,
          takeProfit: entry.ask,
        })),
      ),
    });
    renderTerminal();
    await screen.findByRole("table", {}, { timeout: 10_000 });
    for (const entry of precisionCases) {
      const row = within(screen.getByRole("table")).getByText(entry.symbol).closest("tr")!;
      const cells = within(row).getAllByRole("cell");
      expect(cells[3]).toHaveTextContent("0.50");
      expect(cells[4]?.textContent).toBe(entry.displayBid);
      expect(cells[5]?.textContent).toBe(entry.displayBid);
      expect(cells[6]?.textContent).toBe(entry.displayAsk);
    }
    await userEvent.click(screen.getByRole("tab", { name: "Positions" }));
    for (const entry of precisionCases) {
      const row = within(screen.getByRole("table")).getByText(entry.symbol).closest("tr")!;
      const cells = within(row).getAllByRole("cell");
      expect(cells[2]?.textContent).toBe("1.00");
      expect(cells[3]?.textContent).toBe("0.50");
      expect(cells[4]?.textContent).toBe(entry.displayBid);
      expect(cells[5]?.textContent).toBe("USD 100.00");
      expect(cells[6]?.textContent).toBe(entry.displayBid);
      expect(cells[7]?.textContent).toBe(entry.displayAsk);
    }
  }, 15_000);

  it("shows an unavailable price when row metadata is missing instead of guessing precision", async () => {
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    installFetch({
      ["GET " + accountBase + "/orders"]: success([
        {
          ...pendingOrder,
          symbol: "USDJPY",
          requestedPrice: "149.300",
          stopLoss: "148.000",
          takeProfit: "150.000",
        },
      ]),
    });
    renderTerminal();
    const table = await screen.findByRole("table");
    const cells = within(within(table).getByText("USDJPY").closest("tr")!).getAllByRole("cell");
    expect(cells[3]?.textContent).toBe("1.00");
    for (const index of [4, 5, 6]) expect(cells[index]?.textContent).toBe("—");
  });

  it("subscribes to live markets with zero accounts and cannot submit account commands", async () => {
    const fetchSpy = installFetch({ "GET /api/v1/trading/accounts": success([]) });
    renderTerminal();
    expect(await screen.findByText("Trading account required")).toBeVisible();
    await waitFor(() => expect(FakeBrowserSocket.instances).toHaveLength(1));
    const socket = FakeBrowserSocket.instances[0]!;
    act(() => {
      socket.open();
      socket.message({ v: 1, type: "AUTH_OK", accounts: [] });
      socket.message({ v: 1, type: "SNAPSHOT", accounts: [], quotes: [] });
      socket.message({
        v: 1,
        type: "QUOTE",
        quote: {
          ...quote,
          providerTimestamp: new Date().toISOString(),
          engineTimestamp: new Date().toISOString(),
        },
      });
    });
    expect(socket.sent.map((raw) => JSON.parse(raw) as unknown)).toEqual([
      { v: 1, type: "AUTH", token: "opaque-ticket-1" },
      { v: 1, type: "SUBSCRIBE", symbols: ["EURUSD", "XAUUSD"] },
    ]);
    expect(await screen.findByText("Live quote")).toBeVisible();
    expect(screen.getByRole("button", { name: "Place order" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Close position/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /XAUUSD/ }).closest("button")!);
    expect(await screen.findByRole("heading", { name: "XAUUSD" })).toBeVisible();
    expect(await screen.findByLabelText("Latest historical candle")).toHaveTextContent("XAUUSD");
    expect(
      fetchSpy.mock.calls.filter(([input]) => requestPath(input).includes("/trading/accounts/")),
    ).toHaveLength(0);
    expect(
      fetchSpy.mock.calls.filter(
        ([input, init]) =>
          init?.method === "POST" && requestPath(input).startsWith("/api/v1/trading/"),
      ),
    ).toHaveLength(0);
  });

  it("keeps healthy quotes visible while unavailable account risk blocks orders", async () => {
    installFetch();
    renderTerminal();
    const socket = await connectRealtime();
    act(() =>
      socket.message({
        v: 1,
        type: "ACCOUNT_RISK",
        account: {
          ...realtimeAccount,
          riskAvailability: "UNAVAILABLE",
          riskAsOf: null,
          equity: null,
          floatingPnl: null,
          usedMargin: null,
          freeMargin: null,
        },
      }),
    );
    expect(screen.getByText("Live quote")).toBeVisible();
    expect(screen.getByRole("button", { name: "Place Buy MARKET Order" })).toBeDisabled();
  });

  it("marks old symbol quotes stale on a live socket", async () => {
    installFetch();
    renderTerminal();
    const socket = await connectRealtime();
    act(() => socket.message({ v: 1, type: "QUOTE", quote }));
    expect(screen.getByText("Quote stale")).toBeVisible();
  });

  it("loads a 1000-candle history window and changes the timeframe without changing live quotes", async () => {
    const fetchSpy = installFetch();
    renderTerminal();
    await connectRealtime();
    await screen.findByLabelText("Latest historical candle");
    await waitFor(() =>
      expect(screen.getByLabelText("Latest historical candle")).toHaveTextContent(
        "EURUSD 1h. Candle opened",
      ),
    );
    expect(
      fetchSpy.mock.calls.some(([input]) =>
        requestUrl(input).includes("/symbols/EURUSD/bars?interval=1h&limit=1000"),
      ),
    ).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "5m" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Latest historical candle")).toHaveTextContent(
        "EURUSD 5m. Candle opened",
      ),
    );
    expect(
      fetchSpy.mock.calls.some(([input]) =>
        requestUrl(input).includes("/symbols/EURUSD/bars?interval=5m&limit=1000"),
      ),
    ).toBe(true);
    expect(screen.getAllByText("1.12346").length).toBeGreaterThan(0);
  }, 15_000);

  it("renders the authenticated loading state without fake trading values", () => {
    installFetch({ "GET /api/v1/me": () => new Promise<Response>(() => undefined) });
    renderTerminal();

    expect(screen.getByLabelText("Loading trading terminal")).toHaveAttribute("aria-busy", "true");
    expect(document.body).not.toHaveTextContent(/NaN|undefined/);
  });

  it("renders the real catalog, quote, account risk, and position close action", async () => {
    installFetch();
    renderTerminal();
    await connectRealtime();

    expect(
      await screen.findByRole("heading", { name: "Authoritative market workspace" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Trading", hidden: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getAllByText("EURUSD").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1.12346").length).toBeGreaterThan(0);
    expect(screen.getAllByText("1.12356").length).toBeGreaterThan(0);
    expect(screen.getByText("USD 100,010.00")).toBeVisible();
    expect(screen.getByText("Available")).toBeVisible();
    expect(document.querySelector("canvas")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/spread|session high|session low/i);

    await userEvent.click(screen.getByRole("tab", { name: "Positions" }));
    expect(screen.getByText("1.12100")).toBeVisible();
    expect(screen.getByRole("button", { name: "Close" })).toBeVisible();
  });

  it("preserves the in-progress order ticket and realtime connection while toggling desktop navigation", async () => {
    installDesktopMediaQuery(true);
    const user = userEvent.setup();
    installFetch();
    renderTerminal();
    await connectRealtime();
    const volume = await screen.findByLabelText("Volume");
    const trigger = screen.getByRole("button", { name: "Open navigation" });

    await user.type(volume, "1.25000000");
    await user.click(trigger);

    expect(trigger).toHaveAttribute("aria-controls", "trader-desktop-navigation");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(volume).toHaveValue("1.25000000");
    expect(FakeBrowserSocket.instances).toHaveLength(1);

    await user.click(trigger);
    expect(volume).toHaveValue("1.25000000");
    expect(FakeBrowserSocket.instances).toHaveLength(1);
  });

  it.each(["full", "partial"] as const)(
    "confirms a %s close and refreshes authoritative position volume",
    async (mode) => {
      const accountBase = `/api/v1/trading/accounts/${ACCOUNT_ID}`;
      let closed = false;
      const fetchSpy = installFetch({
        ["GET " + accountBase + "/positions"]: () =>
          success(
            closed
              ? mode === "full"
                ? []
                : [{ ...position, openVolume: "0.25000000", version: "2" }]
              : [{ ...position, openVolume: "0.75000000" }],
          ),
        ["POST " + accountBase + "/positions/" + position.id + "/close"]: () => {
          closed = true;
          return success({
            executionId: "execution-1",
            positionId: position.id,
            closedVolume: mode === "full" ? "0.75000000" : "0.50000000",
            remainingVolume: mode === "full" ? "0.00000000" : "0.25000000",
            positionVersion: "2",
            replayed: false,
          });
        },
      });
      renderTerminal();
      await screen.findByRole("tab", { name: "Positions" });
      await userEvent.click(screen.getByRole("tab", { name: "Positions" }));
      await userEvent.click(await screen.findByRole("button", { name: "Close" }));
      expect(closed).toBe(false);
      if (mode === "partial") {
        await userEvent.click(screen.getByLabelText("Partial Close"));
        await userEvent.type(screen.getByLabelText("Close volume"), "0.50000000");
      }
      await userEvent.click(screen.getByRole("button", { name: `Confirm ${mode} close` }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
      if (mode === "full") expect(await screen.findByText("No open positions")).toBeVisible();
      else expect(await screen.findByText("0.25")).toBeVisible();
      const closeCalls = fetchSpy.mock.calls.filter(
        ([input, init]) =>
          init?.method === "POST" &&
          requestPath(input).endsWith("/positions/" + position.id + "/close"),
      );
      expect(closeCalls).toHaveLength(1);
      expect(requestJson(closeCalls[0]?.[1])).toEqual({
        volume: mode === "full" ? "0.75000000" : "0.50000000",
      });
      expect(new Headers(closeCalls[0]?.[1]?.headers).get("idempotency-key")).toBe(
        "00000000-0000-4000-8000-000000000001",
      );
    },
  );

  it("renders truthful empty and unavailable states", async () => {
    installFetch({ "GET /api/v1/trading/accounts": success([]) });
    const view = renderTerminal();
    expect(await screen.findByText("Trading account required")).toBeVisible();
    view.unmount();

    installFetch();
    renderTerminal();
    expect(
      await screen.findByRole("heading", { name: "Authoritative market workspace" }),
    ).toBeVisible();
    expect(screen.getByText("Quote unavailable")).toBeVisible();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(await screen.findByText("Waiting for risk snapshot")).toBeVisible();
  });

  it("renders a recoverable bootstrap network error without invented values", async () => {
    installFetch({
      "GET /api/v1/trading/accounts": () => {
        throw new TypeError("Offline");
      },
    });
    renderTerminal();

    expect(await screen.findByText("Trading terminal unavailable")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry terminal load" })).toBeVisible();
    expect(document.body).not.toHaveTextContent(/NaN|undefined/);
  });

  it("submits MARKET once and never presents ACCEPTED as FILLED", async () => {
    const user = userEvent.setup();
    const fetchSpy = installFetch();
    renderTerminal();
    await connectRealtime();

    await user.type(screen.getByLabelText("Volume"), "1.25000000");
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));

    expect(
      await screen.findByText(/Order accepted by Engine\. Awaiting execution state\./),
    ).toBeVisible();
    expect(screen.queryByText("Trade filled")).not.toBeInTheDocument();
    const orderCall = fetchSpy.mock.calls.find(
      ([input, init]) =>
        requestPath(input).endsWith("/" + ACCOUNT_ID + "/orders") && init?.method === "POST",
    );
    expect(requestJson(orderCall?.[1])).toEqual({
      orderType: "MARKET",
      side: "BUY",
      symbol: "EURUSD",
      requestedVolume: "1.25000000",
    });
    const headers = new Headers(orderCall?.[1]?.headers);
    expect(headers.get("idempotency-key")).toBe("00000000-0000-4000-8000-000000000001");
    expect(headers.get("x-csrf-token")).toBe("day44-csrf-proof");
  });

  it.each(["LIMIT", "STOP"] as const)(
    "submits %s with requested price, SELL, stop loss, and take profit",
    async (orderType) => {
      const user = userEvent.setup();
      const fetchSpy = installFetch();
      renderTerminal();
      await connectRealtime();

      await user.click(screen.getByRole("button", { name: "SELL" }));
      await user.click(screen.getByRole("combobox", { name: "Order type" }));
      await user.click(await screen.findByRole("option", { name: orderType }));
      await user.type(screen.getByLabelText("Volume"), "2.50000000");
      await user.type(screen.getByLabelText("Requested price"), "1.12345");
      await user.type(screen.getByLabelText("Stop loss"), "1.10000001");
      await user.type(screen.getByLabelText("Take profit"), "1.23456789");
      await user.click(screen.getByRole("button", { name: `Place Sell ${orderType} Order` }));

      await screen.findByText(/Order accepted by Engine\. Awaiting execution state\./);
      const orderCall = fetchSpy.mock.calls.find(
        ([input, init]) =>
          requestPath(input).endsWith("/" + ACCOUNT_ID + "/orders") && init?.method === "POST",
      );
      expect(requestJson(orderCall?.[1])).toEqual({
        orderType,
        side: "SELL",
        symbol: "EURUSD",
        requestedVolume: "2.50000000",
        requestedPrice: "1.12345",
        stopLoss: "1.10000001",
        takeProfit: "1.23456789",
      });
    },
    10_000,
  );

  it("blocks ordinary resubmission and retries an uncertain command with the same identity", async () => {
    const user = userEvent.setup();
    const randomUuidSpy = vi.spyOn(crypto, "randomUUID");
    let placementCalls = 0;
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    const fetchSpy = installFetch({
      ["POST " + accountBase + "/orders"]: () => {
        placementCalls += 1;
        if (placementCalls === 1) throw new TypeError("Network uncertainty");
        return success(acceptedOrder);
      },
    });
    renderTerminal();
    await connectRealtime();

    await user.type(screen.getByLabelText("Volume"), "1.00000000");
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));
    expect(
      await screen.findByRole("button", { name: "Retry same order" }, { timeout: 5_000 }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "BUY" }));
    expect(screen.getByRole("button", { name: "Retry same order" })).toBeVisible();
    const blockedPlace = screen.getByRole("button", { name: "Edit to place a new order" });
    expect(blockedPlace).toBeDisabled();
    const form = blockedPlace.closest("form");
    if (form === null) throw new Error("Expected the order form");
    fireEvent.submit(form);
    expect(placementCalls).toBe(1);
    expect(randomUuidSpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Retry same order" }));
    expect(
      await screen.findByText(/Order accepted by Engine\. Awaiting execution state\./),
    ).toBeVisible();

    const calls = fetchSpy.mock.calls.filter(
      ([input, init]) =>
        requestPath(input).endsWith("/" + ACCOUNT_ID + "/orders") && init?.method === "POST",
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[1]?.body).toBe(calls[1]?.[1]?.body);
    expect(new Headers(calls[0]?.[1]?.headers).get("idempotency-key")).toBe(
      new Headers(calls[1]?.[1]?.headers).get("idempotency-key"),
    );
  }, 10_000);

  it.each([
    [
      "NEWS_RESTRICTED",
      "New funded exposure is blocked during the global high-impact news blackout. No strike is recorded.",
    ],
    [
      "NEWS_CALENDAR_UNAVAILABLE",
      "New funded exposure is blocked until verified calendar coverage is restored. You can still close positions or cancel orders.",
    ],
    [
      "NEWS_LIQUIDATION_PENDING",
      "New funded exposure is blocked while news closures and cancellations reconcile. You can still reduce exposure.",
    ],
  ])("renders non-punitive %s rejection without claiming a strike", async (code, message) => {
    const user = userEvent.setup();
    installFetch({
      ["POST /api/v1/trading/accounts/" + ACCOUNT_ID + "/orders"]: failure(409, code),
    });
    renderTerminal();
    await connectRealtime();
    await user.type(screen.getByLabelText("Volume"), "1.00000000");
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByText(/may have recorded a news strike/i)).not.toBeInTheDocument();
  });

  it("follows the existing session convention when order placement returns 401", async () => {
    const user = userEvent.setup();
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    installFetch({
      ["POST " + accountBase + "/orders"]: failure(401, "AUTHENTICATION_REQUIRED"),
    });
    renderTerminal();
    await connectRealtime();

    await user.type(screen.getByLabelText("Volume"), "1.00000000");
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));

    expect(await screen.findByRole("heading", { name: "Login destination" })).toBeVisible();
  });

  it("invalidates uncertain retry after a financial edit and gives the new command a new key", async () => {
    const user = userEvent.setup();
    vi.spyOn(crypto, "randomUUID")
      .mockReset()
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000002");
    let placementCalls = 0;
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    const fetchSpy = installFetch({
      ["POST " + accountBase + "/orders"]: () => {
        placementCalls += 1;
        if (placementCalls === 1) throw new TypeError("Network uncertainty");
        return success(acceptedOrder);
      },
    });
    renderTerminal();
    await connectRealtime();

    const volume = screen.getByLabelText("Volume");
    await user.type(volume, "1.00000000");
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));
    expect(await screen.findByRole("button", { name: "Retry same order" })).toBeVisible();
    await user.clear(volume);
    await user.type(volume, "2.00000000");
    expect(screen.queryByRole("button", { name: "Retry same order" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));
    await screen.findByText(/Order accepted by Engine\. Awaiting execution state\./);

    const calls = fetchSpy.mock.calls.filter(
      ([input, init]) =>
        requestPath(input).endsWith("/" + ACCOUNT_ID + "/orders") && init?.method === "POST",
    );
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[0]?.[1]?.headers).get("idempotency-key")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );
    expect(new Headers(calls[1]?.[1]?.headers).get("idempotency-key")).toBe(
      "00000000-0000-4000-8000-000000000002",
    );
    expect(requestJson(calls[1]?.[1])).toMatchObject({ requestedVolume: "2.00000000" });
  });

  it("invalidates uncertain retry after a command identity edit", async () => {
    const user = userEvent.setup();
    vi.spyOn(crypto, "randomUUID")
      .mockReset()
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000002");
    let placementCalls = 0;
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    const fetchSpy = installFetch({
      ["POST " + accountBase + "/orders"]: () => {
        placementCalls += 1;
        if (placementCalls === 1) throw new TypeError("Network uncertainty");
        return success({ ...acceptedOrder, side: "SELL" });
      },
    });
    renderTerminal();
    await connectRealtime();

    await user.type(screen.getByLabelText("Volume"), "1.00000000");
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));
    expect(await screen.findByRole("button", { name: "Retry same order" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "SELL" }));
    expect(screen.queryByRole("button", { name: "Retry same order" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Place Sell MARKET Order" }));
    await screen.findByText(/Order accepted by Engine\. Awaiting execution state\./);

    const calls = fetchSpy.mock.calls.filter(
      ([input, init]) =>
        requestPath(input).endsWith("/" + ACCOUNT_ID + "/orders") && init?.method === "POST",
    );
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[1]?.[1]?.headers).get("idempotency-key")).toBe(
      "00000000-0000-4000-8000-000000000002",
    );
    expect(requestJson(calls[1]?.[1])).toMatchObject({ side: "SELL" });
  });

  it("keeps a newer polling result when the older initial request resolves last", async () => {
    let orderCalls = 0;
    let resolveInitialOrders: ((response: Response) => void) | undefined;
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    installFetch({
      ["GET " + accountBase + "/orders"]: () => {
        orderCalls += 1;
        if (orderCalls === 1) {
          return new Promise<Response>((resolve) => {
            resolveInitialOrders = resolve;
          });
        }
        return success([acceptedOrder]);
      },
    });
    const intervalSpy = vi.spyOn(window, "setInterval");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    renderTerminal();
    await waitFor(() => expect(orderCalls).toBe(1));

    const registration = intervalSpy.mock.calls.find((call) => call[1] === 5000);
    if (registration === undefined || typeof registration[0] !== "function") {
      throw new Error("Expected a five-second polling callback");
    }
    act(() => registration[0]());
    await waitFor(() => expect(orderCalls).toBe(2));
    expect(await screen.findByText("ACCEPTED")).toBeVisible();

    resolveInitialOrders?.(success([pendingOrder]));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("ACCEPTED")).toBeVisible();
    expect(screen.queryByText("PENDING")).not.toBeInTheDocument();
  });

  it("keeps mutation revalidation when an older poll resolves afterward", async () => {
    const user = userEvent.setup();
    let orderCalls = 0;
    let resolvePollOrders: ((response: Response) => void) | undefined;
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    installFetch({
      ["GET " + accountBase + "/orders"]: () => {
        orderCalls += 1;
        if (orderCalls === 1) return success([pendingOrder]);
        if (orderCalls === 2) {
          return new Promise<Response>((resolve) => {
            resolvePollOrders = resolve;
          });
        }
        return success([acceptedOrder]);
      },
    });
    const intervalSpy = vi.spyOn(window, "setInterval");
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    renderTerminal();
    expect(await screen.findByText("PENDING")).toBeVisible();
    await connectRealtime();

    const registration = intervalSpy.mock.calls.find((call) => call[1] === 5000);
    if (registration === undefined || typeof registration[0] !== "function") {
      throw new Error("Expected a five-second polling callback");
    }
    act(() => registration[0]());
    await waitFor(() => expect(orderCalls).toBe(2));

    await user.type(screen.getByLabelText("Volume"), "1.00000000");
    await user.click(screen.getByRole("button", { name: "Place Buy MARKET Order" }));
    await waitFor(() => expect(orderCalls).toBe(3));
    await waitFor(() => expect(screen.queryByText("PENDING")).not.toBeInTheDocument());
    expect(screen.getAllByText("ACCEPTED").length).toBeGreaterThan(0);

    resolvePollOrders?.(success([pendingOrder]));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.queryByText("PENDING")).not.toBeInTheDocument();
    expect(screen.getAllByText("ACCEPTED").length).toBeGreaterThan(0);
  });

  it("ignores a late response from the previously selected account", async () => {
    const user = userEvent.setup();
    const secondAccountId = "PF-TRADING-ACCOUNT-2048";
    const secondAccount = Object.freeze({
      ...account,
      publicAccountId: secondAccountId,
      context: Object.freeze({
        ...account.context,
        challengeId: "20000000-0000-4000-8000-000000000002",
      }),
    });
    const secondSnapshot = Object.freeze({ ...snapshot, publicAccountId: secondAccountId });
    let resolveFirstAccountOrders: ((response: Response) => void) | undefined;
    const firstBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    const secondBase = "/api/v1/trading/accounts/" + secondAccountId;
    installFetch({
      "GET /api/v1/trading/accounts": success([account, secondAccount]),
      ["GET " + firstBase + "/orders"]: () =>
        new Promise<Response>((resolve) => {
          resolveFirstAccountOrders = resolve;
        }),
      ["GET " + secondBase + "/snapshot"]: success(secondSnapshot),
      ["GET " + secondBase + "/orders"]: success([acceptedOrder]),
      ["GET " + secondBase + "/positions"]: success([position]),
    });
    renderTerminal();

    const selectors = await screen.findAllByRole("combobox", { name: "Trading account" });
    const selector = selectors[0];
    if (selector === undefined) throw new Error("Expected a trading-account selector");
    await user.click(selector);
    await user.click(await screen.findByRole("option", { name: new RegExp(secondAccountId) }));
    expect(await screen.findByText("ACCEPTED")).toBeVisible();
    expect(screen.getAllByText(secondAccountId).length).toBeGreaterThan(0);

    resolveFirstAccountOrders?.(success([pendingOrder]));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("ACCEPTED")).toBeVisible();
    expect(screen.queryByText("PENDING")).not.toBeInTheDocument();
  });

  it("cancels a pending order and revalidates authoritative records", async () => {
    const user = userEvent.setup();
    const fetchSpy = installFetch();
    renderTerminal();
    await connectRealtime();
    await screen.findByText("PENDING");

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some(
          ([input, init]) =>
            requestPath(input).endsWith("/" + ORDER_ID + "/cancel") && init?.method === "POST",
        ),
      ).toBe(true),
    );
    await waitFor(() => {
      const orderListCalls = fetchSpy.mock.calls.filter(
        ([input, init]) =>
          requestPath(input).endsWith("/" + ACCOUNT_ID + "/orders") && init?.method === "GET",
      );
      expect(orderListCalls.length).toBeGreaterThan(1);
    });
  });

  it("renders a risk breach and disables new commands", async () => {
    installFetch();
    renderTerminal();
    const socket = await connectRealtime();
    act(() => {
      socket.message({
        v: 1,
        type: "RISK_BREACH",
        publicAccountId: ACCOUNT_ID,
        status: "BREACH_PROCESSING",
        riskBreachId: "risk-breach-1",
        triggeredRuleIds: ["RULE-DAILY-1"],
        detectedAt: "2026-09-18T08:05:00.000Z",
      });
    });

    expect(screen.getByText("Trading risk breach is processing")).toBeVisible();
    expect(screen.getByText(/RULE-DAILY-1/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Place Buy MARKET Order" })).toBeDisabled();
    expect(screen.getByText(/authoritative account status is BREACH_PROCESSING/i)).toBeVisible();
  });

  it("disables new commands for an authoritative locked account state", async () => {
    installFetch();
    renderTerminal();
    const socket = await connectRealtime();
    act(() => {
      socket.message({
        v: 1,
        type: "ACCOUNT_STATUS",
        publicAccountId: ACCOUNT_ID,
        status: "LOCKED",
      });
    });

    expect(screen.getByRole("button", { name: "Place Buy MARKET Order" })).toBeDisabled();
    expect(screen.getByText(/authoritative account status is LOCKED/i)).toBeVisible();
  });

  it("polls at five seconds without overlap, stays visibility-aware, and aborts on unmount", async () => {
    let orderCalls = 0;
    let positionCalls = 0;
    let resolveOrders: ((response: Response) => void) | undefined;
    let resolvePositions: ((response: Response) => void) | undefined;
    const outstanding = { signal: null as AbortSignal | null };
    const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;
    installFetch({
      ["GET " + accountBase + "/orders"]: (_input, init) => {
        orderCalls += 1;
        if (orderCalls === 1) return success([pendingOrder]);
        outstanding.signal = init?.signal ?? null;
        return new Promise<Response>((resolve) => {
          resolveOrders = resolve;
        });
      },
      ["GET " + accountBase + "/positions"]: () => {
        positionCalls += 1;
        if (positionCalls === 1) return success([position]);
        return new Promise<Response>((resolve) => {
          resolvePositions = resolve;
        });
      },
    });
    const intervalSpy = vi.spyOn(window, "setInterval");
    const visibilitySpy = vi.spyOn(document, "visibilityState", "get");
    visibilitySpy.mockReturnValue("visible");
    const view = renderTerminal();
    await screen.findByText("PENDING");

    const registration = intervalSpy.mock.calls.find((call) => call[1] === 5000);
    if (registration === undefined || typeof registration[0] !== "function") {
      throw new Error("Expected a five-second polling callback");
    }
    const poll = registration[0];
    visibilitySpy.mockReturnValue("hidden");
    await act(async () => {
      poll();
      await Promise.resolve();
    });
    expect(orderCalls).toBe(1);
    expect(positionCalls).toBe(1);

    visibilitySpy.mockReturnValue("visible");
    await act(async () => {
      poll();
      poll();
      await Promise.resolve();
    });
    expect(orderCalls).toBe(2);
    expect(positionCalls).toBe(2);
    expect(outstanding.signal?.aborted).toBe(false);

    view.unmount();
    expect(outstanding.signal?.aborted).toBe(true);
    resolveOrders?.(success([acceptedOrder]));
    resolvePositions?.(success([position]));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      poll();
      await Promise.resolve();
    });
    expect(orderCalls).toBe(2);
    expect(positionCalls).toBe(2);
  });

  it("redirects a definitive session 401", async () => {
    installFetch({ "GET /api/v1/me": failure(401, "AUTHENTICATION_REQUIRED") });
    renderTerminal();
    expect(await screen.findByRole("heading", { name: "Login destination" })).toBeVisible();
  });
});

describe("PERF-3 terminal refresh cadence", () => {
  const accountBase = "/api/v1/trading/accounts/" + ACCOUNT_ID;

  function orderRequests(fetchSpy: ReturnType<typeof installFetch>): number {
    return fetchSpy.mock.calls.filter(
      ([input, init]) =>
        (init?.method ?? "GET") === "GET" && requestPath(input) === accountBase + "/orders",
    ).length;
  }

  async function advance(milliseconds: number): Promise<void> {
    await act(async () => {
      vi.advanceTimersByTime(milliseconds);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
  }

  function useFakeIntervals(): void {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("polls every 5 seconds while the socket is not connected (12 requests per minute)", async () => {
    useFakeIntervals();
    const fetchSpy = installFetch();
    renderTerminal();
    await screen.findByText("PENDING");
    const baseline = orderRequests(fetchSpy);

    for (let step = 0; step < 12; step += 1) await advance(5_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(12);
  });

  const emptyLists = {
    ["GET " + accountBase + "/orders"]: () => success([]),
    ["GET " + accountBase + "/positions"]: () => success([]),
  };

  async function perMinute(
    overrides: Parameters<typeof installFetch>[0],
    waitFor_: () => Promise<unknown>,
    step: number,
  ): Promise<number> {
    useFakeIntervals();
    const fetchSpy = installFetch(overrides);
    renderTerminal();
    await waitFor_();
    await connectRealtime();
    const baseline = orderRequests(fetchSpy);
    for (let elapsed = 0; elapsed < 60_000; elapsed += step) await advance(step);
    return orderRequests(fetchSpy) - baseline;
  }

  it("polls every 30 seconds while the socket is live and nothing is open (2 per minute)", async () => {
    useFakeIntervals();
    const fetchSpy = installFetch(emptyLists);
    renderTerminal();
    await screen.findByText("No orders");
    await connectRealtime();
    const baseline = orderRequests(fetchSpy);

    await advance(29_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(0);
    await advance(1_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(1);
    await advance(30_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(2);
  });

  it("polls every 10 seconds while live with an open position (6 per minute)", async () => {
    const count = await perMinute(
      { ["GET " + accountBase + "/orders"]: () => success([]) },
      () => screen.findByText("No orders"),
      10_000,
    );
    expect(count).toBe(6);
  });

  it("polls every 10 seconds while live with a pending order only (6 per minute)", async () => {
    const count = await perMinute(
      { ["GET " + accountBase + "/positions"]: () => success([]) },
      () => screen.findByText("PENDING"),
      10_000,
    );
    expect(count).toBe(6);
  });

  it("switches between 10 and 30 seconds with the loaded lists, with one interval", async () => {
    useFakeIntervals();
    let open = false;
    const fetchSpy = installFetch({
      ["GET " + accountBase + "/orders"]: () => success([]),
      ["GET " + accountBase + "/positions"]: () => success(open ? [position] : []),
    });
    renderTerminal();
    await screen.findByText("No orders");
    await connectRealtime();
    const timers = vi.getTimerCount();
    const baseline = orderRequests(fetchSpy);

    open = true;
    await advance(30_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(1);
    expect(vi.getTimerCount()).toBe(timers);
    await advance(10_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(2);

    open = false;
    await advance(10_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(3);
    await advance(10_000);
    await advance(10_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(3);
    await advance(10_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(4);
    expect(vi.getTimerCount()).toBe(timers);
  });

  it("returns to the 5-second poll when the socket drops", async () => {
    useFakeIntervals();
    const fetchSpy = installFetch();
    renderTerminal();
    await screen.findByText("PENDING");
    const socket = await connectRealtime();
    const baseline = orderRequests(fetchSpy);

    act(() => {
      socket.onclose?.(new CloseEvent("close"));
    });
    for (let step = 0; step < 3; step += 1) await advance(5_000);
    expect(orderRequests(fetchSpy) - baseline).toBe(3);
  });

  it("refreshes once when an account frame shows a balance or margin change", async () => {
    useFakeIntervals();
    const fetchSpy = installFetch();
    renderTerminal();
    await screen.findByText("PENDING");
    const socket = await connectRealtime();
    const baseline = orderRequests(fetchSpy);

    act(() => {
      socket.message({
        v: 1,
        type: "ACCOUNT_RISK",
        account: { ...realtimeAccount, floatingPnl: "11.00000000", equity: "100011.00000000" },
      });
    });
    await advance(0);
    expect(orderRequests(fetchSpy) - baseline).toBe(0);

    act(() => {
      socket.message({
        v: 1,
        type: "ACCOUNT_RISK",
        account: { ...realtimeAccount, usedMargin: "0.00000000", freeMargin: "100010.00000000" },
      });
    });
    await waitFor(() => expect(orderRequests(fetchSpy) - baseline).toBe(1));
  });

  it("coalesces a burst of account frames into one in-flight refresh and one follow-up", async () => {
    useFakeIntervals();
    let calls = 0;
    let release: ((response: Response) => void) | undefined;
    const fetchSpy = installFetch({
      ["GET " + accountBase + "/orders"]: () => {
        calls += 1;
        if (calls !== 2) return success([pendingOrder]);
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      },
    });
    renderTerminal();
    await screen.findByText("PENDING");
    const socket = await connectRealtime();
    const baseline = orderRequests(fetchSpy);

    act(() => {
      for (let step = 1; step <= 8; step += 1) {
        socket.message({
          v: 1,
          type: "ACCOUNT_RISK",
          account: { ...realtimeAccount, balance: String(100000 + step) + ".00000000" },
        });
      }
    });
    await advance(0);
    expect(orderRequests(fetchSpy) - baseline).toBe(1);

    release?.(success([pendingOrder]));
    await advance(0);
    await waitFor(() => expect(orderRequests(fetchSpy) - baseline).toBe(2));
    await advance(0);
    expect(orderRequests(fetchSpy) - baseline).toBe(2);
  });
});
