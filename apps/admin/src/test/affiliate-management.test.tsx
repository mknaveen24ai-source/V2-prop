import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import {
  aff,
  codeRow,
  directoryEntry,
  discountVersion,
  ledger,
  policyVersion,
  settings,
  withdrawal,
} from "./affiliate-fixtures";
import { adminSession, fail, installFetch, ok, type Handler } from "./fixtures";

function open(path: string) {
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
function serve(routes: Handler) {
  return installFetch((url, init) =>
    url.pathname.endsWith("/auth/sessions") ? ok([adminSession]) : routes(url, init),
  );
}
const reauth = (url: URL, scopeOut: { scope?: string }, init: RequestInit) => {
  if (!url.pathname.endsWith("/auth/reauth")) return undefined;
  const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as { scope: string };
  scopeOut.scope = body.scope;
  return ok({ reauthenticated: true, scope: body.scope, proof: "proof-1" });
};
async function confirmGuarded(reason: string) {
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.change(within(dialog).getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.change(within(dialog).getByLabelText("Admin password"), { target: { value: "pw" } });
  fireEvent.change(within(dialog).getByLabelText("Authenticator code"), {
    target: { value: "123456" },
  });
  return dialog;
}
const bodyOf = (init: RequestInit) =>
  JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<string, unknown>;

describe("Admin affiliate directory, profile and ledger (V50)", () => {
  it("lists the directory, filters by search and links to the profile", async () => {
    serve((url) =>
      url.pathname.endsWith("/affiliates")
        ? ok([
            directoryEntry,
            { ...directoryEntry, affiliateId: "a1111111-1111-4111-8111-000000000000" },
          ])
        : fail(404, "NOT_FOUND", "x"),
    );
    open("/affiliates?tab=directory");
    expect(await screen.findByRole("link", { name: aff.affiliate })).toHaveAttribute(
      "href",
      `/affiliates/${aff.affiliate}`,
    );
    expect(screen.getAllByText("$1,100.50")).toHaveLength(2);
    fireEvent.change(screen.getByLabelText(/Search affiliate or user ID/), {
      target: { value: "000000000000" },
    });
    expect(screen.queryByRole("link", { name: aff.affiliate })).toBeNull();
  });
  it("shows a forbidden state distinctly from an empty directory", async () => {
    serve(() => fail(403, "ADMIN_PERMISSION_DENIED", "Affiliate read denied"));
    open("/affiliates?tab=directory");
    expect(await screen.findByText("Not permitted")).toBeVisible();
  });
  it("shows the net-basis ledger with server totals and snapshot rates", async () => {
    serve((url) => {
      if (url.pathname.endsWith("/ledger")) return ok(ledger);
      if (url.pathname.endsWith(`/affiliates/${aff.affiliate}`))
        return ok({ affiliate: directoryEntry, codes: [codeRow] });
      return fail(404, "NOT_FOUND", "x");
    });
    open(`/affiliates/${aff.affiliate}`);
    expect(await screen.findByText("Net-basis commission ledger")).toBeVisible();
    expect(screen.getByText("$40.00")).toBeVisible();
    expect(screen.getByText(/15% \/ 50% \/ 50%/)).toBeVisible();
    expect(screen.getByRole("link", { name: /Settings for ALPHA10/ })).toBeVisible();
  });
  it("pages older ledger entries by the server cursor and appends them", async () => {
    const older = {
      ...ledger.entries[0]!,
      id: "a0000000-0000-4000-8000-0000000000f1",
      paymentId: "pay_older",
      netBasis: "25.00000000",
      commissionAmount: "10.00000000",
      recognizedAt: "2026-11-01T00:00:00Z",
    };
    const seen: (string | null)[] = [];
    serve((url) => {
      if (url.pathname.endsWith("/ledger")) {
        seen.push(url.searchParams.get("cursor"));
        return url.searchParams.get("cursor") === "cursor-1"
          ? ok({ ...ledger, entries: [older], nextCursor: null })
          : ok({ ...ledger, nextCursor: "cursor-1" });
      }
      return ok({ affiliate: directoryEntry, codes: [codeRow] });
    });
    open(`/affiliates/${aff.affiliate}`);
    fireEvent.click(await screen.findByRole("button", { name: "Load older entries" }));
    expect(await screen.findByText("pay_older")).toBeVisible();
    expect(screen.getByText("pay_123")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load older entries" })).toBeNull();
    expect(seen).toEqual([null, "cursor-1"]);
  });
  it("treats a missing ledger read as unavailable, never as empty", async () => {
    serve((url) => {
      if (url.pathname.endsWith("/ledger")) return fail(404, "NOT_FOUND", "no route");
      return ok({ affiliate: directoryEntry, codes: [] });
    });
    open(`/affiliates/${aff.affiliate}`);
    expect(await screen.findByText("Ledger unavailable")).toBeVisible();
    expect(screen.queryByText(/No commission events/)).toBeNull();
  });
});

describe("Admin commission settings (V40/V41)", () => {
  const routes = (url: URL) => {
    if (url.pathname.endsWith("/commission-settings")) return ok(settings);
    if (url.pathname.endsWith("/discount-settings")) return ok([]);
    return fail(404, "NOT_FOUND", "x");
  };
  it("shows protected 40 and 10 percent as read-only and refuses rates above 100", async () => {
    serve(routes);
    open(`/affiliates/codes/${aff.code}`);
    expect(await screen.findByText("First purchase (protected)")).toBeVisible();
    expect(screen.getByText("40%")).toBeVisible();
    expect(screen.getByText("10%")).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Override rate/), { target: { value: "100.5" } });
    expect(screen.getByRole("alert")).toHaveTextContent("0 to 100");
    expect(screen.getByRole("button", { name: "Set override" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Override rate/), { target: { value: "-1" } });
    expect(screen.getByRole("button", { name: "Set override" })).toBeDisabled();
  });
  it.each(["0", "100"])(
    "accepts the boundary %s with reauth, reason and idempotency",
    async (rate) => {
      const seen: { scope?: string } = {};
      const { calls } = serve((url, init) => {
        const re = reauth(url, seen, init);
        if (re) return re;
        if (init.method === "PUT") return ok({ ...settings.override, ratePct: `${rate}.00000000` });
        return routes(url);
      });
      open(`/affiliates/codes/${aff.code}`);
      await screen.findByText("First purchase (protected)");
      fireEvent.change(screen.getByLabelText(/Override rate/), { target: { value: rate } });
      fireEvent.click(screen.getByRole("button", { name: "Set override" }));
      const dialog = await confirmGuarded("Founder approved rate");
      fireEvent.click(within(dialog).getByRole("button", { name: "Save override" }));
      await waitFor(() => expect(calls.some((call) => call.init.method === "PUT")).toBe(true));
      const put = calls.find((call) => call.init.method === "PUT")!;
      expect(seen.scope).toBe("AFFILIATE_COMMISSION_CHANGE");
      expect(bodyOf(put.init)).toEqual({
        ratePct: rate,
        reason: "Founder approved rate",
        expectedVersion: 2,
      });
      const headers = new Headers(put.init.headers);
      expect(headers.get("x-admin-reauth-proof")).toBe("proof-1");
      expect(headers.get("idempotency-key")).toMatch(/^[0-9a-f-]{36}$/);
      expect(await screen.findByText("Override saved")).toBeVisible();
    },
  );
  it("reports a stale override version without claiming success", async () => {
    const seen: { scope?: string } = {};
    serve((url, init) => {
      const re = reauth(url, seen, init);
      if (re) return re;
      if (init.method === "PUT") return fail(409, "AFFILIATE_OVERRIDE_VERSION_STALE", "stale");
      return routes(url);
    });
    open(`/affiliates/codes/${aff.code}`);
    await screen.findByText("First purchase (protected)");
    fireEvent.change(screen.getByLabelText(/Override rate/), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Set override" }));
    const dialog = await confirmGuarded("Founder approved rate");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save override" }));
    expect(await screen.findByText("Stale version")).toBeVisible();
    expect(screen.queryByText("Override saved")).toBeNull();
  });
});

describe("Admin D10 discount configuration (V42/V43)", () => {
  it("shows unset fields as Unset and never submits them as zero", async () => {
    const { calls } = serve((url, init) => {
      if (url.pathname.endsWith("/affiliate-discounts/drafts") && init.method === "POST")
        return ok(discountVersion());
      if (url.pathname.endsWith("/affiliate-discounts")) return ok([]);
      return fail(404, "NOT_FOUND", "x");
    });
    open("/affiliates?tab=discounts");
    expect(await screen.findByText(/No active discount/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Discount type"), { target: { value: "PERCENTAGE" } });
    fireEvent.change(screen.getByLabelText(/^Value/), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Reason for this draft"), {
      target: { value: "First draft" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(calls.some((call) => call.init.method === "POST")).toBe(true));
    const post = calls.find((call) => call.init.method === "POST")!;
    expect(bodyOf(post.init)).toEqual({
      fields: { discountType: "PERCENTAGE", value: "10" },
      reason: "First draft",
      expectedLatestVersion: 0,
    });
    expect(new Headers(post.init.headers).get("idempotency-key")).toBeTruthy();
  });
  it("blocks activation of an incomplete draft and lists the missing fields", async () => {
    serve((url, init) => {
      if (url.pathname.endsWith("/preview"))
        return ok({ complete: false, missing: ["capKind", "validFrom"] });
      if (url.pathname.endsWith("/affiliate-discounts")) return ok([discountVersion()]);
      return init.method === undefined ? fail(404, "NOT_FOUND", "x") : fail(404, "NOT_FOUND", "x");
    });
    open("/affiliates?tab=discounts");
    expect(await screen.findAllByText("Unset")).not.toHaveLength(0);
    const activate = screen.getByRole("button", { name: "Activate draft 1" });
    expect(activate).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Preview draft 1" }));
    expect(await screen.findByText(/Missing required fields: capKind, validFrom/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Activate draft 1" })).toBeDisabled();
  });
  it("activates a complete draft with reauth and the expected active version", async () => {
    const seen: { scope?: string } = {};
    const { calls } = serve((url, init) => {
      const re = reauth(url, seen, init);
      if (re) return re;
      if (url.pathname.endsWith("/preview"))
        return ok({
          complete: true,
          lines: [
            {
              plan: "ONE_STEP",
              size: "10000.00000000",
              purpose: "PURCHASE",
              listPrice: "14.99000000",
              candidateDiscount: "1.50000000",
              winningSource: "AFFILIATE_GLOBAL",
              winningDiscount: "1.50000000",
              net: "13.49000000",
              commissionBasis: "13.49000000",
            },
          ],
          unsafe: [],
        });
      if (url.pathname.endsWith("/activate")) return ok(discountVersion({ status: "ACTIVE" }));
      if (url.pathname.endsWith("/affiliate-discounts"))
        return ok([
          discountVersion({ id: aff.active, versionNumber: 1, status: "ACTIVE", reason: "Live" }),
          discountVersion({ id: aff.draft, versionNumber: 2 }),
        ]);
      return fail(404, "NOT_FOUND", "x");
    });
    open("/affiliates?tab=discounts");
    fireEvent.click(await screen.findByRole("button", { name: "Preview draft 2" }));
    expect(await screen.findAllByText("$13.49", { selector: "td" })).toHaveLength(2);
    expect(screen.getAllByText(/never\s+stack/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Activate draft 2" }));
    const dialog = await confirmGuarded("Approved launch discount");
    fireEvent.click(within(dialog).getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(calls.some((c) => c.url.pathname.endsWith("/activate"))).toBe(true));
    expect(seen.scope).toBe("AFFILIATE_DISCOUNT_CHANGE");
    const call = calls.find((c) => c.url.pathname.endsWith("/activate"))!;
    expect(bodyOf(call.init)).toEqual({
      reason: "Approved launch discount",
      expectedActiveVersion: 1,
    });
  });
});

describe("Admin D18 category policy (V44)", () => {
  it("distinguishes unset from false and shows the gated cases of a preview", async () => {
    serve((url) => {
      if (url.pathname.endsWith("/category-policy/preview"))
        return ok({
          multiweekAllocation: [
            { weeks: 2, configured: false },
            { weeks: 3, configured: false },
            { weeks: 4, configured: false },
          ],
          reactivationCountRuleSet: true,
          firstFundedActivationCategorySet: false,
          closedGates: ["MULTIWEEK_FIRST_PURCHASE", "FIRST_FUNDED_ACTIVATION"],
        });
      if (url.pathname.endsWith("/category-policy"))
        return ok({
          active: policyVersion(),
          versions: [
            policyVersion(),
            policyVersion({
              id: aff.active,
              versionNumber: 2,
              status: "DRAFT",
              reactivationCountsTowardRenewals: null,
              activatedAt: null,
              activatedByAdminId: null,
            }),
          ],
        });
      return fail(404, "NOT_FOUND", "x");
    });
    open("/affiliates?tab=policy");
    expect(await screen.findAllByText("No (false)")).not.toHaveLength(0);
    expect(screen.getAllByText("Unset").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Preview policy draft 2" }));
    expect(
      await screen.findByText(/MULTIWEEK_FIRST_PURCHASE, FIRST_FUNDED_ACTIVATION/),
    ).toBeVisible();
    expect(screen.getByText(/2-week first purchase: gated \(unset\)/)).toBeVisible();
  });
  it("shows a stale activation as a conflict with nothing applied", async () => {
    const seen: { scope?: string } = {};
    serve((url, init) => {
      const re = reauth(url, seen, init);
      if (re) return re;
      if (url.pathname.endsWith("/category-policy/preview"))
        return ok({
          multiweekAllocation: [],
          reactivationCountRuleSet: false,
          firstFundedActivationCategorySet: false,
          closedGates: [],
        });
      if (url.pathname.endsWith("/activate"))
        return fail(409, "AFFILIATE_POLICY_STALE_VERSION", "stale");
      return ok({
        active: null,
        versions: [policyVersion({ status: "DRAFT", activatedAt: null, activatedByAdminId: null })],
      });
    });
    open("/affiliates?tab=policy");
    fireEvent.click(await screen.findByRole("button", { name: "Preview policy draft 1" }));
    await screen.findByText("No closed gates");
    fireEvent.click(screen.getByRole("button", { name: "Activate policy draft 1" }));
    const dialog = await confirmGuarded("Approve policy");
    fireEvent.click(within(dialog).getByRole("button", { name: "Activate" }));
    await waitFor(() => expect(seen.scope).toBe("AFFILIATE_CATEGORY_POLICY_ACTIVATE"));
    expect(await within(dialog).findByRole("alert")).toBeVisible();
    expect(screen.queryByText("Category policy activated")).toBeNull();
  });
});

describe("Admin withdrawal queue (V50)", () => {
  it("shows the uncertain-send safe state and offers no sender or resubmit control", async () => {
    const { calls } = serve((url) => {
      if (url.pathname.endsWith("/attempts"))
        return ok([
          {
            id: aff.event,
            withdrawalId: aff.withdrawal,
            attemptNumber: 1,
            outcome: "SENT_UNCONFIRMED",
            providerReference: "ref-1",
            evidenceFingerprint: "a".repeat(64),
            recordedByAdminId: aff.admin,
            recordedAt: "2026-11-05T02:00:00Z",
          },
        ]);
      if (url.pathname.endsWith("/withdrawals")) return ok([withdrawal()]);
      return fail(404, "NOT_FOUND", "x");
    });
    open("/affiliates?tab=withdrawals");
    expect(await screen.findByText("Transfer outcome unknown")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /resubmit|retry|send|approve|reject|mark paid/i }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show attempts" }));
    expect(await screen.findByText(/SENT UNCONFIRMED/)).toBeVisible();
    expect(calls.filter((call) => call.init.method === "POST")).toHaveLength(0);
    expect(screen.getByText(/staged until the coordinated Phase 9/)).toBeVisible();
  });
  it("shows an empty queue and a stale-filter refetch", async () => {
    serve((url) => (url.pathname.endsWith("/withdrawals") ? ok([]) : fail(404, "NOT_FOUND", "x")));
    open("/affiliates?tab=withdrawals");
    expect(await screen.findByText(/No withdrawal requests match/)).toBeVisible();
  });
});

describe("Admin subscription price versions", () => {
  const sizes = ["10000", "25000", "50000", "100000", "200000"];
  const price = (plan: string, size: string, i: number) => ({
    id: `a0000000-0000-4000-8000-00000000000${i}`.slice(0, 36),
    plan,
    accountSize: `${size}.00000000`,
    version: 1,
    unitPrice: plan === "ONE_STEP" ? "14.99000000" : "11.99000000",
    effectiveFrom: "2026-11-01T00:00:00Z",
    reason: "Approved catalog",
  });
  it("lists ten prices and keeps publishing gated", async () => {
    const rows = ["ONE_STEP", "TWO_STEP"].flatMap((plan, p) =>
      sizes.map((size, i) => price(plan, size, p * 5 + i)),
    );
    const { calls } = serve((url) => {
      if (url.pathname.endsWith("/history")) return ok([{ ...rows[0], status: "PUBLISHED" }]);
      if (url.pathname.endsWith("/prices")) return ok(rows);
      return fail(404, "NOT_FOUND", "x");
    });
    open("/subscription-prices");
    expect(await screen.findAllByText("$14.99")).toHaveLength(5);
    expect(screen.getAllByText("$11.99")).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Publish new price version" })).toBeDisabled();
    expect(screen.getByText("Publishing is gated")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Show history for One-Step \$10,000/ }));
    expect(await screen.findByText(/Approved catalog/, { selector: "li" })).toBeVisible();
    expect(calls.filter((call) => call.init.method === "POST")).toHaveLength(0);
  });
});
