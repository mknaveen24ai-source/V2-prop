import type { UserId, ChallengeId } from "@propfirm/shared";

export interface CertificateEntity {
  readonly id: string;
  readonly userId: UserId;
  readonly challengeId: ChallengeId;
  readonly certificateNumber: string;
  readonly type: string;
  readonly fileUrl: string;
  readonly issuedAt: Date;
}
