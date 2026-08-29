import type { UserId, ISODateString } from "@propfirm/shared";

export type KycStatus = "NOT_SUBMITTED" | "PENDING" | "APPROVED" | "REJECTED";

export interface KycVerificationDto {
  readonly id: string;
  readonly userId: UserId;
  readonly status: KycStatus;
  readonly providerReference?: string;
  readonly rejectionReason?: string;
  readonly submittedAt?: ISODateString;
  readonly verifiedAt?: ISODateString;
}
