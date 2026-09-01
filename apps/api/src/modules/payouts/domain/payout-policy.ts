import type { ErrorCode } from "@propfirm/contracts/errors";
import { decimalFromString } from "@propfirm/shared/decimal";

export const PAYOUT_STATUSES = [
  "REQUESTED",
  "UNDER_REVIEW",
  "APPROVED",
  "PROCESSING",
  "PAID",
  "REJECTED",
  "CANCELLED",
] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];
export type PayoutAsset = "BTC" | "USDT";

export const NON_SCALING_MINIMUM_PAYOUT = "50.00000000";
export const NON_SCALING_TRADER_SPLIT = "100.00000000";
export const NON_SCALING_FIRM_SPLIT = "0.00000000";
export const NON_SCALING_COOLDOWN = null;

export class PayoutDomainError extends Error {
  override readonly name = "PayoutDomainError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function payoutError(code: string, message: string): PayoutDomainError {
  return new PayoutDomainError(code as ErrorCode, message);
}

function money(value: string): string {
  const amount = decimalFromString(value);
  if (amount.isNegative()) throw payoutError("PAYOUT_AMOUNT_INVALID", "Money cannot be negative");
  return amount.toDecimalPlaces(8).toFixed(8);
}

export interface PayoutDestinationInput {
  readonly asset: PayoutAsset;
  readonly network: string;
  readonly wallet: string;
  readonly confirmWallet: string;
}

export interface ImmutablePayoutDestination {
  readonly asset: PayoutAsset;
  readonly network: string;
  readonly walletNormalized: string;
}

export function normalizeWallet(wallet: string): string {
  const normalized = wallet.trim();
  if (normalized.length < 8 || normalized.length > 256 || !/^[A-Za-z0-9:_-]+$/.test(normalized)) {
    throw payoutError("PAYOUT_DESTINATION_INVALID", "Payout wallet is invalid");
  }
  return normalized;
}

export function confirmPayoutDestination(
  input: PayoutDestinationInput,
): ImmutablePayoutDestination {
  const network = input.network.trim().toUpperCase();
  if (network.length === 0) throw payoutError("PAYOUT_DESTINATION_INVALID", "Network is required");
  const wallet = normalizeWallet(input.wallet);
  if (wallet !== normalizeWallet(input.confirmWallet)) {
    throw payoutError("PAYOUT_DESTINATION_MISMATCH", "Wallet confirmation does not match");
  }
  return Object.freeze({ asset: input.asset, network, walletNormalized: wallet });
}

export interface NonScalingPayoutFacts {
  readonly fundedAccountStatus: string;
  readonly fundedMode: string;
  readonly kycStatus: string;
  readonly settledEligibleProfit: string;
  readonly requestedAmount: string;
  readonly openPositionCount: number;
  readonly pendingOrderCount: number;
  readonly hasActivePayoutForFundedAccount: boolean;
  readonly passwordReentryVerified: boolean;
  readonly originalFundedStartingBalance: string;
  readonly staticDrawdownBaseline: string;
}

export interface NonScalingPayoutEligibility {
  readonly requestedGrossAmount: string;
  readonly eligibleGrossAmount: string;
  readonly traderNetAmount: string;
  readonly firmShare: string;
  readonly splitTraderPct: typeof NON_SCALING_TRADER_SPLIT;
  readonly splitFirmPct: typeof NON_SCALING_FIRM_SPLIT;
  readonly originalFundedStartingBalance: string;
  readonly staticDrawdownBaseline: string;
  readonly cooldown: null;
}

export function assertNonScalingPayoutEligible(
  facts: NonScalingPayoutFacts,
): NonScalingPayoutEligibility {
  if (facts.fundedAccountStatus !== "ACTIVE") {
    throw payoutError("PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE", "Funded account must be ACTIVE");
  }
  if (facts.fundedMode !== "NON_SCALING") {
    throw payoutError("PAYOUT_MODE_INVALID", "This policy applies only to NON_SCALING accounts");
  }
  if (facts.kycStatus !== "APPROVED") {
    throw payoutError("PAYOUT_KYC_REQUIRED", "Approved KYC is required");
  }
  if (facts.openPositionCount !== 0) {
    throw payoutError("PAYOUT_OPEN_POSITIONS", "Open positions block payout submission");
  }
  if (facts.pendingOrderCount !== 0) {
    throw payoutError("PAYOUT_PENDING_ORDERS", "Pending orders block payout submission");
  }
  if (facts.hasActivePayoutForFundedAccount) {
    throw payoutError("PAYOUT_ACTIVE_EXISTS", "This FundedAccount already has an active payout");
  }
  if (!facts.passwordReentryVerified) {
    throw payoutError("PAYOUT_PASSWORD_REENTRY_REQUIRED", "Password re-entry is required");
  }

  const eligible = decimalFromString(money(facts.settledEligibleProfit));
  const requested = decimalFromString(money(facts.requestedAmount));
  const minimum = decimalFromString(NON_SCALING_MINIMUM_PAYOUT);
  if (eligible.lessThan(minimum) || requested.lessThan(minimum)) {
    throw payoutError("PAYOUT_MINIMUM_NOT_MET", "Minimum payout is 50.00000000 USD");
  }
  if (requested.greaterThan(eligible)) {
    throw payoutError("PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE", "Requested payout exceeds eligible profit");
  }

  return Object.freeze({
    requestedGrossAmount: requested.toFixed(8),
    eligibleGrossAmount: eligible.toFixed(8),
    traderNetAmount: requested.toFixed(8),
    firmShare: "0.00000000",
    splitTraderPct: NON_SCALING_TRADER_SPLIT,
    splitFirmPct: NON_SCALING_FIRM_SPLIT,
    originalFundedStartingBalance: money(facts.originalFundedStartingBalance),
    staticDrawdownBaseline: money(facts.staticDrawdownBaseline),
    cooldown: NON_SCALING_COOLDOWN,
  });
}

