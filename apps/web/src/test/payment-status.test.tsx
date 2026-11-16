import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAYMENT_POLL_INTERVAL_MS } from "../routes/payment-status-route";
import {
  CHECKOUT_ID,
  PAYMENT_ID,
  PRODUCT_ID,
  PUBLIC_ORDER_ID,
  failure,
  installCommerceFetch,
  order,
  payment,
  renderCommerceRoute,
  success,
} from "./commerce-test-fixtures";

const PAYMENT_PATH = "/api/v1/challenge-checkouts/" + CHECKOUT_ID + "/payment";
const PAYMENT_START_PATH = "/api/v1/challenge-checkouts/" + CHECKOUT_ID + "/payments";
const ORDER_PATH = "/api/v1/challenge-orders/" + PUBLIC_ORDER_ID;
const PAYMENT_ROUTE = "/app/checkouts/" + CHECKOUT_ID + "?order=" + PUBLIC_ORDER_ID;

function pathOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return new URL(input, "https://web.example.test").pathname;
  if (input instanceof URL) return input.pathname;
  return new URL(input.url).pathname;
}

function callsFor(fetchSpy: ReturnType<typeof installCommerceFetch>, method: string, path: string) {
  return fetchSpy.mock.calls.filter(
    ([input, init]) => (init?.method ?? "GET") === method && pathOf(input) === path,
  );
}

async function flushEffects() {
  await act(async () => {
    for (let index = 0; index < 12; index += 1) await Promise.resolve();
  });
}

