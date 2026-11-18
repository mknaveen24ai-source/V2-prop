import type { ErrorCode } from "@propfirm/contracts/errors";

/**
 * F-03 gate failures. The codes use the `JURISDICTION_`, `SANCTIONS_`, `COMPLIANCE_` and `KYC_`
 * prefixes the API error filter already allows. `message` is what the caller sees: it never names a
 * country, source, list or person. Details stay in `internalReason` (logs and audit only).
 */
export class ComplianceGateError extends Error {
  override readonly name = "ComplianceGateError";

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly internalReason?: string,
  ) {
    super(message);
  }
}

function gateError(code: string, message: string, internalReason?: string): ComplianceGateError {
  return new ComplianceGateError(code as ErrorCode, message, internalReason);
}

export const GENERIC_JURISDICTION_MESSAGE = "This service is not available for your location.";

export function jurisdictionRestricted(sources: readonly string[]): ComplianceGateError {
  return gateError(
    "JURISDICTION_RESTRICTED",
    GENERIC_JURISDICTION_MESSAGE,
    `restricted country evidence from: ${sources.join(",")}`,
  );
}

export function underMinimumAge(): ComplianceGateError {
  return gateError("KYC_UNDER_MINIMUM_AGE", "The applicant does not meet the minimum age.");
}

export function kycDateOfBirthInvalid(): ComplianceGateError {
  return gateError("KYC_DATE_OF_BIRTH_INVALID", "The date of birth is not valid.");
}

export function kycEvidenceMissing(reason: string): ComplianceGateError {
  return gateError(
    "COMPLIANCE_KYC_EVIDENCE_MISSING",
    "Approved identity evidence is required before this step.",
    reason,
  );
}

/** Admin-facing: payout release and KYC approval name what to do. No personal data. */
export function screeningRequired(message: string): ComplianceGateError {
  return gateError("SANCTIONS_SCREENING_REQUIRED", message);
}

export function screeningMatch(message: string): ComplianceGateError {
  return gateError("SANCTIONS_MATCH_RECORDED", message);
}

export function screeningNotConfigured(message: string): ComplianceGateError {
  return gateError("SANCTIONS_SCREENING_NOT_CONFIGURED", message);
}

/** Admin-facing: approving a case with a recorded match is not possible; reject or escalate. */
export function approvalBlockedByScreening(): ComplianceGateError {
  return gateError(
    "SANCTIONS_APPROVAL_BLOCKED",
    "A sanctions or PEP match or possible match is recorded, so this KYC case cannot be approved. Reject it or escalate it for compliance review.",
  );
}

export function approvalNeedsScreening(): ComplianceGateError {
  return gateError(
    "SANCTIONS_SCREENING_REQUIRED",
    "Record the sanctions and PEP screening result (lists checked, no match) before approving this KYC case.",
  );
}

/** F-04 (D-90): a later no-match clears a recorded match only with FALSE_POSITIVE_CLEARED. */
export function screeningClearanceReasonRequired(): ComplianceGateError {
  return gateError(
    "SANCTIONS_CLEARANCE_REASON_REQUIRED",
    "A sanctions or PEP match is recorded for this person. A no-match result clears it only with the reason code FALSE_POSITIVE_CLEARED, recorded after the match.",
  );
}

/** F-04 (D-90): a match recorded as a confirmed hit can never be cleared in the system. */
export function screeningMatchNotClearable(): ComplianceGateError {
  return gateError(
    "SANCTIONS_MATCH_NOT_CLEARABLE",
    "A sanctions or PEP match recorded as a confirmed hit cannot be cleared. Payouts and KYC approval stay blocked for this person.",
  );
}

export function screeningRecordNotAllowed(): ComplianceGateError {
  return gateError(
    "KYC_SCREENING_NOT_ALLOWED",
    "A screening result can only be added to an approved KYC case; record it with the decision otherwise.",
  );
}

export function screeningCoverageIncomplete(): ComplianceGateError {
  return gateError(
    "KYC_SCREENING_COVERAGE_INCOMPLETE",
    "A no-match result must cover both a sanctions list and the PEP list.",
  );
}
