import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PRODUCT_ID,
  installCommerceFetch,
  renderCommerceRoute,
  success,
} from "./commerce-test-fixtures";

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
    expect(
      screen.getByRole("navigation", { name: "Trader navigation", hidden: true }),
    ).toBeInTheDocument();
  });

  it("renders only live product values returned by the catalog contract", async () => {
    installCommerceFetch();
    renderCommerceRoute("/app/challenges");

    expect(await screen.findByRole("heading", { name: "Choose your challenge" })).toBeVisible();
    expect(await screen.findByRole("heading", { name: "Prop Venturas One-Step" })).toBeVisible();
    expect(screen.getByText("USD 10,000.00")).toBeVisible();
    expect(screen.getByText("USD 9.00 per week")).toBeVisible();
    expect(screen.getByText("2%")).toBeVisible();
    expect(screen.getByText("4% trailing · no lock")).toBeVisible();
    expect(screen.getByText("12% target")).toBeVisible();
    expect(screen.queryByText("Phase 2")).not.toBeInTheDocument();
  });

  it("shows one evaluation without Phase 2 or Phase 3 marketing", async () => {
    installCommerceFetch();
    renderCommerceRoute("/app/challenges");
    expect(await screen.findByText("One evaluation")).toBeVisible();
    expect(screen.queryByText(/Phase [23]/)).not.toBeInTheDocument();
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

    await user.click(
      await screen.findByRole("link", { name: "Select this challenge" }, { timeout: 5_000 }),
    );

    expect(
      await screen.findByRole("heading", { name: "Start a weekly One-Step evaluation" }),
    ).toBeVisible();
    expect(document.activeElement).toHaveAttribute("id", "main-content");
    expect(screen.getAllByText(/USD 10,000.00 account/).length).toBeGreaterThan(0);
    expect(document.title).toBe("Weekly Checkout — Prop Venturas");
  }, 10_000);

  it("renders only the rolling checkout and sends no retired billing request", async () => {
    const fetchSpy = installCommerceFetch();
    renderCommerceRoute(`/app/challenges/${PRODUCT_ID}/checkout`);
    expect(
      await screen.findByRole("heading", { name: "Start a weekly One-Step evaluation" }),
    ).toBeVisible();
    // The capability read is not mocked here, so the rolling action stays unavailable (fail closed).
    expect(await screen.findByText(/No payment can be created from this page/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Create Payment Invoice" })).toBeNull();
    expect(screen.queryByLabelText("Coupon code")).toBeNull();
    const paths = fetchSpy.mock.calls.map(
      ([input]) =>
        new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
          "https://web.example.test",
        ).pathname,
    );
    expect(paths).not.toContain("/api/v1/billing/dashboard");
    expect(paths).not.toContain("/api/v1/billing/coupons/preview");
  });
});
