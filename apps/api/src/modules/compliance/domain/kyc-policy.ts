import type { ErrorCode } from "@propfirm/contracts/errors";

export const PERSISTED_KYC_STATUSES = [
  "REQUIRED",
  "SUBMITTED",
  "UNDER_REVIEW",
  "RESUBMISSION_REQUIRED",
  "APPROVED",
  "REJECTED",
] as const;

export type PersistedKycStatus = (typeof PERSISTED_KYC_STATUSES)[number];
export type KycReadStatus = PersistedKycStatus | "NOT_REQUIRED";
export type KycDocumentKind = "GOVERNMENT_ID" | "SELFIE" | "PROOF_OF_ADDRESS";

export class KycDomainError extends Error {
  override readonly name = "KycDomainError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function kycError(code: string, message: string): KycDomainError {
  return new KycDomainError(code as ErrorCode, message);
}

export function deriveKycStatus(caseStatus: PersistedKycStatus | null): KycReadStatus {
  return caseStatus ?? "NOT_REQUIRED";
}

export function assertKycCaseOwner(caseUserId: string, actorUserId: string): void {
  if (caseUserId !== actorUserId) {
    throw kycError("KYC_CASE_NOT_AVAILABLE", "KYC case is not available to this Trader");
  }
}

export function submitKyc(status: PersistedKycStatus): "SUBMITTED" {
  if (status !== "REQUIRED" && status !== "RESUBMISSION_REQUIRED") {
    throw kycError("KYC_SUBMISSION_NOT_ALLOWED", `KYC evidence cannot be submitted from ${status}`);
  }
  return "SUBMITTED";
}

export function startKycReview(status: PersistedKycStatus): "UNDER_REVIEW" {
  if (status !== "SUBMITTED") {
    throw kycError("KYC_REVIEW_NOT_ALLOWED", `KYC review cannot start from ${status}`);
  }
  return "UNDER_REVIEW";
}

export function approveKyc(status: PersistedKycStatus): "APPROVED" {
  if (status !== "UNDER_REVIEW") {
    throw kycError("KYC_APPROVAL_NOT_ALLOWED", `KYC cannot be approved from ${status}`);
  }
  return "APPROVED";
}

export function rejectKyc(status: PersistedKycStatus): "REJECTED" {
  if (status !== "UNDER_REVIEW") {
    throw kycError("KYC_REJECTION_NOT_ALLOWED", `KYC cannot be rejected from ${status}`);
  }
  return "REJECTED";
}

export function requestKycResubmission(status: PersistedKycStatus): "RESUBMISSION_REQUIRED" {
  if (status !== "UNDER_REVIEW") {
    throw kycError(
      "KYC_RESUBMISSION_NOT_ALLOWED",
      `KYC resubmission cannot be requested from ${status}`,
    );
  }
  return "RESUBMISSION_REQUIRED";
}

export function nextSubmissionNumber(existingNumbers: readonly number[]): number {
  if (existingNumbers.some((number) => !Number.isInteger(number) || number < 1)) {
    throw kycError("KYC_SUBMISSION_HISTORY_INVALID", "KYC submission history is invalid");
  }
  return existingNumbers.length === 0 ? 1 : Math.max(...existingNumbers) + 1;
}

export interface KycSubmissionEvidence {
  readonly firstNameEncrypted: string;
  readonly lastNameEncrypted: string;
  readonly dateOfBirthEncrypted: string;
  readonly residentialAddressEncrypted: string;
  readonly countryCode: string;
  readonly phoneEncrypted: string;
  readonly documentKinds: readonly KycDocumentKind[];
}

export function assertCompleteKycEvidence(evidence: KycSubmissionEvidence): void {
  const protectedFields = [
    evidence.firstNameEncrypted,
    evidence.lastNameEncrypted,
    evidence.dateOfBirthEncrypted,
    evidence.residentialAddressEncrypted,
    evidence.countryCode,
    evidence.phoneEncrypted,
  ];
  if (protectedFields.some((value) => value.trim().length === 0)) {
    throw kycError("KYC_EVIDENCE_INCOMPLETE", "Required KYC evidence is incomplete");
  }
  for (const required of ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"] as const) {
    if (!evidence.documentKinds.includes(required)) {
      throw kycError("KYC_EVIDENCE_INCOMPLETE", `Required KYC document is missing: ${required}`);
    }
  }
}

