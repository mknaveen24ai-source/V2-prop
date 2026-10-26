import { afterEach, describe, expect, it } from "vitest";
import { billingRetryKey } from "../lib/billing-api";

afterEach(() => sessionStorage.clear());

describe("billing retry key", () => {
  it("reuses an uncertain purchase key after a refresh instead of creating another mutation", () => {
    const scope = "purchase:existing-product";
    sessionStorage.setItem(`prop-venturas:billing:${scope}`, "uncertain-purchase-key");

    expect(billingRetryKey(scope)).toBe("uncertain-purchase-key");
  });

  it("retains the same key across repeated invoice attempts", () => {
    const scope = "invoice:existing-obligation";
    const first = billingRetryKey(scope);
    expect(billingRetryKey(scope)).toBe(first);
    expect(sessionStorage.getItem(`prop-venturas:billing:${scope}`)).toBe(first);
  });

  it("keeps keys for different scopes independent", () => {
    expect(billingRetryKey("invoice:one")).not.toBe(billingRetryKey("invoice:two"));
  });
});
