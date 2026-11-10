import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok } from "./fixtures";
import { bodyOf } from "./phase-history-fixtures";

const attemptId = "81000000-0000-4000-8000-000000000001";
const challengeId = "81000000-0000-4000-8000-0000000000c1";
const userId = "81000000-0000-4000-8000-0000000000a1";
const accountId = "81000000-0000-4000-8000-0000000000b1";
const phaseId = "81000000-0000-4000-8000-0000000000d1";
const adminId = "81000000-0000-4000-8000-0000000000e1";
const reviewId = "81000000-0000-4000-8000-0000000000f1";
const qualificationId = "81000000-0000-4000-8000-0000000000a2";
const row = {
  attemptId,
  challengeId,
  publicAccountId: "1S-00421",
  challengeType: "ONE_STEP",
  phaseId,
  phaseNumber: 1,
  attemptNumber: 1,
  tradingAccountId: accountId,
  qualificationId: null,
  qualificationStatus: null,
  latestReconciliationSequence: null,
  accountSize: "10000.00000000",
  userId,
  traderName: "Ava Patel",
  traderEmail: "ava@example.test",
  status: "PENDING_ADMIN_REVIEW",
  version: "2",
  lifecycleVersion: null,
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
  trader: { userId: row.userId, name: row.traderName, email: row.traderEmail },
  eligibilitySnapshot: snapshot,
  reviewHistory: [
    {
      reviewId,
      decision: "HOLD",
      adminId,
      reason: "Check documents",
      notes: "Internal history note",
      createdAt: row.requestedAt,
    },
  ],
};
const decisionResult = {
  reviewId,
  decision: "APPROVE",
  replayed: false,
  lifecycle: {
    challengeId,
    phaseId,
    attemptId,
    tradingAccountId: accountId,
    challengeStatus: "PASSED",
    phaseStatus: "PASSED",
    attemptStatus: "PASSED",
    tradingAccountStatus: "CLOSED",
    challengeType: "ONE_STEP",
    accountSize: "10000.00000000",
    ruleSnapshot: {},
    ruleSnapshotVersion: null,
    phaseNumber: 1,
    attemptNumber: 1,
    basePublicNumber: "421",
    publicAccountId: "1S-00421",
    startedAt: null,
    deadlineAt: null,
  },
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
        "purchasedRule.ruleVersionId": "purchased-v3",
        "purchasedRule.ruleVersion": 3,
        "purchasedRule.durationDays": null,
      },
    });
    open(`/challenge-reviews/${attemptId}`);
    expect(await screen.findByText("No maximum")).toBeVisible();
    expect(screen.getByText("Evaluation Duration")).toBeVisible();
  });
  it.each([
    {},
    { deadlineAt: null },
    { startedAt: null, deadlineAt: null },
    {
      deadlineAt: null,
      "purchasedRule.ruleVersionId": "v2",
      "purchasedRule.ruleVersion": 2,
      "purchasedRule.durationDays": null,
    },
    { deadlineAt: null, "purchasedRule.ruleVersion": 3, "purchasedRule.durationDays": null },
  ])(
    "does not invent unlimited from missing or incomplete captured evidence %j",
    async (captured) => {
      setup({ ...detail, eligibilitySnapshot: { ...snapshot, ...captured } });
      open(`/challenge-reviews/${attemptId}`);
      expect(await screen.findByText("Qualification evidence")).toBeVisible();
      expect(screen.queryByText("No maximum")).not.toBeInTheDocument();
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
        "purchasedRule.ruleVersionId": "purchased-v2",
        "purchasedRule.ruleVersion": 2,
        "purchasedRule.durationDays": 30,
      },
    });
    open(`/challenge-reviews/${attemptId}`);
    expect(await screen.findByText("30 days")).toBeVisible();
    expect(screen.queryByText("No maximum")).not.toBeInTheDocument();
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
          "purchasedRule.ruleVersionId": "captured-rule",
          "purchasedRule.ruleVersion": version,
          "purchasedRule.durationDays": version === 3 ? null : 30,
        },
      });
      open(`/challenge-reviews/${attemptId}`);
      expect(await screen.findByText("Deadline")).toBeVisible();
      expect(screen.queryByText("No maximum")).not.toBeInTheDocument();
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
    expect(screen.getByText(new RegExp(`Admin ${adminId}`))).toBeInTheDocument();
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
        return ok(decisionResult);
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
    expect(dialog).toHaveTextContent(/FINAL approval/);
    expect(dialog).toHaveTextContent(/separate paid Funded activation/);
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
    expect(request).toMatchObject({ expectedAttemptVersion: "2", expectedPhaseNumber: 1 });
    expect(request).not.toHaveProperty("expectedLifecycleVersion");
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
    resolve(ok(decisionResult));
    await screen.findByText("Decision confirmed");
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
      await screen.findByText("The service returned invalid review detail data."),
    ).toBeInTheDocument();
  });
  it("sends plan, phase, trader and challenge filters from the URL and keeps them in it", async () => {
    const { calls } = setup();
    open(
      `/challenge-reviews?plan=TWO_STEP&phaseNumber=2&traderId=${userId}&challengeId=${challengeId}`,
    );
    await screen.findByText(row.totalNetProfit);
    const first = calls.find((x) => x.url.pathname.endsWith("/challenge-reviews"));
    expect(first?.url.searchParams.get("plan")).toBe("TWO_STEP");
    expect(first?.url.searchParams.get("phaseNumber")).toBe("2");
    expect(first?.url.searchParams.get("traderId")).toBe(userId);
    expect(first?.url.searchParams.get("challengeId")).toBe(challengeId);
    expect(screen.getByLabelText("Plan")).toHaveValue("TWO_STEP");
    expect(screen.getByLabelText("Phase")).toHaveValue("2");
    expect(screen.getByText(/phase 1 · attempt 1/)).toBeInTheDocument();
  });
  it("names the exact phase, sends the versions and a lifecycle fence, and a TWO_STEP phase 1 cannot approve phase 2", async () => {
    document.cookie = "pf_csrf=review-proof";
    const rolling = {
      ...detail,
      challengeType: "TWO_STEP",
      lifecycleVersion: "7",
      qualificationId,
      qualificationStatus: "RECONCILED",
      latestReconciliationSequence: 3,
    };
    const { calls } = installFetch(
      (url, init) => session(url) ?? (init.method === "POST" ? ok(decisionResult) : ok(rolling)),
    );
    open(`/challenge-reviews/${attemptId}`);
    expect(await screen.findByText(/advances the evaluation to phase 2/)).toBeVisible();
    expect(screen.getByText(/cannot approve phase 2/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("attempt 2, lifecycle 7");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm approval" }));
    await screen.findByText("Decision confirmed");
    const body = bodyOf(calls.find((x) => x.init.method === "POST")?.init);
    expect(body).toMatchObject({
      expectedAttemptVersion: "2",
      expectedPhaseNumber: 1,
      expectedLifecycleVersion: "7",
    });
  });
  it("blocks approval while the qualification is REVIEW_REQUIRED and offers the proof re-run", async () => {
    setup({
      ...detail,
      lifecycleVersion: "7",
      qualificationId,
      qualificationStatus: "REVIEW_REQUIRED",
      latestReconciliationSequence: 3,
    });
    open(`/challenge-reviews/${attemptId}`);
    expect(await screen.findByText("Approval unavailable")).toBeVisible();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hold" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Re-run qualification proof" })).toBeVisible();
  });
  it("re-runs the qualification proof with reauth, scoped proof header, version fence and append-only wording", async () => {
    document.cookie = "pf_csrf=resolve-proof";
    const reviewRequired = {
      ...detail,
      lifecycleVersion: "7",
      qualificationId,
      qualificationStatus: "REVIEW_REQUIRED",
      latestReconciliationSequence: 3,
    };
    const { calls } = installFetch((url) => {
      const auth = session(url);
      if (auth) return auth;
      if (url.pathname.endsWith("/auth/reauth"))
        return ok({
          reauthenticated: true,
          scope: "EVALUATION_RECONCILIATION_RESOLVE",
          proof: "proof-1",
        });
      if (url.pathname.endsWith("/reconciliation/resolve"))
        return ok({
          qualificationId,
          attemptId,
          appended: true,
          status: "RECONCILED",
          sequence: 4,
          reasonCode: null,
          preLiquidationBalance: "10100.00000000",
          postLiquidationBalance: "10100.00000000",
          lifecycleVersion: "8",
          recordedAt: "2026-09-20T11:00:00.000Z",
          investigationPath: null,
          replayed: false,
        });
      return ok(reviewRequired);
    });
    open(`/challenge-reviews/${attemptId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Re-run qualification proof" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/does not approve, advance or grant a Funded account/);
    fireEvent.change(within(dialog).getByLabelText("Reason"), {
      target: { value: "Evidence now complete" },
    });
    fireEvent.change(within(dialog).getByLabelText("Admin password"), {
      target: { value: "secret-pass" },
    });
    fireEvent.change(within(dialog).getByLabelText("Authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Re-run proof" }));
    expect(await screen.findByText(/record 4 is RECONCILED/)).toBeVisible();
    const post = calls.find((x) => x.url.pathname.endsWith("/reconciliation/resolve"));
    const headers = new Headers(post?.init.headers);
    expect(headers.get("x-admin-reauth-proof")).toBe("proof-1");
    expect(headers.get("idempotency-key")).toMatch(/^[a-f0-9-]{36}$/);
    expect(headers.get("x-csrf-token")).toBe("resolve-proof");
    expect(bodyOf(post?.init)).toMatchObject({
      qualificationId,
      expectedLifecycleVersion: "7",
      expectedReconciliationSequence: 3,
      reason: "Evidence now complete",
    });
    expect(bodyOf(post?.init)).not.toHaveProperty("balance");
  });
  it("reuses the same idempotency key to retry an unknown outcome and shows stale versions as a distinct state", async () => {
    document.cookie = "pf_csrf=retry-proof";
    let attempt = 0;
    const { calls } = installFetch((url, init) => {
      const auth = session(url);
      if (auth) return auth;
      if (init.method === "POST") {
        attempt += 1;
        if (attempt === 1) return Promise.reject(new TypeError("network down"));
        if (attempt === 2) return ok(decisionResult);
      }
      return ok(detail);
    });
    open(`/challenge-reviews/${attemptId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm approval" }));
    expect(await screen.findByText(/outcome is unknown/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Confirm approval" }));
    await screen.findByText("Decision confirmed");
    const keys = calls
      .filter((x) => x.init.method === "POST")
      .map((x) => (bodyOf(x.init) as { idempotencyKey: string }).idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });
  it("labels a version conflict as a stale version and refreshes the evidence", async () => {
    const { calls } = installFetch(
      (url, init) =>
        session(url) ??
        (init.method === "POST"
          ? fail(409, "CHALLENGE_ATTEMPT_STALE_VERSION", "Attempt version moved")
          : ok(detail)),
    );
    open(`/challenge-reviews/${attemptId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Hold" }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Check again" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm hold" }));
    expect(await screen.findByText("Stale version")).toBeVisible();
    await waitFor(() =>
      expect(calls.filter((x) => x.url.pathname.endsWith(attemptId))).toHaveLength(2),
    );
  });
  it("distinguishes forbidden from other load failures", async () => {
    installFetch(
      (url) => session(url) ?? fail(403, "ADMIN_PERMISSION_DENIED", "Read permission denied"),
    );
    open(`/challenge-reviews/${attemptId}`);
    expect(await screen.findByText("Not permitted")).toBeVisible();
  });
});
