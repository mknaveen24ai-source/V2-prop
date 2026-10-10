import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AnalyticsMetricRoute } from "../routes/analytics-metric-route";
import { AnalyticsRoute } from "../routes/analytics-route";
import { AdminApiError } from "../lib/api-client";
import { adminAnalyticsCsv, parseAdminAnalytics } from "../lib/insights-api";
import { installFetch, ok, fail } from "./fixtures";

function metric(
  id: string,
  group: "EXECUTIVE" | "RISK",
  value: string | null,
  status: "AVAILABLE" | "NO_DATA",
) {
  return {
    id,
    group,
    name: id === "gross_settled_sales" ? "Gross settled challenge sales" : "Win rate",
    businessQuestion: `What is ${id}?`,
    unit: id === "gross_settled_sales" ? "USD" : "PERCENT",
    formula: `Authoritative formula for ${id}`,
    source: "durable_table",
    dateBasis: "UTC event timestamp in the requested window",
    timezone: "UTC",
    filters: ["from", "to"],
    exclusions: "Test and simulation records",
    freshness: "LIVE_QUERY",
    drilldown:
      id === "gross_settled_sales" ? "/orders?paymentStatus=CONFIRMED" : "/traders?status=ACTIVE",
    permission: "ANALYTICS_READ",
    emptyBehavior: "Returns NO_DATA when the cohort is empty.",
    nullStatus: "NO_DATA",
    value,
    status,
  };
}

const analytics = {
  generatedAt: "2026-09-23T12:00:00.000Z",
  dataAsOf: "2026-09-23T12:00:00.000Z",
  timezone: "UTC",
  window: {
    from: "2026-09-01",
    to: "2026-09-23",
    fromInclusive: "2026-09-01T00:00:00.000Z",
    toExclusive: "2026-09-24T00:00:00.000Z",
  },
  metricCount: 2,
  groups: [
    {
      id: "EXECUTIVE",
      metrics: [metric("gross_settled_sales", "EXECUTIVE", "123.45", "AVAILABLE")],
    },
    { id: "RISK", metrics: [metric("trade_win_rate", "RISK", null, "NO_DATA")] },
  ],
  series: {
    daily: [
      {
        date: "2026-09-23",
        grossSettledSales: "123.45",
        netClosedPnl: "-1.25",
        riskBreaches: "2",
      },
    ],
  },
  breakdowns: {
    tradingBySymbol: [
      { symbol: "EURUSD", closedTrades: "3", netClosedPnl: "-1.25", winRate: "33.33" },
    ],
  },
};

