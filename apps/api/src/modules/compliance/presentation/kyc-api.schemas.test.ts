import { describe, expect, it } from "vitest";
import { decideKycSchema, kycScreeningSchema, submitKycSchema } from "./kyc-api.schemas.js";

const document = (kind: "GOVERNMENT_ID" | "SELFIE" | "PROOF_OF_ADDRESS") => ({
  kind,
  contentType: "image/png" as const,
  base64: "iVBORw0K",
});
const submission = (dateOfBirth: string) => ({
  firstName: "Ada",
  lastName: "Lovelace",
  dateOfBirth,
  residentialAddress: "1 Private Street, Zurich",
  countryCode: "CH",
  phone: "+15551234567",
  documents: [document("GOVERNMENT_ID"), document("SELFIE"), document("PROOF_OF_ADDRESS")],
});

describe("F-03 KYC request schemas", () => {
  it.each(["1990-02-30", "1990-13-01", "not-a-date", "1990-1-2", "2999-01-01"])(
    "rejects the date of birth %s at the boundary",
    (dateOfBirth) => {
      expect(submitKycSchema.safeParse(submission(dateOfBirth)).success).toBe(false);
    },
  );

  it("leaves the 18+ rule to the service so it answers with its own stable code", () => {
    const tomorrowsAdult = new Date();
    tomorrowsAdult.setUTCFullYear(tomorrowsAdult.getUTCFullYear() - 10);
    expect(
      submitKycSchema.safeParse(submission(tomorrowsAdult.toISOString().slice(0, 10))).success,
    ).toBe(true);
  });

  it("requires a no-match result to cover a sanctions list and the PEP list", () => {
    const parse = (listsChecked: string[]) =>
      kycScreeningSchema.safeParse({ outcome: "NO_MATCH", listsChecked, reasonCodes: ["NO_HIT"] });
    expect(parse(["PEP"]).success).toBe(false);
    expect(parse(["SANCTIONS_OFAC"]).success).toBe(false);
    expect(parse(["SANCTIONS_OFAC", "PEP"]).success).toBe(true);
    expect(parse(["SANCTIONS_UN", "SANCTIONS_EU", "PEP"]).success).toBe(true);
  });

  it("allows a match to be recorded against any single list", () => {
    expect(
      kycScreeningSchema.safeParse({
        outcome: "SANCTIONS_MATCH",
        listsChecked: ["SANCTIONS_OFAC"],
        reasonCodes: ["CONFIRMED_HIT"],
      }).success,
    ).toBe(true);
  });

  it("accepts only codes: no free text, no unknown lists or reason codes", () => {
    const base = { outcome: "NO_MATCH", listsChecked: ["SANCTIONS_OFAC", "PEP"], reasonCodes: [] };
    expect(kycScreeningSchema.safeParse({ ...base, notes: "John Smith, DOB" }).success).toBe(false);
    expect(kycScreeningSchema.safeParse({ ...base, listsChecked: ["OFAC", "PEP"] }).success).toBe(
      false,
    );
    expect(kycScreeningSchema.safeParse({ ...base, reasonCodes: ["Looks fine"] }).success).toBe(
      false,
    );
    expect(
      kycScreeningSchema.safeParse({ ...base, listsChecked: ["PEP", "PEP", "SANCTIONS_UN"] })
        .success,
    ).toBe(false);
  });

  it("carries the screening on a decision and defaults the reason codes", () => {
    const parsed = decideKycSchema.parse({
      expectedVersion: "2",
      action: "APPROVE",
      internalReason: "Identity verified",
      screening: { outcome: "NO_MATCH", listsChecked: ["SANCTIONS_OFAC", "PEP"] },
    });
    expect(parsed.screening?.reasonCodes).toEqual([]);
  });
});
