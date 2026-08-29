import type { UserId } from "@propfirm/shared";

export interface KycVerificationSession {
  readonly sessionId: string;
  readonly verificationUrl: string;
}

export interface IKycProvider {
  readonly providerName: string;
  createVerificationSession(
    userId: UserId,
    userEmail: string,
  ): Promise<KycVerificationSession>;
  getVerificationStatus(
    sessionId: string,
  ): Promise<"PENDING" | "APPROVED" | "REJECTED">;
}
