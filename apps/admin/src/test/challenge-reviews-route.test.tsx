import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok } from "./fixtures";

const attemptId = "81000000-0000-4000-8000-000000000001";
const row = {
  attemptId,
  challengeId: "challenge-1",
  publicAccountId: "1S-00421",
  challengeType: "ONE_STEP",
  accountSize: "10000.00000000",
  userId: "trader-1",
  traderName: "Ava Patel",
  traderEmail: "ava@example.test",
  status: "PENDING_ADMIN_REVIEW",
  requestedAt: "2026-09-20T10:00:00.000Z",
  totalNetProfit: "1500.12345678",
  profitTargetPct: "12.00000000",
  consistencyPct: "20.00000000",
  settledBalance: "11500.12345678",
};
const snapshot = {
  startingBalance: "10000.00000000",
  settledBalance: row.settledBalance,
  equity: "11500.12345678",
  totalNetProfit: row.totalNetProfit,
  profitTargetPct: row.profitTargetPct,
  requiredProfit: "1200.00000000",
  highestProfitableDay: "300.12345678",
  consistencyPct: row.consistencyPct,
  dailyReference: "10000.00000000",
  dailyFloor: "9800.00000000",
  highestBalance: "11500.12345678",
  trailingFloor: "11100.12345678",
  terminalBreachExists: false,
  openPositionCount: "1",
  pendingOrderCount: "1",
  qualifyingExecutionAt: "2026-09-20T09:59:00.000Z",
  evaluatedAt: row.requestedAt,
};
const detail = {
  ...row,
  version: "2",
  trader: { userId: row.userId, name: row.traderName, email: row.traderEmail },
  eligibilitySnapshot: snapshot,
  reviewHistory: [
    {
      reviewId: "review-1",
      decision: "HOLD",
      adminId: "admin-1",
      reason: "Check documents",
      notes: "Internal history note",
      createdAt: row.requestedAt,
    },
  ],
};
const page = { items: [row], pagination: { limit: 25, offset: 0, hasMore: true } };
function open(path = "/challenge-reviews") {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
const session = (url: URL) =>
  url.pathname.endsWith("/auth/sessions") ? ok([adminSession]) : undefined;
function setup(response: unknown = page) {
  return installFetch(
    (url) =>
      session(url) ??
      (url.pathname.includes("challenge-reviews")
        ? ok(response)
        : fail(404, "NOT_FOUND", "Not found")),
  );
}

describe("Admin challenge reviews", () => {
  it("shows queue loading", async () => {
    let resolve!: (value: Response) => void;
    const pending = new Promise<Response>((done) => {
      resolve = done;
    });
    installFetch((url) => session(url) ?? pending);
    open();
    expect(await screen.findByRole("heading", { name: "Challenge Reviews" })).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading data" })).toBeInTheDocument();
    resolve(ok(page));
    expect(await screen.findByRole("link", { name: row.publicAccountId })).toBeInTheDocument();
  });
  it("shows empty results", async () => {
    setup({ ...page, items: [] });
    open();
    expect(
      await screen.findByText("No challenge reviews match these filters."),
    ).toBeInTheDocument();
  });
  it("shows queue errors and retry", async () => {
    installFetch(
      (url) => session(url) ?? fail(403, "ADMIN_PERMISSION_DENIED", "Read permission denied"),
    );
    open();
    expect(await screen.findByText("Read permission denied")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
  it("renders rows, exact decimal strings and navigation", async () => {
    setup();
    open();
    expect(await screen.findByText(row.totalNetProfit)).toBeInTheDocument();
    expect(screen.getByText(`${row.profitTargetPct}%`)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Challenge Reviews" })).toHaveAttribute(
      "href",
      "/challenge-reviews",
    );
    expect(screen.getByRole("link", { name: row.publicAccountId })).toHaveAttribute(
      "href",
      `/challenge-reviews/${attemptId}`,
    );
  });
  it("sends status, literal search and pagination then resets the page on filter change", async () => {
    const { calls } = setup();
    open();
    await screen.findByText(row.totalNetProfit);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(calls.some((x) => x.url.searchParams.get("offset") === "25")).toBe(true),
    );
    await screen.findByText(row.totalNetProfit);
    fireEvent.change(screen.getByLabelText("Review status"), { target: { value: "HELD" } });
    await waitFor(() => expect(calls.at(-1)?.url.searchParams.get("status")).toBe("HELD"));
    expect(calls.at(-1)?.url.searchParams.get("offset")).toBe("0");
    fireEvent.change(screen.getByLabelText("Search email or public account ID"), {
      target: { value: "ava@example.test" },
    });
    await waitFor(() =>
      expect(calls.at(-1)?.url.searchParams.get("search")).toBe("ava@example.test"),
    );
    fireEvent.change(screen.getByLabelText("Page size"), { target: { value: "50" } });
    await waitFor(() => expect(calls.at(-1)?.url.searchParams.get("limit")).toBe("50"));
  });
  it("shows detail loading", async () => {
    let resolve!: (value: Response) => void;
    const pending = new Promise<Response>((done) => {
      resolve = done;
    });
    installFetch((url) => session(url) ?? pending);
    open(`/challenge-reviews/${attemptId}`);
    await screen.findByRole("heading", { name: "Challenge review" });
    expect(screen.getByRole("status", { name: "Loading data" })).toBeInTheDocument();
    resolve(ok(detail));
    await screen.findByText("Qualification evidence");
  });
  it("shows unlimited only with captured version-3 purchased duration", async () => {
    setup({
      ...detail,
      eligibilitySnapshot: {
        ...snapshot,
        challengeType: "ONE_STEP",
        deadlineAt: null,
        purchasedRule: { ruleVersionId: "purchased-v3", ruleVersion: 3, durationDays: null },
      },
    });
    open(`/challenge-reviews/${attemptId}`);
    expect(await screen.findByText("Unlimited")).toBeVisible();
    expect(screen.getByText("Evaluation Duration")).toBeVisible();
  });
  it.each([
    {},
    { deadlineAt: null },
    { startedAt: null, deadlineAt: null },
    {
      deadlineAt: null,
      purchasedRule: { ruleVersionId: "v2", ruleVersion: 2, durationDays: null },
    },
    { deadlineAt: null, purchasedRule: { ruleVersion: 3, durationDays: null } },
  ])(
    "does not invent unlimited from missing or incomplete captured evidence %j",
    async (captured) => {
      setup({ ...detail, eligibilitySnapshot: { ...snapshot, ...captured } });
      open(`/challenge-reviews/${attemptId}`);
      expect(await screen.findByText("Qualification evidence")).toBeVisible();
      expect(screen.queryByText("Unlimited")).not.toBeInTheDocument();
      expect(screen.getByText("Deadline")).toBeVisible();
    },
  );
  it("shows a finite purchased duration before a historical deadline is established", async () => {
    setup({
      ...detail,
      eligibilitySnapshot: {
        ...snapshot,
        startedAt: null,
        deadlineAt: null,
        purchasedRule: { ruleVersionId: "purchased-v2", ruleVersion: 2, durationDays: 30 },
      },
    });
    open(`/challenge-reviews/${attemptId}`);
    expect(await screen.findByText("30 days")).toBeVisible();
    expect(screen.queryByText("Unlimited")).not.toBeInTheDocument();
  });
  it.each([2, 3])(
    "retains a captured deadline when rule version %i evidence is present",
    async (version) => {
      setup({
        ...detail,
        eligibilitySnapshot: {
          ...snapshot,
          challengeType: "ONE_STEP",
          deadlineAt: "2026-10-20T12:00:00.000Z",
          purchasedRule: {
            ruleVersionId: "captured-rule",
            ruleVersion: version,
            durationDays: version === 3 ? null : 30,
          },
        },
      });
      open(`/challenge-reviews/${attemptId}`);
      expect(await screen.findByText("Deadline")).toBeVisible();
      expect(screen.queryByText("Unlimited")).not.toBeInTheDocument();
    },
  );
  it("shows authoritative evidence, history and missing optional evidence safely", async () => {
    setup(detail);
    open(`/challenge-reviews/${attemptId}`);
    await screen.findByText("Qualification evidence");
    expect(screen.getByText(snapshot.requiredProfit)).toBeInTheDocument();
    expect(screen.getByText("Equity")).toBeVisible();
    expect(screen.getByText(snapshot.highestProfitableDay)).toBeInTheDocument();
    expect(screen.getByText("Check documents")).toBeInTheDocument();
    expect(screen.getByText("Internal history note")).toBeInTheDocument();
    expect(screen.getByText(/Admin admin-1/)).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(screen.queryByText(/minimum trading days/i)).not.toBeInTheDocument();
  });
  it("confirms approval with editable default reason, CSRF, one UUID and authoritative reload", async () => {
    document.cookie = "pf_csrf=review-proof";
    let decided = false;
    const { calls } = installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (init.method === "POST") {
        decided = true;
        return ok({ decision: "APPROVE" });
      }
      return ok(decided ? { ...detail, status: "PASSED" } : detail);
    });
    open(`/challenge-reviews/${attemptId}`);
    await screen.findByRole("button", { name: "Approve" });
    fireEvent.change(screen.getByLabelText("Internal notes (optional)"), {
      target: { value: "Verified by operator" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/creates a KYC requirement/);
    expect(calls.filter((x) => x.init.method === "POST")).toHaveLength(0);
    expect(within(dialog).getByLabelText(/Reason/)).toHaveValue(
      "Qualification requirements verified",
    );
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: "Evidence verified" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm approval" }));
    expect(await screen.findByText("This attempt is no longer reviewable.")).toBeInTheDocument();
    const mutations = calls.filter((x) => x.init.method === "POST");
    expect(mutations).toHaveLength(1);
    const body = mutations[0]?.init.body;
    if (typeof body !== "string") throw new Error("Expected JSON body");
    const request = JSON.parse(body) as Record<string, unknown>;
    expect(request).toMatchObject({
      decision: "APPROVE",
      reason: "Evidence verified",
      notes: "Verified by operator",
    });
    expect(request["idempotencyKey"]).toMatch(/^[a-f0-9-]{36}$/);
    expect(request).not.toHaveProperty("adminId");
    expect(new Headers(mutations[0]?.init.headers).get("x-csrf-token")).toBe("review-proof");
  });
  it.each([
    ["Hold", "Confirm hold", "Trading account remains locked while review is held."],
    ["Reject", "Confirm rejection", "Rejection is irreversible through the review workflow."],
  ])("requires a reason for %s", async (action, confirm, warning) => {
    setup(detail);
    open(`/challenge-reviews/${attemptId}`);
    fireEvent.click(await screen.findByRole("button", { name: action }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(warning ?? "");
    expect(within(dialog).getByRole("button", { name: confirm })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: "Valid reason" },
    });
    expect(within(dialog).getByRole("button", { name: confirm })).toBeEnabled();
  });
  it("disables all actions during submit and prevents double-click mutation", async () => {
    let resolve!: (value: Response) => void;
    const pending = new Promise<Response>((done) => {
      resolve = done;
    });
    const { calls } = installFetch(
      (url, init) => session(url) ?? (init.method === "POST" ? pending : ok(detail)),
    );
    open(`/challenge-reviews/${attemptId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    const button = screen.getByRole("button", { name: "Confirm approval" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.getByText("Approve").closest("button")).toBeDisabled();
    expect(screen.getByText("Hold").closest("button")).toBeDisabled();
    expect(screen.getByText("Reject").closest("button")).toBeDisabled();
    expect(calls.filter((x) => x.init.method === "POST")).toHaveLength(1);
    resolve(ok({ decision: "APPROVE" }));
    await screen.findByText("Decision confirmed. Review evidence refreshed.");
  });
  it.each([409, 403])("shows %s mutation errors and reloads evidence", async (status) => {
    const { calls } = installFetch(
      (url, init) =>
        session(url) ??
        (init.method === "POST"
          ? fail(
              status,
              status === 409 ? "CHALLENGE_ATTEMPT_NOT_REVIEWABLE" : "ADMIN_PERMISSION_DENIED",
              "Review cannot proceed",
            )
          : ok(detail)),
    );
    open(`/challenge-reviews/${attemptId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm approval" }));
    expect(await screen.findByText(/Review cannot proceed/)).toBeInTheDocument();
    await waitFor(() =>
      expect(calls.filter((x) => x.url.pathname.endsWith(attemptId))).toHaveLength(2),
    );
  });
  it("rejects numeric financial evidence from an invalid response", async () => {
    setup({ ...detail, eligibilitySnapshot: { ...snapshot, totalNetProfit: 1500 } });
    open(`/challenge-reviews/${attemptId}`);
    expect(
      await screen.findByText("The service returned invalid operations data."),
    ).toBeInTheDocument();
  });
});
