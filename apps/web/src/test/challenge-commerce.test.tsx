import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECKOUT_ID,
  PRODUCT_ID,
  PUBLIC_ORDER_ID,
  failure,
  installCommerceFetch,
  orderCreation,
  product,
  renderCommerceRoute,
  success,
} from "./commerce-test-fixtures";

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

describe("authenticated challenge catalog and checkout", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    document.cookie = "pf_csrf=commerce-csrf-proof";
  });

  it("announces challenge catalog loading inside the authenticated shell", async () => {
    installCommerceFetch({
      "GET /api/v1/challenge-products": async () => new Promise<Response>(() => undefined),
    });
    renderCommerceRoute("/app/challenges");

    expect(await screen.findByText("Loading challenge catalog")).toHaveAttribute("role", "status");
    expect(screen.getByRole("navigation", { name: "Trader navigation" })).toBeInTheDocument();
  });

  it("renders only live product values returned by the catalog contract", async () => {
    installCommerceFetch();
    renderCommerceRoute("/app/challenges");

    expect(await screen.findByRole("heading", { name: "Choose your challenge" })).toBeVisible();
    expect(await screen.findByRole("heading", { name: "Two-step evaluation" })).toBeVisible();
    expect(screen.getByText("USD 16,000.00")).toBeVisible();
    expect(screen.getByText("USD 16.00 fee")).toBeVisible();
    expect(screen.getByText("2%")).toBeVisible();
    expect(screen.getByText("4%")).toBeVisible();
    expect(screen.getByText("7.5% target")).toBeVisible();
    expect(screen.getByText("5% target")).toBeVisible();
  });

  it.each([
    [0, "0 phases"],
    [1, "1 phase"],
    [2, "2 phases"],
  ])("renders %i catalog phases as %s", async (phaseCount, label) => {
    installCommerceFetch({
      "GET /api/v1/challenge-products": success([
        { ...product, phases: product.phases.slice(0, phaseCount) },
      ]),
    });
    renderCommerceRoute("/app/challenges");

    expect(await screen.findByText(label)).toBeVisible();
  });

  it("renders an intentional empty catalog without placeholder products", async () => {
    installCommerceFetch({ "GET /api/v1/challenge-products": success([]) });
    renderCommerceRoute("/app/challenges");

    expect(await screen.findByText("No challenges are currently available")).toBeVisible();
    expect(screen.queryByText("$25K")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Select this challenge" })).not.toBeInTheDocument();
  });

  it("keeps catalog failure recoverable and does not substitute business data", async () => {
    const catalogRoute = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(success([]));
    installCommerceFetch({ "GET /api/v1/challenge-products": catalogRoute });
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges");

    expect((await screen.findAllByText("Challenge catalog unavailable"))[0]).toBeVisible();
    expect(screen.getByText(/No challenge values were substituted/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No challenges are currently available")).toBeVisible();
    expect(catalogRoute).toHaveBeenCalledTimes(2);
  });

  it("carries an exact catalog selection into the checkout route", async () => {
    installCommerceFetch();
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges");

    await user.click(await screen.findByRole("link", { name: "Select this challenge" }));

    expect(await screen.findByRole("heading", { name: "Configure checkout" })).toBeVisible();
    expect(document.activeElement).toHaveAttribute("id", "main-content");
    expect(screen.getByRole("heading", { name: "Selected challenge" })).toBeVisible();
    expect(screen.getAllByText("USD 16,000.00").length).toBeGreaterThan(0);
    expect(document.title).toBe("Challenge Checkout — PIPZORA");
  });

  it("validates a coupon and displays only authoritative pricing strings", async () => {
    const fetchSpy = installCommerceFetch({
      "POST /api/v1/checkout/coupon/validate": success({
        valid: true,
        code: "SAVE25",
        baseAmount: "16.00000000",
        discountAmount: "4.00000000",
        finalAmount: "12.00000000",
      }),
    });
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    await user.type(await screen.findByLabelText("Coupon code"), " save25 ");
    await user.click(screen.getByRole("button", { name: "Validate coupon" }));

    expect(await screen.findByText("SAVE25 validated by PIPZORA.")).toBeVisible();
    expect(screen.getByText("− USD 4.00")).toBeVisible();
    expect(screen.getByText("USD 12.00")).toBeVisible();
    const [request] = callsFor(fetchSpy, "POST", "/api/v1/checkout/coupon/validate")[0] ?? [];
    expect(request).toBeDefined();
    const call = callsFor(fetchSpy, "POST", "/api/v1/checkout/coupon/validate")[0];
    expect(call?.[1]?.body).toBe(
      JSON.stringify({ challengeProductId: PRODUCT_ID, couponCode: "save25" }),
    );
    expect(new Headers(call?.[1]?.headers).get("x-csrf-token")).toBe("commerce-csrf-proof");
  });

  it("renders a backend-rejected coupon as invalid rather than a network error", async () => {
    installCommerceFetch({
      "POST /api/v1/checkout/coupon/validate": failure(404, "COUPON_NOT_FOUND"),
    });
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    await user.type(await screen.findByLabelText("Coupon code"), "NOTREAL");
    await user.click(screen.getByRole("button", { name: "Validate coupon" }));

    expect(
      await screen.findByText("This coupon is not valid for the selected challenge."),
    ).toHaveAttribute("role", "alert");
    expect(screen.getByRole("button", { name: "Continue to payment" })).toBeDisabled();
  });

  it("validates a referral without inventing a trader discount", async () => {
    installCommerceFetch({
      "POST /api/v1/checkout/affiliate/validate": success({
        valid: true,
        code: "ALPHA",
      }),
    });
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    await user.type(await screen.findByLabelText("Referral code"), " alpha ");
    await user.click(screen.getByRole("button", { name: "Validate referral" }));

    expect(await screen.findByText("ALPHA validated by PIPZORA.")).toBeVisible();
    expect(
      screen.getByText("The order service sets the authoritative total after referral validation."),
    ).toBeVisible();
    expect(screen.getAllByText("USD 16.00").length).toBeGreaterThan(0);
    expect(screen.queryByText(/commission/i)).not.toBeInTheDocument();
  });

  it("keeps coupon and referral inputs mutually exclusive", async () => {
    installCommerceFetch();
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    const coupon = await screen.findByLabelText("Coupon code");
    const referral = screen.getByLabelText("Referral code");
    await user.type(coupon, "SAVE25");

    expect(referral).toBeDisabled();
    await user.clear(coupon);
    expect(referral).toBeEnabled();
    await user.type(referral, "ALPHA");
    expect(coupon).toBeDisabled();
  });

  it("ignores a stale coupon response after the trader switches to a referral", async () => {
    let resolveCoupon: ((response: Response) => void) | undefined;
    const pendingCoupon = new Promise<Response>((resolve) => {
      resolveCoupon = resolve;
    });
    installCommerceFetch({
      "POST /api/v1/checkout/coupon/validate": () => pendingCoupon,
    });
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    const coupon = await screen.findByLabelText("Coupon code");
    const referral = screen.getByLabelText("Referral code");
    await user.type(coupon, "SAVE25");
    await user.click(screen.getByRole("button", { name: "Validate coupon" }));
    expect(await screen.findByText("Validating with PIPZORA…")).toBeVisible();
    await user.clear(coupon);
    await user.type(referral, "ALPHA");

    resolveCoupon?.(
      success({
        valid: true,
        code: "SAVE25",
        baseAmount: "16.00000000",
        discountAmount: "4.00000000",
        finalAmount: "12.00000000",
      }),
    );
    await pendingCoupon;

    await waitFor(() => expect(referral).toHaveValue("ALPHA"));
    expect(coupon).toBeDisabled();
    expect(screen.queryByText("SAVE25 validated by PIPZORA.")).not.toBeInTheDocument();
  });

  it("preserves financial strings beyond the JavaScript safe-integer boundary", async () => {
    installCommerceFetch({
      ["GET /api/v1/challenge-products/" + PRODUCT_ID]: success({
        ...product,
        accountSize: "900719925474099312345.12000000",
        basePrice: "900719925474099312345.13000000",
      }),
    });
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    expect((await screen.findAllByText("USD 900,719,925,474,099,312,345.12"))[0]).toBeVisible();
    expect(screen.getAllByText("USD 900,719,925,474,099,312,345.13").length).toBeGreaterThan(0);
    expect(document.body).not.toHaveTextContent("900719925474099300000");
  });

  it("creates one exact order with CSRF and an idempotency key", async () => {
    const fetchSpy = installCommerceFetch();
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    await user.click(await screen.findByRole("button", { name: "Continue to payment" }));

    expect(await screen.findByRole("heading", { name: "Choose payment network" })).toBeVisible();
    const orderCalls = callsFor(fetchSpy, "POST", "/api/v1/challenge-orders");
    expect(orderCalls).toHaveLength(1);
    const request = orderCalls[0]?.[1];
    expect(request?.body).toBe(JSON.stringify({ challengeProductId: PRODUCT_ID, quantity: 1 }));
    const headers = new Headers(request?.headers);
    expect(headers.get("x-csrf-token")).toBe("commerce-csrf-proof");
    expect(headers.get("idempotency-key")).toMatch(/^order-[0-9a-f-]{36}$/);
    expect(callsFor(fetchSpy, "GET", "/api/v1/challenge-orders/" + PUBLIC_ORDER_ID)).toHaveLength(
      1,
    );
  });

  it("prevents duplicate order submission while the first request is pending", async () => {
    const pendingOrder = vi.fn(async () => new Promise<Response>(() => undefined));
    const fetchSpy = installCommerceFetch({
      "POST /api/v1/challenge-orders": pendingOrder,
    });
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    const button = await screen.findByRole("button", { name: "Continue to payment" });
    const form = button.closest("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form as HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);

    await waitFor(() =>
      expect(callsFor(fetchSpy, "POST", "/api/v1/challenge-orders")).toHaveLength(1),
    );
    expect(button).toBeDisabled();
  });

  it("reuses the same order idempotency key for a safe network retry", async () => {
    const orderRoute = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValueOnce(success(orderCreation));
    const fetchSpy = installCommerceFetch({ "POST /api/v1/challenge-orders": orderRoute });
    const user = userEvent.setup();
    renderCommerceRoute("/app/challenges/" + PRODUCT_ID + "/checkout");

    const continueButton = await screen.findByRole("button", { name: "Continue to payment" });
    await user.click(continueButton);
    expect(await screen.findByText(/Retry will safely reuse this request/)).toBeVisible();
    await user.click(continueButton);
    expect(await screen.findByRole("heading", { name: "Choose payment network" })).toBeVisible();

    const orderCalls = callsFor(fetchSpy, "POST", "/api/v1/challenge-orders");
    expect(orderCalls).toHaveLength(2);
    expect(new Headers(orderCalls[0]?.[1]?.headers).get("idempotency-key")).toBe(
      new Headers(orderCalls[1]?.[1]?.headers).get("idempotency-key"),
    );
  });

  it("routes authenticated navigation from the dashboard context into the catalog", async () => {
    installCommerceFetch();
    renderCommerceRoute("/app/challenges");

    const challengesLink = await screen.findByRole("link", { name: "Challenges" });
    expect(challengesLink).toHaveAttribute("href", "/app/challenges");
    expect(challengesLink).toHaveAttribute("aria-current", "page");
    expect(
      screen
        .getAllByRole("link", { name: "Dashboard" })
        .every((link) => link.getAttribute("href") === "/app"),
    ).toBe(true);
    expect(document.body).not.toHaveTextContent("tax");
    expect(document.body).not.toHaveTextContent("fee surcharge");
    expect(CHECKOUT_ID).toMatch(/[0-9a-f-]{36}/);
  });
});