export interface KycReviewReasons {
  readonly internalReason: string;
  readonly customerSafeReason: string | null;
}

export interface TraderKycReviewResult {
  readonly status: "APPROVED" | "REJECTED" | "RESUBMISSION_REQUIRED";
  readonly customerSafeReason: string | null;
  readonly requiredCorrections: readonly string[];
}

export function validateKycReviewEvidence(
  decision: "APPROVE" | "REJECT" | "REQUEST_RESUBMISSION",
  reasons: KycReviewReasons,
  requiredCorrections: readonly string[] = [],
): Readonly<{ reasons: KycReviewReasons; requiredCorrections: readonly string[] }> {
  if (decision !== "APPROVE" && decision !== "REJECT" && decision !== "REQUEST_RESUBMISSION") {
    throw kycError("KYC_DECISION_INVALID", "KYC review decision is invalid");
  }
  const internalReason = reasons.internalReason.trim();
  const customerSafeReason = reasons.customerSafeReason?.trim() ?? null;
  if (internalReason.length === 0) {
    throw kycError("KYC_INTERNAL_REASON_REQUIRED", "Internal KYC review reason is required");
  }
  if (decision !== "APPROVE" && (customerSafeReason === null || customerSafeReason.length === 0)) {
    throw kycError(
      "KYC_CUSTOMER_SAFE_REASON_REQUIRED",
      "Customer-safe KYC review reason is required",
    );
  }
  const corrections = requiredCorrections.map((correction) => correction.trim());
  if (
    decision === "REQUEST_RESUBMISSION" &&
    (corrections.length === 0 || corrections.some((correction) => correction.length === 0))
  ) {
    throw kycError(
      "KYC_REQUIRED_CORRECTIONS_REQUIRED",
      "KYC resubmission requires customer correction instructions",
    );
  }
  if (decision !== "REQUEST_RESUBMISSION" && corrections.length > 0) {
    throw kycError(
      "KYC_REQUIRED_CORRECTIONS_NOT_ALLOWED",
      "KYC corrections apply only to resubmission requests",
    );
  }
  return Object.freeze({
    reasons: Object.freeze({ internalReason, customerSafeReason }),
    requiredCorrections: Object.freeze(corrections),
  });
}

export function traderReviewResult(
  status: TraderKycReviewResult["status"],
  reasons: KycReviewReasons,
  requiredCorrections: readonly string[] = [],
): TraderKycReviewResult {
  return Object.freeze({
    status,
    customerSafeReason: reasons.customerSafeReason,
    requiredCorrections: Object.freeze([...requiredCorrections]),
  });
}

export interface KycStorageProvider {
  createPrivateUpload(input: {
    readonly userId: string;
    readonly kycCaseId: string;
    readonly contentType: string;
    readonly sizeBytes: bigint;
  }): Promise<Readonly<{ storageObjectRef: string; expiresAt: Date }>>;
  createAuthorizedRead(input: {
    readonly storageObjectRef: string;
    readonly reviewerAdminId: string;
  }): Promise<Readonly<{ url: string; expiresAt: Date }>>;
}

export interface DuplicateIdentitySignal {
  readonly kind: "POSSIBLE_DUPLICATE_IDENTITY";
  readonly correlationReference: string;
  readonly automaticDecision: false;
}

export function duplicateIdentitySignal(correlationReference: string): DuplicateIdentitySignal {
  if (correlationReference.trim().length === 0) {
    throw kycError("KYC_CORRELATION_REFERENCE_REQUIRED", "Correlation reference is required");
  }
  return Object.freeze({
    kind: "POSSIBLE_DUPLICATE_IDENTITY",
    correlationReference,
    automaticDecision: false,
  });
}
