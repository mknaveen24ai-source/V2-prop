import { describe, expect, it } from "vitest";
import { ComplianceGateError } from "./compliance-errors.js";
import { assertCountriesAllowed } from "./jurisdiction-policy.js";

describe("F-03 country gate", () => {
  it("passes when every available source is allowed or unknown", () => {
    expect(() =>
      assertCountriesAllowed([
        ["DECLARED", "IN"],
        ["PROFILE", "gb"],
        ["KYC", null],
        ["IP", undefined],
      ]),
    ).not.toThrow();
  });

  it.each(["DECLARED", "PROFILE", "KYC", "IP"] as const)(
    "refuses a restricted %s country even when the others are clean",
    (source) => {
      const claims = (["DECLARED", "PROFILE", "KYC", "IP"] as const).map(
        (candidate) => [candidate, candidate === source ? "RU" : "IN"] as const,
      );
      let thrown: unknown;
      try {
        assertCountriesAllowed(claims);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ComplianceGateError);
      const error = thrown as ComplianceGateError;
      expect(error.code).toBe("JURISDICTION_RESTRICTED");
      // The caller-facing message never names the country or the source.
      expect(error.message).toBe("This service is not available for your location.");
      expect(error.message).not.toMatch(/RU|Russia|IP|KYC|profile/i);
      expect(error.internalReason).toContain(source);
    },
  );
});
