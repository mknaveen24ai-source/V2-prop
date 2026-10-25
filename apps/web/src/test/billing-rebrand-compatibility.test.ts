import { afterEach, describe, expect, it } from "vitest";
import { billingRetryKey } from "../lib/billing-api";

afterEach(() => sessionStorage.clear());

describe("billing retry compatibility during the Prop Venturas rebrand", () => {
  it("reuses an uncertain pre-rebrand purchase key instead of creating another mutation", () => {
    const scope = "purchase:existing-product";
    sessionStorage.setItem(`pipzora:billing:${scope}`, "uncertain-purchase-key");

    expect(billingRetryKey(scope)).toBe("uncertain-purchase-key");
  });

  it("retains the same key across repeated invoice attempts", () => {
    const scope = "invoice:existing-obligation";
    const first = billingRetryKey(scope);
    expect(billingRetryKey(scope)).toBe(first);
    expect(sessionStorage.getItem(`pipzora:billing:${scope}`)).toBe(first);
  });
});