export function scalingRequestedAmount(lockedCycleQualifyingAmount: string): string {
  const amount = money(lockedCycleQualifyingAmount);
  if (!decimalFromString(amount).isPositive()) {
    throw payoutError("PAYOUT_SCALING_AUTHORITY_INVALID", "Locked scaling-cycle amount is invalid");
  }
  return amount;
}

export function startPayoutReview(status: PayoutStatus): "UNDER_REVIEW" {
  if (status !== "REQUESTED")
    throw payoutError("PAYOUT_STATE_INVALID", "Review requires REQUESTED");
  return "UNDER_REVIEW";
}

export type PayoutFinancialEffect = Readonly<{
  kind: "RECORD_PAYOUT_FORFEITURE";
  amount: string;
}>;

export interface PayoutDecision {
  readonly status: "APPROVED" | "REJECTED" | "CANCELLED";
  readonly decision:
    "APPROVE_EXACT" | "APPROVE_REDUCED" | "REJECT_KEEP" | "REJECT_FORFEIT" | "CANCEL";
  readonly approvedAmount: string | null;
  readonly forfeitedAmount: string;
  readonly profitTreatment: "KEEP" | "FORFEIT" | null;
  readonly effects: readonly PayoutFinancialEffect[];
}

export function approvePayout(
  status: PayoutStatus,
  requestedAmount: string,
  approvedAmount: string,
): PayoutDecision {
  if (status !== "UNDER_REVIEW") {
    throw payoutError("PAYOUT_STATE_INVALID", "Approval requires UNDER_REVIEW");
  }
  const requested = decimalFromString(money(requestedAmount));
  const approved = decimalFromString(money(approvedAmount));
  if (!approved.isPositive() || approved.greaterThan(requested)) {
    throw payoutError("PAYOUT_ADMIN_INCREASE_FORBIDDEN", "Admin cannot increase a payout");
  }
  const forfeited = requested.minus(approved).toFixed(8);
  const reduced = approved.lessThan(requested);
  const effects: readonly PayoutFinancialEffect[] = reduced
    ? [Object.freeze({ kind: "RECORD_PAYOUT_FORFEITURE", amount: forfeited })]
    : [];
  return Object.freeze({
    status: "APPROVED",
    decision: reduced ? "APPROVE_REDUCED" : "APPROVE_EXACT",
    approvedAmount: approved.toFixed(8),
    forfeitedAmount: forfeited,
    profitTreatment: reduced ? "FORFEIT" : null,
    effects: Object.freeze(effects),
  });
}

export function rejectPayout(
  status: PayoutStatus,
  requestedAmount: string,
  treatment: "KEEP" | "FORFEIT",
): PayoutDecision {
  if (status !== "UNDER_REVIEW") {
    throw payoutError("PAYOUT_STATE_INVALID", "Rejection requires UNDER_REVIEW");
  }
  if (treatment !== "KEEP" && treatment !== "FORFEIT") {
    throw payoutError("PAYOUT_PROFIT_TREATMENT_INVALID", "Payout profit treatment is invalid");
  }
  const forfeited = treatment === "FORFEIT" ? money(requestedAmount) : "0.00000000";
  const effects: readonly PayoutFinancialEffect[] =
    treatment === "FORFEIT"
      ? [Object.freeze({ kind: "RECORD_PAYOUT_FORFEITURE", amount: forfeited })]
      : [];
  return Object.freeze({
    status: "REJECTED",
    decision: treatment === "KEEP" ? "REJECT_KEEP" : "REJECT_FORFEIT",
    approvedAmount: null,
    forfeitedAmount: forfeited,
    profitTreatment: treatment,
    effects: Object.freeze(effects),
  });
}

export function cancelPayout(status: PayoutStatus): PayoutDecision {
  if (status !== "REQUESTED" && status !== "UNDER_REVIEW" && status !== "APPROVED") {
    throw payoutError("PAYOUT_STATE_INVALID", `Payout cannot be cancelled from ${status}`);
  }
  return Object.freeze({
    status: "CANCELLED",
    decision: "CANCEL",
    approvedAmount: null,
    forfeitedAmount: "0.00000000",
    profitTreatment: null,
    effects: Object.freeze([]),
  });
}

export function markPayoutProcessing(status: PayoutStatus): "PROCESSING" {
  if (status !== "APPROVED")
    throw payoutError("PAYOUT_STATE_INVALID", "Processing requires APPROVED");
  return "PROCESSING";
}

export function markPayoutPaid(status: PayoutStatus, providerAccepted: boolean): "PAID" {
  if (status !== "PROCESSING" || !providerAccepted) {
    throw payoutError("PAYOUT_PAID_NOT_AUTHORIZED", "PAID requires accepted provider evidence");
  }
  return "PAID";
}
