import {
  approveKyc,
  assertCompleteKycEvidence,
  assertKycCaseOwner,
  nextSubmissionNumber,
  rejectKyc,
  requestKycResubmission,
  startKycReview,
  submitKyc,
  traderReviewResult,
  validateKycReviewEvidence,
  type KycReviewReasons,
  type KycSubmissionEvidence,
  type PersistedKycStatus,
  type TraderKycReviewResult,
} from "../domain/index.js";

export interface KycCaseSnapshot {
  readonly id: string;
  readonly userId: string;
  readonly status: PersistedKycStatus;
  readonly submissionNumbers: readonly number[];
}

export interface KycApplicationPort {
  loadCase(caseId: string): Promise<KycCaseSnapshot | null>;
  appendSubmission(input: {
    readonly caseId: string;
    readonly submissionNumber: number;
    readonly evidence: KycSubmissionEvidence;
    readonly resultingStatus: "SUBMITTED";
  }): Promise<void>;
  transition(input: {
    readonly caseId: string;
    readonly expectedStatus: PersistedKycStatus;
    readonly resultingStatus: PersistedKycStatus;
    readonly adminId: string;
    readonly reasons?: KycReviewReasons;
    readonly requiredCorrections?: readonly string[];
  }): Promise<void>;
  recordDecisionAtomically(input: {
    readonly caseId: string;
    readonly expectedStatus: PersistedKycStatus;
    readonly resultingStatus: "APPROVED" | "REJECTED" | "RESUBMISSION_REQUIRED";
    readonly adminId: string;
    readonly decision: ReviewAction;
    readonly reasons: KycReviewReasons;
    readonly requiredCorrections: readonly string[];
    readonly decidedAt: Date;
  }): Promise<void>;
}

async function requiredCase(port: KycApplicationPort, caseId: string): Promise<KycCaseSnapshot> {
  const kycCase = await port.loadCase(caseId);
  if (kycCase === null) throw new Error("KYC_CASE_NOT_FOUND");
  return kycCase;
}

export class SubmitKycUseCase {
  constructor(private readonly port: KycApplicationPort) {}

  async execute(input: {
    readonly caseId: string;
    readonly traderUserId: string;
    readonly evidence: KycSubmissionEvidence;
  }): Promise<Readonly<{ submissionNumber: number; status: "SUBMITTED" }>> {
    const kycCase = await requiredCase(this.port, input.caseId);
    assertKycCaseOwner(kycCase.userId, input.traderUserId);
    assertCompleteKycEvidence(input.evidence);
    const status = submitKyc(kycCase.status);
    const submissionNumber = nextSubmissionNumber(kycCase.submissionNumbers);
    await this.port.appendSubmission({
      caseId: kycCase.id,
      submissionNumber,
      evidence: input.evidence,
      resultingStatus: status,
    });
    return Object.freeze({ submissionNumber, status });
  }
}

export class StartKycReviewUseCase {
  constructor(private readonly port: KycApplicationPort) {}

  async execute(caseId: string, adminId: string): Promise<void> {
    const kycCase = await requiredCase(this.port, caseId);
    await this.port.transition({
      caseId,
      expectedStatus: kycCase.status,
      resultingStatus: startKycReview(kycCase.status),
      adminId,
    });
  }
}

type ReviewAction = "APPROVE" | "REJECT" | "REQUEST_RESUBMISSION";

export class DecideKycUseCase {
  constructor(private readonly port: KycApplicationPort) {}

  async execute(input: {
    readonly caseId: string;
    readonly adminId: string;
    readonly action: ReviewAction;
    readonly reasons: KycReviewReasons;
    readonly requiredCorrections?: readonly string[];
  }): Promise<TraderKycReviewResult> {
    const adminId = input.adminId.trim();
    if (adminId.length === 0) throw new Error("KYC_ADMIN_REQUIRED");
    const review = validateKycReviewEvidence(
      input.action,
      input.reasons,
      input.requiredCorrections,
    );
    const kycCase = await requiredCase(this.port, input.caseId);
    let resultingStatus: "APPROVED" | "REJECTED" | "RESUBMISSION_REQUIRED";
    switch (input.action) {
      case "APPROVE":
        resultingStatus = approveKyc(kycCase.status);
        break;
      case "REJECT":
        resultingStatus = rejectKyc(kycCase.status);
        break;
      case "REQUEST_RESUBMISSION":
        resultingStatus = requestKycResubmission(kycCase.status);
        break;
      default:
        throw new Error("KYC_DECISION_INVALID");
    }
    const traderResult = traderReviewResult(
      resultingStatus,
      review.reasons,
      review.requiredCorrections,
    );
    await this.port.recordDecisionAtomically({
      caseId: input.caseId,
      expectedStatus: kycCase.status,
      resultingStatus,
      adminId,
      decision: input.action,
      reasons: review.reasons,
      requiredCorrections: review.requiredCorrections,
      decidedAt: new Date(),
    });
    return traderResult;
  }
}
