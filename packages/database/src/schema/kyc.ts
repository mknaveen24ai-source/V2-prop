import type { UserId } from "@propfirm/shared";

export interface KycEntity {
  readonly id: string;
  readonly userId: UserId;
  readonly status: string;
  readonly providerReference?: string | null;
  readonly rejectionReason?: string | null;
  readonly submittedAt?: Date | null;
  readonly verifiedAt?: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
