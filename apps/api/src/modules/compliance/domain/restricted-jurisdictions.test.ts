import { describe, expect, it } from "vitest";
import {
  REGION_REVIEW_COUNTRY_CODES,
  RESTRICTED_COUNTRY_CODES,
  isRestrictedCountry,
  normalizeCountryCode,
  requiresRegionReview,
  restrictedCountrySources,
} from "./restricted-jurisdictions.js";

describe("F-03 restricted jurisdictions (D-08, D-41)", () => {
  it("holds exactly the founder-approved core list", () => {
    expect([...RESTRICTED_COUNTRY_CODES].sort()).toEqual(
      ["BY", "CU", "IR", "KP", "MM", "RU", "SY", "US"].sort(),
    );
    expect(REGION_REVIEW_COUNTRY_CODES).toEqual(["UA"]);
  });

  it("blocks every listed country in any letter case and ignores allowed ones", () => {
    for (const code of RESTRICTED_COUNTRY_CODES) {
      expect(isRestrictedCountry(code)).toBe(true);
      expect(isRestrictedCountry(code.toLowerCase())).toBe(true);
      expect(isRestrictedCountry(` ${code} `)).toBe(true);
    }
    for (const code of ["IN", "GB", "CH", "DE", "UA", "AE"])
      expect(isRestrictedCountry(code)).toBe(false);
  });

  it("does not block on unknown input", () => {
    expect(isRestrictedCountry(null)).toBe(false);
    expect(isRestrictedCountry(undefined)).toBe(false);
    expect(isRestrictedCountry("USA")).toBe(false);
    expect(normalizeCountryCode("u")).toBeNull();
  });

  it("flags Ukraine for a region check at KYC review without blocking it", () => {
    expect(requiresRegionReview("UA")).toBe(true);
    expect(requiresRegionReview("ua")).toBe(true);
    expect(requiresRegionReview("PL")).toBe(false);
    expect(isRestrictedCountry("UA")).toBe(false);
  });

  it("reports which sources are restricted, independently", () => {
    expect(
      restrictedCountrySources({ DECLARED: "IN", PROFILE: "US", KYC: "GB", IP: null }),
    ).toEqual(["PROFILE"]);
    expect(restrictedCountrySources({ DECLARED: "ru", IP: "KP", KYC: undefined })).toEqual([
      "DECLARED",
      "IP",
    ]);
    expect(restrictedCountrySources({ DECLARED: "IN", PROFILE: "GB" })).toEqual([]);
  });
});
