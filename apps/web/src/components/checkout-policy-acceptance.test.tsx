import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { policyPath } from "../lib/policy-api";
import { CheckoutPolicyAcceptance } from "./checkout-policy-acceptance";

describe("CheckoutPolicyAcceptance", () => {
  it("underlines every policy link and keeps a visible keyboard focus style", () => {
    render(<CheckoutPolicyAcceptance id="accept-x" checked={false} onCheckedChange={vi.fn()} />);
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
      expect(link).toHaveClass("underline");
      expect(link).toHaveClass("focus-visible:outline-2");
      expect(link).toHaveClass("focus-visible:outline-offset-2");
    }
  });

  it("labels the checkbox with the agreed wording", () => {
    render(<CheckoutPolicyAcceptance id="accept-x" checked={false} onCheckedChange={vi.fn()} />);
    expect(
      screen.getByRole("checkbox", {
        name: "I agree to the Terms, the Refund Policy and the Risk Disclosure.",
      }),
    ).toHaveAttribute("id", "accept-x");
  });
});
