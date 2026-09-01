import { describe, expect, it } from "vitest";
import {
  approveKyc,
  assertCompleteKycEvidence,
  deriveKycStatus,
  duplicateIdentitySignal,
  nextSubmissionNumber,
  rejectKyc,
  requestKycResubmission,
  startKycReview,
  submitKyc,
  traderReviewResult,
  validateKycReviewEvidence,
} from "./kyc-policy.js";

const evidence = {
  firstNameEncrypted: "enc:first",
  lastNameEncrypted: "enc:last",
  dateOfBirthEncrypted: "enc:dob",
  residentialAddressEncrypted: "enc:address",
  countryCode: "IN",
  phoneEncrypted: "enc:phone",
  documentKinds: ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"] as const,
};

describe("manual KYC policy", () => {
  it("keeps NOT_REQUIRED derived and applies every named valid transition", () => {
    expect(deriveKycStatus(null)).toBe("NOT_REQUIRED");
    expect(submitKyc("REQUIRED")).toBe("SUBMITTED");
    expect(startKycReview("SUBMITTED")).toBe("UNDER_REVIEW");
    expect(approveKyc("UNDER_REVIEW")).toBe("APPROVED");
    expect(rejectKyc("UNDER_REVIEW")).toBe("REJECTED");
    expect(requestKycResubmission("UNDER_REVIEW")).toBe("RESUBMISSION_REQUIRED");
    expect(submitKyc("RESUBMISSION_REQUIRED")).toBe("SUBMITTED");
  });

  it.each(["APPROVED", "REJECTED"] as const)(
    "does not allow Trader submission from %s",
    (status) => {
      expect(() => submitKyc(status)).toThrow();
    },
  );

  it("rejects invalid transitions and incomplete evidence", () => {
    expect(() => startKycReview("REQUIRED")).toThrow();
    expect(() => approveKyc("SUBMITTED")).toThrow();
    expect(() => rejectKyc("REQUIRED")).toThrow();
    expect(() => assertCompleteKycEvidence({ ...evidence, documentKinds: ["SELFIE"] })).toThrow();
    expect(() => assertCompleteKycEvidence(evidence)).not.toThrow();
  });

  it("creates monotonic immutable submission versions", () => {
    expect(nextSubmissionNumber([])).toBe(1);
    expect(nextSubmissionNumber([1])).toBe(2);
    expect(nextSubmissionNumber([1, 2, 3])).toBe(4);
  });

  it("keeps internal review reasoning out of the Trader result", () => {
    const result = traderReviewResult("REJECTED", {
      internalReason: "private fraud investigation",
      customerSafeReason: "Identity evidence could not be verified",
    });
    expect(result).toEqual({
      status: "REJECTED",
      customerSafeReason: "Identity evidence could not be verified",
      requiredCorrections: [],
    });
    expect(result).not.toHaveProperty("internalReason");
  });

  it("requires customer-safe rejection evidence and actionable resubmission corrections", () => {
    expect(() =>
      validateKycReviewEvidence("REJECT", {
        internalReason: "private evidence",
        customerSafeReason: " ",
      }),
    ).toThrow();
    expect(() =>
      validateKycReviewEvidence(
        "REQUEST_RESUBMISSION",
        { internalReason: "unreadable", customerSafeReason: "Upload a clearer image" },
        [],
      ),
    ).toThrow();
    expect(
      validateKycReviewEvidence(
        "REQUEST_RESUBMISSION",
        { internalReason: " unreadable ", customerSafeReason: " Upload a clearer image " },
        [" PROOF_OF_ADDRESS "],
      ),
    ).toEqual({
      reasons: {
        internalReason: "unreadable",
        customerSafeReason: "Upload a clearer image",
      },
      requiredCorrections: ["PROOF_OF_ADDRESS"],
    });
    expect(() =>
      validateKycReviewEvidence(
        "INVALID" as "APPROVE",
        { internalReason: "reviewed", customerSafeReason: null },
        [],
      ),
    ).toThrow();
    expect(() =>
      validateKycReviewEvidence(
        "APPROVE",
        { internalReason: "verified", customerSafeReason: null },
        ["PROOF_OF_ADDRESS"],
      ),
    ).toThrow();
  });

  it("models duplicate identity only as a non-automatic signal", () => {
    expect(duplicateIdentitySignal("correlation:1")).toMatchObject({ automaticDecision: false });
  });
});
