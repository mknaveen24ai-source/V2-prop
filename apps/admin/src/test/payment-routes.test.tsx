import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { defaultHandler, fail, installFetch, ok, payment, paymentDetail } from "./fixtures";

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

describe("payment reviews", () => {
  it("uses authoritative offset pagination and no guessed total", async () => {
    const { calls } = installFetch((url) =>
      url.pathname.endsWith("/payments/reviews")
        ? ok({
            items: [payment],
            pagination: {
              limit: 50,
              offset: Number(url.searchParams.get("offset")),
              hasMore: url.searchParams.get("offset") === "0",
            },
          })
        : defaultHandler(url),
    );
    open("/payment-reviews");
    expect(await screen.findByText(payment.paymentId)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.searchParams.get("offset") === "50")).toBe(true),
    );
    expect(screen.queryByText(/total reviews/i)).not.toBeInTheDocument();
  });

  it("preserves financial strings and renders orders and events", async () => {
    installFetch(defaultHandler);
    open(`/payment-reviews/${payment.paymentId}`);
    expect(await screen.findByText(payment.expectedAssetQuantity)).toBeInTheDocument();
    expect(
      screen.getAllByText(paymentDetail.expectedUsdAmount, { exact: false }).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("order-123")).toBeInTheDocument();
    expect(screen.getByText("event-123")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /refund|reverse|send crypto/i }),
    ).not.toBeInTheDocument();
  });

  it("requires a reason, sends CSRF, and re-fetches after approve", async () => {
    document.cookie = "pf_csrf=payment-csrf";
    let decided = false;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/${payment.paymentId}/approve`)) {
        decided = true;
        return ok({
          paymentId: payment.paymentId,
          status: "CONFIRMED",
          decision: "APPROVED",
          reason: "Provider evidence reviewed",
          decidedAt: "2026-09-19T12:00:00.000Z",
          replayed: false,
          fulfillment: { fulfilled: true },
        });
      }
      if (url.pathname.endsWith(`/${payment.paymentId}/review`))
        return ok(
          decided
            ? {
                ...paymentDetail,
                status: "CONFIRMED",
                decision: {
                  decision: "APPROVED",
                  adminId: "admin-1",
                  reason: "Provider evidence reviewed",
                  expectedAssetQuantity: payment.expectedAssetQuantity,
                  receivedAssetQuantity: payment.receivedAssetQuantity,
                  asset: "BTC",
                  network: "BTC",
                  createdAt: "2026-09-19T12:00:00.000Z",
                },
              }
            : paymentDetail,
        );
      return defaultHandler(url);
    });
    open(`/payment-reviews/${payment.paymentId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Approve settlement" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Approve settlement" });
    expect(within(dialog).getByText(/UNDERPAYMENT/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Approve settlement" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: "Provider evidence reviewed" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve settlement" }));
    await waitFor(() =>
      expect(screen.getAllByText("Provider evidence reviewed").length).toBeGreaterThan(0),
    );
    const approve = calls.find((call) =>
      call.url.pathname.endsWith(`/${payment.paymentId}/approve`),
    )!;
    expect((approve.init.headers as Headers).get("x-csrf-token")).toBe("payment-csrf");
    expect(JSON.parse(typeof approve.init.body === "string" ? approve.init.body : "")).toEqual({
      reason: "Provider evidence reviewed",
    });
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.pathname.endsWith(`/${payment.paymentId}/review`)),
      ).toHaveLength(2),
    );
  });

  it("submits a financial decision only once while the response is pending", async () => {
    let resolveDecision: ((response: Response) => void) | undefined;
    let attempts = 0;
    installFetch((url) => {
      if (url.pathname.endsWith(`/${payment.paymentId}/approve`)) {
        attempts += 1;
        return new Promise<Response>((resolve) => {
          resolveDecision = resolve;
        });
      }
      return defaultHandler(url);
    });
    open(`/payment-reviews/${payment.paymentId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Approve settlement" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Approve settlement" });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: "Reviewed" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve settlement" }));
    await waitFor(() => expect(attempts).toBe(1));
    expect(within(dialog).getByRole("button", { name: "Working…" })).toBeDisabled();
    expect(screen.queryByText("Decision response")).not.toBeInTheDocument();
    resolveDecision?.(
      ok({
        paymentId: payment.paymentId,
        status: "CONFIRMED",
        decision: "APPROVED",
        reason: "Reviewed",
        decidedAt: "2026-09-19T12:00:00.000Z",
        replayed: false,
      }),
    );
    await waitFor(() => expect(screen.getByText("Decision response")).toBeInTheDocument());
    expect(attempts).toBe(1);
  });

  it("handles concurrent 409 by loading the authoritative decision", async () => {
    let changed = false;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/${payment.paymentId}/reject`)) {
        changed = true;
        return fail(409, "PAYMENT_REVIEW_ALREADY_APPROVED", "Already approved");
      }
      if (url.pathname.endsWith(`/${payment.paymentId}/review`))
        return ok(
          changed
            ? {
                ...paymentDetail,
                status: "CONFIRMED",
                decision: {
                  decision: "APPROVED",
                  adminId: "admin-2",
                  reason: "Other admin",
                  expectedAssetQuantity: payment.expectedAssetQuantity,
                  receivedAssetQuantity: payment.receivedAssetQuantity,
                  asset: "BTC",
                  network: "BTC",
                  createdAt: "2026-09-19T12:00:00.000Z",
                },
              }
            : paymentDetail,
        );
      return defaultHandler(url);
    });
    open(`/payment-reviews/${payment.paymentId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reject settlement" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Reject settlement" });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: "Reject" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject settlement" }));
    expect(
      await screen.findByText("This review was already decided by another administrator."),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.pathname.endsWith(`/${payment.paymentId}/review`)),
      ).toHaveLength(2),
    );
    expect(screen.queryByRole("button", { name: "Reject settlement" })).not.toBeInTheDocument();
  });

  it("rejects with a required reason and refreshes the failed state", async () => {
    let rejected = false;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/${payment.paymentId}/reject`)) {
        rejected = true;
        return ok({
          paymentId: payment.paymentId,
          status: "FAILED",
          decision: "REJECTED",
          reason: "Insufficient settlement",
          decidedAt: "2026-09-19T12:00:00.000Z",
          replayed: false,
        });
      }
      if (url.pathname.endsWith(`/${payment.paymentId}/review`))
        return ok(
          rejected
            ? {
                ...paymentDetail,
                status: "FAILED",
                decision: {
                  decision: "REJECTED",
                  adminId: "admin-1",
                  reason: "Insufficient settlement",
                  expectedAssetQuantity: payment.expectedAssetQuantity,
                  receivedAssetQuantity: payment.receivedAssetQuantity,
                  asset: "BTC",
                  network: "BTC",
                  createdAt: "2026-09-19T12:00:00.000Z",
                },
              }
            : paymentDetail,
        );
      return defaultHandler(url);
    });
    open(`/payment-reviews/${payment.paymentId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reject settlement" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Reject settlement" });
    expect(within(dialog).getByRole("button", { name: "Reject settlement" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: "Insufficient settlement" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reject settlement" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.pathname.endsWith(`/${payment.paymentId}/review`)),
      ).toHaveLength(2),
    );
    expect(screen.queryByRole("button", { name: "Reject settlement" })).not.toBeInTheDocument();
    expect(screen.getAllByText("Insufficient settlement").length).toBeGreaterThan(0);
  });

  it("handles an already-rejected 409 by re-fetching", async () => {
    let changed = false;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/${payment.paymentId}/approve`)) {
        changed = true;
        return fail(409, "PAYMENT_REVIEW_ALREADY_REJECTED", "Already rejected");
      }
      if (url.pathname.endsWith(`/${payment.paymentId}/review`))
        return ok(
          changed
            ? {
                ...paymentDetail,
                status: "FAILED",
                decision: {
                  decision: "REJECTED",
                  adminId: "admin-2",
                  reason: "Other admin",
                  expectedAssetQuantity: payment.expectedAssetQuantity,
                  receivedAssetQuantity: payment.receivedAssetQuantity,
                  asset: "BTC",
                  network: "BTC",
                  createdAt: "2026-09-19T12:00:00.000Z",
                },
              }
            : paymentDetail,
        );
      return defaultHandler(url);
    });
    open(`/payment-reviews/${payment.paymentId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Approve settlement" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Approve settlement" });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: "Approve" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve settlement" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.pathname.endsWith(`/${payment.paymentId}/review`)),
      ).toHaveLength(2),
    );
    expect(
      screen.getByText("This review was already decided by another administrator."),
    ).toBeInTheDocument();
  });

  it("does not replay an uncertain decision and locks actions until a GET succeeds", async () => {
    let attempts = 0;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/${payment.paymentId}/approve`)) {
        attempts += 1;
        throw new TypeError("lost connection");
      }
      return defaultHandler(url);
    });
    open(`/payment-reviews/${payment.paymentId}`);
    fireEvent.click(await screen.findByRole("button", { name: "Approve settlement" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Approve settlement" });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: "Reviewed" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Approve settlement" }));
    expect(
      await screen.findByText(
        "Decision result could not be confirmed. Refresh the review before attempting another action.",
      ),
    ).toBeInTheDocument();
    expect(attempts).toBe(1);
    expect(screen.getByRole("button", { name: "Approve settlement" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Refresh review" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.pathname.endsWith(`/${payment.paymentId}/review`)),
      ).toHaveLength(2),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Approve settlement" })).toBeEnabled(),
    );
    expect(attempts).toBe(1);
  });

  it.each(["approve", "reject"] as const)(
    "treats HTTP 408 %s as uncertain until an authoritative GET succeeds",
    async (action) => {
      let attempts = 0;
      let reads = 0;
      const { calls } = installFetch((url) => {
        if (url.pathname.endsWith(`/${payment.paymentId}/${action}`)) {
          attempts += 1;
          return fail(408, "REQUEST_TIMEOUT", "Decision timed out");
        }
        if (url.pathname.endsWith(`/${payment.paymentId}/review`)) {
          reads += 1;
          return reads === 2 ? fail(503, "SERVICE_UNAVAILABLE", "Unavailable") : ok(paymentDetail);
        }
        return defaultHandler(url);
      });
      open(`/payment-reviews/${payment.paymentId}`);
      const label = action === "approve" ? "Approve settlement" : "Reject settlement";
      fireEvent.click(await screen.findByRole("button", { name: label }));
      const dialog = await screen.findByRole("alertdialog", { name: label });
      fireEvent.change(within(dialog).getByLabelText(/Reason/), {
        target: { value: "Evidence reviewed" },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: label }));
      expect(
        await screen.findByText(
          "Decision result could not be confirmed. Refresh the review before attempting another action.",
        ),
      ).toBeInTheDocument();
      expect(attempts).toBe(1);
      expect(screen.getByRole("button", { name: "Approve settlement" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Reject settlement" })).toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: "Refresh review" }));
      await waitFor(() => expect(reads).toBe(2));
      expect(await screen.findByText("Unavailable")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Approve settlement" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reject settlement" })).not.toBeInTheDocument();
      expect(attempts).toBe(1);

      fireEvent.click(screen.getByRole("button", { name: "Refresh review" }));
      await waitFor(() => expect(reads).toBe(3));
      await waitFor(() => {
        expect(screen.getByRole("button", { name: "Approve settlement" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "Reject settlement" })).toBeEnabled();
      });
      expect(attempts).toBe(1);
      expect(
        calls.filter((call) => call.url.pathname.endsWith(`/${payment.paymentId}/${action}`)),
      ).toHaveLength(1);
    },
  );

  it("hides payment decisions when the authoritative detail has a malformed amount", async () => {
    installFetch((url) =>
      url.pathname.endsWith(`/${payment.paymentId}/review`)
        ? ok({ ...paymentDetail, expectedUsdAmount: "NaN" })
        : defaultHandler(url),
    );
    open(`/payment-reviews/${payment.paymentId}`);
    expect(await screen.findByText(/invalid USD amount data/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve settlement" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reject settlement" })).not.toBeInTheDocument();
  });
});
