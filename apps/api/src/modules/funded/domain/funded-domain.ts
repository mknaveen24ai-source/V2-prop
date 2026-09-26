import type { ErrorCode } from "@propfirm/contracts/errors";

export const FUNDED_MODES = ["NON_SCALING", "SCALING", "UNIVERSAL"] as const;
export type FundedMode = (typeof FUNDED_MODES)[number];

export const FUNDED_ACCOUNT_STATUSES = [
  "PENDING_MODE_SELECTION",
  "PENDING_ACTIVATION",
  "FUNDED_ACTIVATION_PENDING",
  "ACTIVE",
  "PAYOUT_LOCKED",
  "SCALING_REVIEW",
  "HELD",
  "FAILED",
  "RESET_PENDING",
  "CLOSED",
] as const;
export type FundedAccountStatus = (typeof FUNDED_ACCOUNT_STATUSES)[number];

export const FUNDED_INSTANCE_STATUSES = ["ACTIVE", "FAILED", "CLOSED", "ARCHIVED"] as const;
export type FundedInstanceStatus = (typeof FUNDED_INSTANCE_STATUSES)[number];

export const FUNDED_DISPLAY_NUMBER_NAMESPACE = "FUNDED";

export class FundedDomainError extends Error {
  override readonly name = "FundedDomainError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function fundedError(code: string, message: string): FundedDomainError {
  return new FundedDomainError(code as ErrorCode, message);
}

export function formatFundedPublicAccountId(publicNumber: bigint): string {
  if (publicNumber <= 0n) {
    throw fundedError("FUNDED_PUBLIC_NUMBER_INVALID", "Funded public number must be positive");
  }

  return `F${publicNumber.toString().padStart(7, "0")}`;
}

export function assertFundedModeSelection(
  status: string,
  currentMode: FundedMode | null,
  selectedMode: FundedMode,
): "SELECT" | "REPLAY" {
  if (currentMode !== null) {
    if (currentMode === selectedMode) return "REPLAY";
    throw fundedError(
      "FUNDED_MODE_IMMUTABLE",
      `Funded mode cannot change from ${currentMode} to ${selectedMode}`,
    );
  }
  if (status !== "PENDING_MODE_SELECTION") {
    throw fundedError(
      "FUNDED_MODE_SELECTION_NOT_ALLOWED",
      `Funded mode cannot be selected while the account is ${status}`,
    );
  }

  return "SELECT";
}

export function assertInitialActivation(status: string, mode: FundedMode | null): FundedMode {
  if (mode === null) {
    throw fundedError("FUNDED_MODE_REQUIRED", "Funded activation requires a selected mode");
  }
  if (status !== "PENDING_ACTIVATION") {
    throw fundedError(
      "FUNDED_ACTIVATION_NOT_ALLOWED",
      `Funded account in ${status} cannot be initially activated`,
    );
  }
  return mode;
}

export function assertFundedFailureTransition(status: string): void {
  if (status !== "ACTIVE" && status !== "SCALING_REVIEW" && status !== "HELD") {
    throw fundedError(
      "FUNDED_FAILURE_NOT_ALLOWED",
      `Funded account in ${status} cannot be finalized as FAILED`,
    );
  }
}