describe("Admin analytics route", () => {
  it("renders exact values, provenance, explicit nulls, and server-side date filters", async () => {
    const { calls } = installFetch((url) =>
      url.pathname.endsWith("/insights/analytics") ? ok(analytics) : ok({}),
    );
    render(
      <MemoryRouter>
        <AnalyticsRoute />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Business analytics" })).toBeInTheDocument();
    expect(screen.getByText("2 measures")).toBeInTheDocument();
    expect(screen.getAllByText("USD 123.45")).toHaveLength(2);
    expect(screen.getByText("durable_table")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open mapped view for Gross settled challenge sales" }),
    ).toHaveAttribute(
      "href",
      "/analytics/metrics/gross_settled_sales?domain=EXECUTIVE&from=2026-09-01&to=2026-09-23",
    );

    fireEvent.change(screen.getByLabelText("Analytics domain"), { target: { value: "RISK" } });
    expect(
      within(screen.getByRole("region", { name: "Authoritative metric ledger" })).getByText(
        "No data",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open mapped view for Win rate" })).toHaveAttribute(
      "href",
      "/analytics/metrics/trade_win_rate?domain=RISK&from=2026-09-01&to=2026-09-23",
    );

    fireEvent.change(screen.getByLabelText("From date (UTC)"), {
      target: { value: "2026-09-10" },
    });
    fireEvent.change(screen.getByLabelText("Through date (UTC)"), {
      target: { value: "2026-09-12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply window" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.searchParams.get("from") === "2026-09-10" &&
            call.url.searchParams.get("to") === "2026-09-12",
        ),
      ).toBe(true),
    );
  });

  it("switches all six dashboard domains while retaining exact source values and audit tools", async () => {
    installFetch(() => ok(analytics));
    render(
      <MemoryRouter>
        <AnalyticsRoute />
      </MemoryRouter>,
    );
    const dashboard = await screen.findByRole("region", { name: "Business dashboard" });
    for (const domain of [
      "Revenue",
      "Evaluation funnel",
      "Trader performance",
      "Risk",
      "Payout",
      "Platform",
    ]) {
      fireEvent.mouseDown(within(dashboard).getByRole("tab", { name: domain }), {
        button: 0,
        ctrlKey: false,
      });
      fireEvent.click(within(dashboard).getByRole("tab", { name: domain }));
      expect(within(dashboard).getByRole("tab", { name: domain })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    }
    expect(screen.getByRole("heading", { name: "Metric ledger" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export catalog" })).toBeEnabled();
  });

  it("shows loading, a visible error, and a working retry", async () => {
    let succeed = false;
    installFetch(() =>
      succeed ? ok(analytics) : fail(503, "SERVICE_UNAVAILABLE", "Analytics unavailable"),
    );
    render(
      <MemoryRouter>
        <AnalyticsRoute />
      </MemoryRouter>,
    );
    expect(screen.getByRole("status", { name: "Loading data" })).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("Analytics unavailable");
    succeed = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("region", { name: "Business dashboard" })).toBeInTheDocument();
  });
  it("renders explicit empty chart states without inventing revenue", async () => {
    installFetch(() =>
      ok({
        ...analytics,
        series: { daily: [] },
        breakdowns: { tradingBySymbol: [], salesByAccountSize: [] },
      }),
    );
    render(
      <MemoryRouter>
        <AnalyticsRoute />
      </MemoryRouter>,
    );
    const dashboard = await screen.findByRole("region", { name: "Business dashboard" });
    fireEvent.mouseDown(within(dashboard).getByRole("tab", { name: "Revenue" }), {
      button: 0,
      ctrlKey: false,
    });
    expect(within(dashboard).getAllByText("No data in this window")).toHaveLength(2);
  });
  it("renders a shareable evidence view for a metric without a live source module", async () => {
    installFetch((url) => (url.pathname.endsWith("/insights/analytics") ? ok(analytics) : ok({})));
    render(
      <MemoryRouter
        initialEntries={[
          "/analytics/metrics/gross_settled_sales?domain=EXECUTIVE&from=2026-09-01&to=2026-09-23",
        ]}
      >
        <Routes>
          <Route path="/analytics/metrics/:metricId" element={<AnalyticsMetricRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole("heading", { name: "Gross settled challenge sales" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Evidence view active")).toBeInTheDocument();
    expect(screen.getByText("/orders?paymentStatus=CONFIRMED")).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Daily settled sales evidence" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Open source module/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to analytics" })).toHaveAttribute(
      "href",
      "/analytics?domain=EXECUTIVE&from=2026-09-01&to=2026-09-23",
    );
  });

  it("offers the vetted source module from a mapped metric view", async () => {
    installFetch((url) => (url.pathname.endsWith("/insights/analytics") ? ok(analytics) : ok({})));
    render(
      <MemoryRouter
        initialEntries={[
          "/analytics/metrics/trade_win_rate?domain=RISK&from=2026-09-01&to=2026-09-23",
        ]}
      >
        <Routes>
          <Route path="/analytics/metrics/:metricId" element={<AnalyticsMetricRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Win rate" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open source module/ })).toHaveAttribute(
      "href",
      "/traders?status=ACTIVE",
    );
  });

  it("shows an explicit not-found state for a stale metric URL", async () => {
    installFetch((url) => (url.pathname.endsWith("/insights/analytics") ? ok(analytics) : ok({})));
    render(
      <MemoryRouter initialEntries={["/analytics/metrics/retired_metric"]}>
        <Routes>
          <Route path="/analytics/metrics/:metricId" element={<AnalyticsMetricRoute />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Metric not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open metric ledger" })).toHaveAttribute(
      "href",
      "/analytics?domain=EXECUTIVE&from=2026-09-01&to=2026-09-23",
    );
  });

  it("rejects a response whose declared metric count does not match its rows", () => {
    expect(() => parseAdminAnalytics({ ...analytics, metricCount: 99 })).toThrow(AdminApiError);
    expect(() =>
      parseAdminAnalytics({
        ...analytics,
        groups: [
          {
            id: "EXECUTIVE",
            metrics: [metric("gross_settled_sales", "EXECUTIVE", "NaN", "AVAILABLE")],
          },
        ],
        metricCount: 1,
      }),
    ).toThrow(AdminApiError);
  });

  it("exports exact server values and neutralizes spreadsheet formulas", () => {
    const parsed = parseAdminAnalytics({
      ...analytics,
      groups: [
        {
          id: "EXECUTIVE",
          metrics: [
            {
              ...metric("gross_settled_sales", "EXECUTIVE", "-1.25", "AVAILABLE"),
              name: '=HYPERLINK("unsafe")',
            },
          ],
        },
      ],
      metricCount: 1,
    });

    const csv = adminAnalyticsCsv(parsed);

    expect(csv).toContain('"-1.25"');
    expect(csv).not.toContain('"\'-1.25"');
    expect(csv).toContain('"\'=HYPERLINK(""unsafe"")"');
    expect(csv.split("\r\n")).toHaveLength(2);
  });
});