describe("authoritative challenge payment status", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    document.cookie = "pf_csrf=payment-csrf-proof";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("initiates payment through Prop Venturas and renders the safe hosted checkout handoff", async () => {
    const fetchSpy = installCommerceFetch({
      ["POST " + PAYMENT_START_PATH]: success(payment()),
    });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    await user.click(
      await screen.findByRole("checkbox", { name: /I agree to the/ }, { timeout: 5_000 }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Pay with crypto" }, { timeout: 5_000 }),
    );

    expect(await screen.findByRole("heading", { name: "Awaiting payment" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Open crypto checkout" })).toHaveAttribute(
      "href",
      "https://nowpayments.io/payment/?iid=4000000001",
    );
    expect(screen.getByRole("link", { name: "Open crypto checkout" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    const startCalls = callsFor(fetchSpy, "POST", PAYMENT_START_PATH);
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0]?.[1]?.body).toBe(JSON.stringify({ acceptCheckoutPolicies: true }));
    const headers = new Headers(startCalls[0]?.[1]?.headers);
    expect(headers.get("x-csrf-token")).toBe("payment-csrf-proof");
    expect(headers.get("idempotency-key")).toMatch(/^payment-[0-9a-f-]{36}$/);
  }, 15_000);

  it("delegates crypto and network selection to the hosted checkout", async () => {
    const fetchSpy = installCommerceFetch({
      ["POST " + PAYMENT_START_PATH]: success(payment()),
    });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByText("Secure hosted checkout")).toBeVisible();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    await user.click(
      await screen.findByRole("checkbox", { name: /I agree to the/ }, { timeout: 5_000 }),
    );
    await user.click(screen.getByRole("button", { name: "Pay with crypto" }));

    const startCall = callsFor(fetchSpy, "POST", PAYMENT_START_PATH)[0];
    expect(startCall?.[1]?.body).toBe(JSON.stringify({ acceptCheckoutPolicies: true }));
  });

  it("reuses the same payment idempotency key after an initiation network failure", async () => {
    const initiation = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(success(payment()));
    const fetchSpy = installCommerceFetch({ ["POST " + PAYMENT_START_PATH]: initiation });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    await user.click(await screen.findByRole("checkbox", { name: /I agree to the/ }));
    const button = screen.getByRole("button", { name: "Pay with crypto" });
    await user.click(button);
    expect(await screen.findByText(/Retry will safely reuse this request/)).toBeVisible();
    await user.click(button);
    expect(await screen.findByRole("heading", { name: "Awaiting payment" })).toBeVisible();

    const calls = callsFor(fetchSpy, "POST", PAYMENT_START_PATH);
    expect(calls).toHaveLength(2);
    expect(new Headers(calls[0]?.[1]?.headers).get("idempotency-key")).toBe(
      new Headers(calls[1]?.[1]?.headers).get("idempotency-key"),
    );
  });

  it("renders an authoritative awaiting-payment state without treating it as failure", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment()) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Awaiting payment" })).toBeVisible();
    expect(screen.getAllByText("USD 20.00").length).toBeGreaterThan(0);
    expect(screen.queryByText("Payment failed")).not.toBeInTheDocument();
  });

  it.each([
    ["DETECTED", "Payment detected"],
    ["CONFIRMING", "Payment processing"],
  ])("maps backend %s to %s", async (status, heading) => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment(status)) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
    expect(screen.getAllByText(/Prop Venturas/).length).toBeGreaterThan(0);
  });

  it("shows an interrupted create as a do-not-pay-twice confirmation without a checkout link", async () => {
    const fetchSpy = installCommerceFetch({
      ["GET " + PAYMENT_PATH]: success({ ...payment("CREATE_UNKNOWN"), checkoutLink: null }),
    });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Confirming your checkout" })).toBeVisible();
    expect(screen.getByText(/Do not pay twice/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open crypto checkout" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pay with crypto" })).not.toBeInTheDocument();
    expect(callsFor(fetchSpy, "POST", PAYMENT_START_PATH)).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/Plisio/i);
  });

  it("states that a payment under manual review is received and grants no access", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment("MANUAL_REVIEW")) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(
      await screen.findByRole("heading", { name: "Payment received — under review" }),
    ).toBeVisible();
    expect(screen.getByText(/No access has been granted yet/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open crypto checkout" })).not.toBeInTheDocument();
  });

  it("refuses to start a payment answered by a different provider than the active one", async () => {
    installCommerceFetch({
      ["POST " + PAYMENT_START_PATH]: success({ ...payment(), provider: "PLISIO" }),
    });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    await user.click(
      await screen.findByRole("checkbox", { name: /I agree to the/ }, { timeout: 5_000 }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Pay with crypto" }, { timeout: 5_000 }),
    );
    expect(await screen.findByText("Payment not started")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open crypto checkout" })).not.toBeInTheDocument();
  });

  it("returns keyboard focus to the pay button after a failed payment start, not on first render", async () => {
    installCommerceFetch({
      ["POST " + PAYMENT_START_PATH]: failure(500, "PAYMENT_UNAVAILABLE"),
    });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    const box = await screen.findByRole("checkbox", { name: /I agree to the/ }, { timeout: 5_000 });
    const button = await screen.findByRole("button", { name: "Pay with crypto" });
    expect(button).not.toHaveFocus();
    await user.click(box);
    expect(box).toHaveFocus();
    // Submit from the checkbox (Enter key): focus is not on the button when the start fails.
    fireEvent.submit(document.getElementById("payment-method-form")!);
    expect(await screen.findByText("Payment not started")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Payment could not be started");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Pay with crypto" })).toHaveFocus(),
    );
  });

  it("shows confirmed payment and a real challenge destination after fulfillment", async () => {
    installCommerceFetch({
      ["GET " + ORDER_PATH]: success({
        ...order,
        status: "COMPLETED",
        completedAt: "2026-09-15T12:30:00.000Z",
      }),
      ["GET " + PAYMENT_PATH]: success(payment("CONFIRMED")),
    });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Payment confirmed" })).toBeVisible();
    expect(
      screen.getByText(
        "Prop Venturas reports both confirmed payment and completed challenge activation.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "View challenge" })).toHaveAttribute(
      "href",
      "/app#challenges",
    );
  });

  it("keeps confirmed payment distinct from still-pending fulfillment", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment("CONFIRMED")) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Payment confirmed" })).toBeVisible();
    expect(screen.getByText(/Challenge activation is still finishing/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Refresh activation" })).toBeVisible();
  });

  it("shows mismatch review as neutral review and exposes no trader review controls", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment("MISMATCH_REVIEW")) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(
      await screen.findByRole("heading", { name: "Payment received — under review" }),
    ).toBeVisible();
    expect(screen.getByText(/Do not submit another payment/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Contact support" })).toHaveAttribute(
      "href",
      "/app/support/new?category=PAYMENT",
    );
    expect(
      screen.queryByRole("button", { name: /approve|reject|force confirm|mark paid/i }),
    ).toBeNull();
    expect(document.body.textContent?.toLowerCase()).not.toContain("ref" + "und");
  });

  it("renders backend expiry without locally deciding the outcome of later funds", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment("EXPIRED")) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Payment expired" })).toBeVisible();
    expect(
      screen.getByText(/later provider event will still be evaluated by the backend/),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Choose another challenge" })).toHaveAttribute(
      "href",
      "/app/challenges",
    );
  });

  it("renders failed only when the backend status is FAILED", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment("FAILED")) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Payment failed" })).toBeVisible();
    expect(screen.getByText(/authoritative failed payment state/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Refresh status" })).not.toBeInTheDocument();
  });

  it("renders authoritative REFUNDED on direct reload without refund actions or mutations", async () => {
    const fetchSpy = installCommerceFetch({
      ["GET " + PAYMENT_PATH]: success(payment("REFUNDED")),
    });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Refunded" })).toBeVisible();
    expect(screen.getByText(/marked as refunded/)).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Payment status temporarily unavailable" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Open crypto checkout" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /refund/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /refund/i })).not.toBeInTheDocument();
    expect(fetchSpy.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
    expect(fetchSpy.mock.calls.every(([input]) => !pathOf(input).includes("refund"))).toBe(true);
  });

  it("shows a completed zero-due order without fabricating a payment", async () => {
    installCommerceFetch({
      ["GET " + ORDER_PATH]: success({
        ...order,
        status: "COMPLETED",
        baseAmount: "20.00000000",
        discountAmount: "20.00000000",
        finalAmount: "0.00000000",
        completedAt: "2026-09-15T12:00:00.000Z",
      }),
      ["GET " + PAYMENT_PATH]: failure(404, "PAYMENT_NOT_FOUND"),
    });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Challenge activated" })).toBeVisible();
    expect(screen.getByText(/No additional payment handoff is required/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open crypto checkout" })).not.toBeInTheDocument();
  });

  it("retains the last pending state through a transient polling network failure", async () => {
    vi.useFakeTimers();
    const statusRoute = vi
      .fn()
      .mockResolvedValueOnce(success(payment()))
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(success(payment("CONFIRMING")));
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: statusRoute });
    renderCommerceRoute(PAYMENT_ROUTE);
    await flushEffects();

    expect(screen.getByRole("heading", { name: "Awaiting payment" })).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAYMENT_POLL_INTERVAL_MS);
    });
    expect(screen.getByText("Status connection interrupted")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Awaiting payment" })).toBeVisible();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAYMENT_POLL_INTERVAL_MS);
    });
    expect(screen.getByRole("heading", { name: "Payment processing" })).toBeVisible();
    expect(screen.queryByText("Status connection interrupted")).not.toBeInTheDocument();
  });

  it("stops status polling when the backend returns a terminal state", async () => {
    vi.useFakeTimers();
    const statusRoute = vi.fn(() => Promise.resolve(success(payment("EXPIRED"))));
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: statusRoute });
    renderCommerceRoute(PAYMENT_ROUTE);
    await flushEffects();

    expect(screen.getByRole("heading", { name: "Payment expired" })).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAYMENT_POLL_INTERVAL_MS * 3);
    });
    expect(statusRoute).toHaveBeenCalledTimes(1);
  });

  it("stops status polling when the backend returns REFUNDED", async () => {
    vi.useFakeTimers();
    const statusRoute = vi.fn(() => Promise.resolve(success(payment("REFUNDED"))));
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: statusRoute });
    renderCommerceRoute(PAYMENT_ROUTE);
    await flushEffects();

    expect(screen.getByRole("heading", { name: "Refunded" })).toBeVisible();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAYMENT_POLL_INTERVAL_MS * 3);
    });
    expect(statusRoute).toHaveBeenCalledTimes(1);
  });

  it("cleans up a pending polling timer when the route unmounts", async () => {
    vi.useFakeTimers();
    const statusRoute = vi.fn(() => Promise.resolve(success(payment())));
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: statusRoute });
    const view = renderCommerceRoute(PAYMENT_ROUTE);
    await flushEffects();

    expect(screen.getByRole("heading", { name: "Awaiting payment" })).toBeVisible();
    expect(statusRoute).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAYMENT_POLL_INTERVAL_MS * 2);
    });
    expect(statusRoute).toHaveBeenCalledTimes(1);
  });

  it("does not interpret an initial network interruption as an unpaid or failed state", async () => {
    installCommerceFetch({
      ["GET " + PAYMENT_PATH]: async () => Promise.reject(new TypeError("offline")),
    });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(
      await screen.findByRole("heading", { name: "Payment status temporarily unavailable" }),
    ).toBeVisible();
    expect(screen.getByText(/No payment outcome was inferred/)).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Payment failed" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Pay with crypto" })).not.toBeInTheDocument();
  });

  it("keeps long order identities accessible without exposing provider credentials", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment()) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByText(PUBLIC_ORDER_ID)).toBeVisible();
    expect((await screen.findAllByText(PAYMENT_ID))[0]).toBeVisible();
    expect(document.body).not.toHaveTextContent(/api key|webhook secret|store secret/i);
    expect(screen.getByText("Hosted crypto checkout")).toBeVisible();
    expect(PRODUCT_ID).toMatch(/[0-9a-f-]{36}/);
  });

  it("navigates from confirmed fulfillment back into the real dashboard context", async () => {
    installCommerceFetch({
      ["GET " + ORDER_PATH]: success({
        ...order,
        status: "COMPLETED",
        completedAt: "2026-09-15T12:30:00.000Z",
      }),
      ["GET " + PAYMENT_PATH]: success(payment("CONFIRMED")),
    });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    await user.click(
      await screen.findByRole("link", { name: "View challenge" }, { timeout: 5_000 }),
    );
    expect(
      await screen.findByRole("heading", { name: "Trader dashboard destination" }),
    ).toBeVisible();
  }, 10_000);

  it("keeps payment navigation usable from the mobile shell menu", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment()) });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    await screen.findByRole("heading", { name: "Awaiting payment" });
    await user.click(screen.getByRole("button", { name: "Open navigation" }));
    const current = screen.getByRole("link", { name: "Challenges" });
    expect(current).toHaveAttribute("aria-current", "page");
    expect(current).toHaveAttribute("href", "/app/challenges");
  });
});
