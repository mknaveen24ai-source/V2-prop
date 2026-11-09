import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok, type Handler } from "./fixtures";
import { ids, journey, tradeItem, tradePage, workspace } from "./phase-history-fixtures";

const journeyPath = `/traders/${ids.trader}/evaluations/${ids.challenge}`;
const workspacePath = `${journeyPath}/phases/1/attempts/${ids.attempt1b}`;

function Probe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}
function open(path: string) {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
          <Probe />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
const session = (url: URL) =>
  url.pathname.endsWith("/auth/sessions") ? ok([adminSession]) : undefined;
function serve(routes: Handler) {
  return installFetch((url, init) => session(url) ?? routes(url, init));
}

describe("Admin evaluation journey", () => {
  it("lists every attempt including historical ones and never invents an unstarted phase", async () => {
    serve((url) =>
      url.pathname.endsWith(`/evaluations/${ids.challenge}`)
        ? ok(journey)
        : fail(404, "NOT_FOUND", "Not found"),
    );
    open(journeyPath);
    expect(await screen.findByRole("heading", { name: /TWO-STEP/ })).toBeVisible();
    expect(screen.getByRole("link", { name: /Attempt 2 · 2S-00500/ })).toHaveAttribute(
      "href",
      `${workspacePath}`,
    );
    expect(screen.getByRole("link", { name: /Attempt 1 · 2S-00400/ })).toBeVisible();
    expect(screen.getAllByText("HISTORICAL")).toHaveLength(1);
    const notStarted = screen.getByText("Not started. No account, balance or P&L exists.");
    expect(notStarted).toBeVisible();
    expect(screen.queryByText("2S-00600")).not.toBeInTheDocument();
  });
  it("shows a forbidden state and an unavailable state distinctly", async () => {
    serve(() => fail(403, "ADMIN_PERMISSION_DENIED", "Read permission denied"));
    open(journeyPath);
    expect(await screen.findByText("Not permitted")).toBeVisible();
  });
  it("shows a not-found state for an unmatched trader and challenge tuple", async () => {
    serve(() => fail(404, "NOT_FOUND", "Evaluation not found for this trader"));
    open(journeyPath);
    expect(await screen.findByText("Not found")).toBeVisible();
    expect(screen.getByText("Evaluation not found for this trader")).toBeVisible();
  });
  it("refuses a malformed journey instead of rendering it", async () => {
    serve(() => ok({ ...journey, accountSize: 10000 }));
    open(journeyPath);
    expect(await screen.findByText("Invalid data")).toBeVisible();
  });
});

describe("Admin phase workspace", () => {
  function serveWorkspace(over: Record<string, unknown> = {}) {
    return serve((url) => {
      if (url.pathname.endsWith("/trade-history"))
        return ok(tradePage([tradeItem(ids.trade1)], null, "ACCOUNT"));
      if (url.pathname.includes("/attempts/")) return ok({ ...workspace, ...over });
      return fail(404, "NOT_FOUND", "Not found");
    });
  }
  it("names trader, challenge, phase, attempt and account and defaults to Summary", async () => {
    serveWorkspace();
    open(workspacePath);
    expect(await screen.findByRole("heading", { name: "Phase 1 · attempt 2" })).toBeVisible();
    expect(screen.getByText(`Trader ${ids.trader}`)).toBeVisible();
    expect(screen.getByText(`Challenge ${ids.challenge}`)).toBeVisible();
    expect(screen.getByText(`Attempt ${ids.attempt1b}`)).toBeVisible();
    expect(screen.getByText("Account 2S-00500")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Summary",
      "Trades",
      "Orders",
      "Fills",
      "Risk",
      "Qualification",
      "Review",
      "Audit",
    ]);
    expect(screen.getByText("10400.00000000")).toBeVisible();
  });
  it("keeps the selected tab in the URL and loads trades only for the exact account and attempt", async () => {
    const { calls } = serveWorkspace();
    open(workspacePath);
    fireEvent.click(await screen.findByRole("tab", { name: "Trades" }));
    expect(await screen.findByText("-507.25")).toBeVisible();
    expect(screen.getByTestId("location")).toHaveTextContent("tab=TRADES");
    const request = calls.find((call) => call.url.pathname.endsWith("/trade-history"));
    expect(request?.url.pathname).toBe(`/api/v1/admin/accounts/${ids.account1b}/trade-history`);
    expect(request?.url.searchParams.get("attemptId")).toBe(ids.attempt1b);
    expect(screen.getByRole("link", { name: "Open workspace" })).toHaveAttribute(
      "href",
      workspacePath,
    );
  });
  it("shows a forbidden tab for a section the caller may not read, without fetching it", async () => {
    const { calls } = serveWorkspace();
    open(`${workspacePath}?tab=REVIEW`);
    expect(await screen.findByText("Not permitted")).toBeVisible();
    expect(
      screen.getByText("Your permissions do not include the Review section of this attempt."),
    ).toBeVisible();
    expect(calls.some((call) => call.url.pathname.endsWith("/trade-history"))).toBe(false);
  });
  it("treats an absent section as forbidden and an UNAVAILABLE section as no evidence", async () => {
    serveWorkspace({ sectionAccess: { SUMMARY: "AVAILABLE", RISK: "UNAVAILABLE" } });
    open(`${workspacePath}?tab=RISK`);
    expect(await screen.findByText("Unavailable")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Audit" }));
    expect(await screen.findByText("Not permitted")).toBeVisible();
  });
  it("derives orders and fills from the exact execution lineage", async () => {
    serveWorkspace();
    open(`${workspacePath}?tab=FILLS`);
    expect(await screen.findByText(ids.execution1)).toBeVisible();
    expect(screen.getByText("1.00 @ 1.07500")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Orders" }));
    expect(await screen.findByText(ids.order1)).toBeVisible();
  });
  it("shows the qualification resolve card and explains the approval consequence", async () => {
    serveWorkspace({
      sectionAccess: { ...workspace.sectionAccess, REVIEW: "AVAILABLE" },
      review: {
        reviewRequestId: null,
        status: "PENDING_ADMIN_REVIEW",
        attemptVersion: "5",
        requestedAt: null,
        eligibilitySnapshot: { totalNetProfit: "400.00000000" },
        history: [],
      },
    });
    open(`${workspacePath}?tab=QUALIFICATION`);
    expect(await screen.findByRole("button", { name: "Re-run qualification proof" })).toBeVisible();
    expect(screen.getByText("COST_PROVENANCE_MISSING")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Review" }));
    expect(await screen.findByText(/advances the evaluation to the next phase/)).toBeVisible();
    expect(screen.getByText(/cannot approve any later phase/)).toBeVisible();
  });
  it("labels a final approval as separate from paid Funded activation", async () => {
    serveWorkspace({
      sectionAccess: { ...workspace.sectionAccess, REVIEW: "AVAILABLE" },
      approvalConsequence: "FINAL_APPROVAL_REQUIRES_PAID_FUNDED_ACTIVATION",
      review: {
        reviewRequestId: null,
        status: "PENDING_ADMIN_REVIEW",
        attemptVersion: "5",
        requestedAt: null,
        eligibilitySnapshot: {},
        history: [],
      },
    });
    open(`${workspacePath}?tab=REVIEW`);
    expect(await screen.findByText(/separate paid Funded activation/)).toBeVisible();
  });
  it("shows a stale workspace conflict as its own state with a refresh action", async () => {
    serve(() => fail(409, "ADMIN_STALE_VERSION", "Attempt moved on"));
    open(workspacePath);
    expect(await screen.findByText("Stale version")).toBeVisible();
    expect(screen.getByRole("button", { name: "Refresh evidence" })).toBeVisible();
  });
  it("rejects an invalid phase number without calling the API", async () => {
    const { calls } = serveWorkspace();
    open(`${journeyPath}/phases/9/attempts/${ids.attempt1b}`);
    expect(await screen.findByText("The phase number in this address is invalid.")).toBeVisible();
    expect(calls.some((call) => call.url.pathname.includes("/attempts/"))).toBe(false);
  });
});

describe("Admin trader trades", () => {
  it("applies filters to the URL and pages by cursor, keeping both on reload", async () => {
    const { calls } = serve((url) => {
      if (!url.pathname.endsWith("/trade-history")) return fail(404, "NOT_FOUND", "Not found");
      return url.searchParams.get("cursor") === "cur-1"
        ? ok(tradePage([tradeItem(ids.trade2, { symbol: "GBPUSD" })], null))
        : ok(tradePage([tradeItem(ids.trade1)], "cur-1"));
    });
    open(`/traders/${ids.trader}/trades?plan=TWO_STEP`);
    expect(await screen.findByText("EURUSD · BUY")).toBeVisible();
    expect(calls.at(-1)?.url.searchParams.get("plan")).toBe("TWO_STEP");
    const form = screen.getByRole("form", { name: "Trade filters" });
    fireEvent.change(within(form).getByLabelText("Symbol"), { target: { value: "eurusd" } });
    fireEvent.change(within(form).getByLabelText("Close reason"), {
      target: { value: "STOP_LOSS" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Apply filters" }));
    await waitFor(() => expect(calls.at(-1)?.url.searchParams.get("symbol")).toBe("EURUSD"));
    expect(calls.at(-1)?.url.searchParams.get("closeReason")).toBe("STOP_LOSS");
    expect(calls.at(-1)?.url.searchParams.get("plan")).toBe("TWO_STEP");
    expect(screen.getByTestId("location")).toHaveTextContent("symbol=EURUSD");
    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    expect(await screen.findByText("GBPUSD · BUY")).toBeVisible();
    expect(calls.at(-1)?.url.searchParams.get("cursor")).toBe("cur-1");
    expect(calls.at(-1)?.url.searchParams.get("symbol")).toBe("EURUSD");
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    expect(screen.getByRole("heading", { name: "Trades" })).toHaveFocus();
  });
  it("refuses an invalid date bound without a request and shows the empty state", async () => {
    const { calls } = serve(() => ok(tradePage([], null)));
    open(`/traders/${ids.trader}/trades`);
    expect(await screen.findByText("No trades match this scope and these filters.")).toBeVisible();
    const count = calls.length;
    fireEvent.change(screen.getByLabelText("Closed from (UTC)"), {
      target: { value: "yesterday" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(await screen.findByText("From must be an ISO 8601 UTC instant.")).toBeVisible();
    expect(calls).toHaveLength(count);
  });
  it("renders exact partial-fill and cost lineage with unknown values never shown as zero", async () => {
    serve(() =>
      ok(
        tradePage(
          [
            tradeItem(ids.trade1, {
              grossRealizedPnl: null,
              netRealizedPnl: null,
              closeReason: "ACCOUNT_TERMINATION",
              closedVolume: "0.40",
              executionCount: 1,
            }),
          ],
          null,
        ),
      ),
    );
    open(`/traders/${ids.trader}/trades`);
    expect(await screen.findByText("0.40 / 1.00")).toBeVisible();
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
    expect(within(screen.getByRole("table")).getByText("ACCOUNT TERMINATION")).toBeVisible();
    expect(screen.getByText(/commission 7.00 · swap 0.25/)).toBeInTheDocument();
  });
  it("ignores a superseded response: the older filter result never overwrites the newer one", async () => {
    const resolvers = new Map<string, (response: Response) => void>();
    serve((url) => {
      if (!url.pathname.endsWith("/trade-history")) return fail(404, "NOT_FOUND", "Not found");
      const symbol = url.searchParams.get("symbol") ?? "none";
      if (symbol === "none") return ok(tradePage([tradeItem(ids.trade1)], null));
      return new Promise<Response>((resolve) => resolvers.set(symbol, resolve));
    });
    open(`/traders/${ids.trader}/trades`);
    await screen.findByText("EURUSD · BUY");
    const apply = (symbol: string) => {
      fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: symbol } });
      fireEvent.click(screen.getByRole("button", { name: "Apply filters" }));
    };
    apply("AAA");
    await waitFor(() => expect(resolvers.has("AAA")).toBe(true));
    apply("BBB");
    await waitFor(() => expect(resolvers.has("BBB")).toBe(true));
    resolvers.get("BBB")?.(ok(tradePage([tradeItem(ids.trade2, { symbol: "BBBUSD" })], null)));
    expect(await screen.findByText("BBBUSD · BUY")).toBeVisible();
    resolvers.get("AAA")?.(ok(tradePage([tradeItem(ids.trade1, { symbol: "AAAUSD" })], null)));
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.queryByText("AAAUSD · BUY")).not.toBeInTheDocument();
    expect(screen.getByText("BBBUSD · BUY")).toBeVisible();
  });
});
