import { act, screen } from "@testing-library/react";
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

  it("initiates payment through PIPZORA and renders the safe BTCPay handoff", async () => {
    const fetchSpy = installCommerceFetch({
      ["POST " + PAYMENT_START_PATH]: success(payment()),
    });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    await user.click(await screen.findByRole("button", { name: "Continue to secure payment" }));

    expect(await screen.findByRole("heading", { name: "Awaiting payment" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Open secure payment" })).toHaveAttribute(
      "href",
      "https://payments.example.test/i/secure-payment",
    );
    expect(screen.getByRole("link", { name: "Open secure payment" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
    const startCalls = callsFor(fetchSpy, "POST", PAYMENT_START_PATH);
    expect(startCalls).toHaveLength(1);
    expect(startCalls[0]?.[1]?.body).toBe(
      JSON.stringify({ asset: "BTC", network: "BITCOIN_MAINNET" }),
    );
    const headers = new Headers(startCalls[0]?.[1]?.headers);
    expect(headers.get("x-csrf-token")).toBe("payment-csrf-proof");
    expect(headers.get("idempotency-key")).toMatch(/^payment-[0-9a-f-]{36}$/);
  });

  it("offers only the three production-verified asset and network pairs", async () => {
    const fetchSpy = installCommerceFetch({
      ["POST " + PAYMENT_START_PATH]: success({
        ...payment(),
        asset: "USDT",
        network: "TRON_TRC20",
      }),
    });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("radio", { name: "Bitcoin mainnet" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "USDT on TRON" })).toBeEnabled();
    expect(screen.getByRole("radio", { name: "USDT on Polygon" })).toBeEnabled();
    const tron = await screen.findByDisplayValue("usdt-tron");
    await user.click(tron);
    await user.click(screen.getByRole("button", { name: "Continue to secure payment" }));

    const startCall = callsFor(fetchSpy, "POST", PAYMENT_START_PATH)[0];
    expect(startCall?.[1]?.body).toBe(JSON.stringify({ asset: "USDT", network: "TRON_TRC20" }));
    expect(document.body).not.toHaveTextContent(/BSC|BEP20|Binance Smart Chain/i);
  });

  it("reuses the same payment idempotency key after an initiation network failure", async () => {
    const initiation = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(success(payment()));
    const fetchSpy = installCommerceFetch({ ["POST " + PAYMENT_START_PATH]: initiation });
    const user = userEvent.setup();
    renderCommerceRoute(PAYMENT_ROUTE);

    const button = await screen.findByRole("button", { name: "Continue to secure payment" });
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
    expect(screen.getAllByText("USD 16.00").length).toBeGreaterThan(0);
    expect(screen.queryByText("Payment failed")).not.toBeInTheDocument();
  });

  it.each([
    ["DETECTED", "Payment detected"],
    ["CONFIRMING", "Payment processing"],
  ])("maps backend %s to %s", async (status, heading) => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment(status)) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
    expect(screen.getAllByText(/PIPZORA/).length).toBeGreaterThan(0);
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
        "PIPZORA reports both confirmed payment and completed challenge activation.",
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
    expect(screen.queryByRole("link", { name: "Open secure payment" })).not.toBeInTheDocument();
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
        baseAmount: "16.00000000",
        discountAmount: "16.00000000",
        finalAmount: "0.00000000",
        completedAt: "2026-09-15T12:00:00.000Z",
      }),
      ["GET " + PAYMENT_PATH]: failure(404, "PAYMENT_NOT_FOUND"),
    });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByRole("heading", { name: "Challenge activated" })).toBeVisible();
    expect(screen.getByText(/No additional payment handoff is required/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open secure payment" })).not.toBeInTheDocument();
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
    expect(
      screen.queryByRole("heading", { name: "Choose payment network" }),
    ).not.toBeInTheDocument();
  });

  it("keeps long order identities accessible without exposing provider credentials", async () => {
    installCommerceFetch({ ["GET " + PAYMENT_PATH]: success(payment()) });
    renderCommerceRoute(PAYMENT_ROUTE);

    expect(await screen.findByText(PUBLIC_ORDER_ID)).toBeVisible();
    expect((await screen.findAllByText(PAYMENT_ID))[0]).toBeVisible();
    expect(document.body).not.toHaveTextContent(/api key|webhook secret|store secret/i);
    expect(screen.getByText("BTC · BTC on Bitcoin mainnet")).toBeVisible();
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

    await user.click(await screen.findByRole("link", { name: "View challenge" }));
    expect(
      await screen.findByRole("heading", { name: "Trader dashboard destination" }),
    ).toBeVisible();
  });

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
