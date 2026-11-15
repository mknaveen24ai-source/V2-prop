import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { policyPath } from "../lib/policy-api";
import {
  CHECKOUT_ID,
  PUBLIC_ORDER_ID,
  installCommerceFetch,
  payment,
  renderCommerceRoute,
  success,
} from "./commerce-test-fixtures";

const START_PATH = "/api/v1/challenge-checkouts/" + CHECKOUT_ID + "/payments";
const ROUTE = "/app/checkouts/" + CHECKOUT_ID + "?order=" + PUBLIC_ORDER_ID;

function startCalls(fetchSpy: ReturnType<typeof installCommerceFetch>) {
  return fetchSpy.mock.calls.filter(
    ([input, init]) =>
      (init?.method ?? "GET") === "POST" &&
      new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        "https://web.example.test",
      ).pathname === START_PATH,
  );
}

describe("legacy checkout policy acceptance", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    document.cookie = "pf_csrf=payment-csrf-proof";
  });

  it("keeps the pay button disabled until the policy box is ticked", async () => {
    installCommerceFetch({ ["POST " + START_PATH]: success(payment()) });
    const user = userEvent.setup();
    renderCommerceRoute(ROUTE);
    const button = await screen.findByRole(
      "button",
      { name: "Pay with crypto" },
      { timeout: 5_000 },
    );
    expect(button).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /I agree to the/ }));
    expect(button).toBeEnabled();
    await user.click(screen.getByRole("checkbox", { name: /I agree to the/ }));
    expect(button).toBeDisabled();
  });

  it("sends acceptCheckoutPolicies true when ticked", async () => {
    const fetchSpy = installCommerceFetch({ ["POST " + START_PATH]: success(payment()) });
    const user = userEvent.setup();
    renderCommerceRoute(ROUTE);
    await user.click(
      await screen.findByRole("checkbox", { name: /I agree to the/ }, { timeout: 5_000 }),
    );
    await user.click(screen.getByRole("button", { name: "Pay with crypto" }));
    expect(await screen.findByRole("heading", { name: "Awaiting payment" })).toBeVisible();
    const calls = startCalls(fetchSpy);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]?.body).toBe(JSON.stringify({ acceptCheckoutPolicies: true }));
  }, 15_000);

  it("never sends the request while the box is unticked", async () => {
    const fetchSpy = installCommerceFetch({ ["POST " + START_PATH]: success(payment()) });
    const user = userEvent.setup();
    renderCommerceRoute(ROUTE);
    const button = await screen.findByRole(
      "button",
      { name: "Pay with crypto" },
      { timeout: 5_000 },
    );
    await user.click(button);
    // The button sits outside the form (form="payment-method-form"), so submit the form itself:
    // this bypasses the disabled button and proves the handler's own guard.
    const form = document.getElementById("payment-method-form");
    expect(form).toBeInstanceOf(HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);
    expect(startCalls(fetchSpy)).toHaveLength(0);
  });

  it("links Terms, Refund Policy and Risk Disclosure to the legal pages", async () => {
    installCommerceFetch({ ["POST " + START_PATH]: success(payment()) });
    renderCommerceRoute(ROUTE);
    await screen.findByRole("checkbox", { name: /I agree to the/ }, { timeout: 5_000 });
    const expected: ReadonlyArray<readonly [string, string]> = [
      ["Terms", policyPath("TERMS")],
      ["Refund Policy", policyPath("REFUND")],
      ["Risk Disclosure", policyPath("RISK_DISCLOSURE")],
    ];
    for (const [name, href] of expected) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("href", href);
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("gives the checkbox an accessible name and reaches it by keyboard before the pay button", async () => {
    installCommerceFetch({ ["POST " + START_PATH]: success(payment()) });
    const user = userEvent.setup();
    renderCommerceRoute(ROUTE);
    const box = await screen.findByRole(
      "checkbox",
      { name: /I agree to the Terms/ },
      { timeout: 5_000 },
    );
    box.focus();
    expect(box).toHaveFocus();
    await user.keyboard(" ");
    expect(box).toBeChecked();
    const order = [box, screen.getByRole("button", { name: "Pay with crypto" })];
    expect(
      order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
