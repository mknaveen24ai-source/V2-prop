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
export const UNIVERSAL_PAYOUT_MINIMUM_PERCENT = "2.00000000";
export const UNIVERSAL_PAYOUT_CYCLE_DAYS = 7;
export const UNIVERSAL_TRADER_SPLITS = [
  "60.00000000",
  "70.00000000",
  "80.00000000",
  "90.00000000",
  "100.00000000",
] as const;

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

export interface UniversalPayoutFacts {
  readonly fundedAccountStatus: string;
  readonly fundedMode: string;
  readonly kycStatus: string;
  readonly currentBalance: string;
  readonly startingBalance: string;
  readonly originalFundedSize: string;
  readonly requestedAmount: string;
  readonly openPositionCount: number;
  readonly pendingOrderCount: number;
  readonly hasActivePayoutForFundedAccount: boolean;
  readonly passwordReentryVerified: boolean;
  readonly activatedAt: Date;
  readonly paidPayoutCount: number;
  readonly now: Date;
}

export interface UniversalPayoutEligibility {
  readonly requestedGrossAmount: string;
  readonly eligibleGrossAmount: string;
  readonly minimumGrossAmount: string;
  readonly traderNetAmount: string;
  readonly firmShare: string;
  readonly splitTraderPct: string;
  readonly splitFirmPct: string;
  readonly paidPayoutCountBefore: number;
  readonly payoutNumber: number;
  readonly cycleStartedAt: string;
  readonly eligibleAt: string;
}

export function universalTraderSplit(paidPayoutCount: number): string {
  if (!Number.isSafeInteger(paidPayoutCount) || paidPayoutCount < 0) {
    throw payoutError("PAYOUT_TIER_INVALID", "Paid payout count is invalid");
  }
  return (
    UNIVERSAL_TRADER_SPLITS[Math.min(paidPayoutCount, UNIVERSAL_TRADER_SPLITS.length - 1)] ??
    "100.00000000"
  );
}

export function universalMinimumGrossPayout(originalFundedSize: string): string {
  const original = decimalFromString(originalFundedSize);
  if (!original.greaterThan(0)) {
    throw payoutError("PAYOUT_AMOUNT_INVALID", "Original funded size must be positive");
  }
  return original.times(UNIVERSAL_PAYOUT_MINIMUM_PERCENT).div(100).toFixed(8);
}

export function universalPayoutAvailability(input: {
  readonly currentBalance: string;
  readonly startingBalance: string;
  readonly originalFundedSize: string;
  readonly activatedAt: Date;
  readonly paidPayoutCount: number;
  readonly now: Date;
}) {
  const currentBalance = decimalFromString(money(input.currentBalance));
  const startingBalance = decimalFromString(money(input.startingBalance));
  const eligibleProfit = currentBalance.minus(startingBalance);
  const minimumGrossAmount = universalMinimumGrossPayout(input.originalFundedSize);
  if (!Number.isSafeInteger(input.paidPayoutCount) || input.paidPayoutCount < 0) {
    throw payoutError("PAYOUT_TIER_INVALID", "Paid payout count is invalid");
  }
  const cycleStartedAt = new Date(
    input.activatedAt.getTime() +
      input.paidPayoutCount * UNIVERSAL_PAYOUT_CYCLE_DAYS * 24 * 60 * 60_000,
  );
  const eligibleAt = new Date(
    cycleStartedAt.getTime() + UNIVERSAL_PAYOUT_CYCLE_DAYS * 24 * 60 * 60_000,
  );
  return Object.freeze({
    minimumGrossAmount,
    minimumMet: eligibleProfit.greaterThanOrEqualTo(minimumGrossAmount),
    eligibleGrossAmount: eligibleProfit.isPositive()
      ? eligibleProfit.toDecimalPlaces(8).toFixed(8)
      : "0.00000000",
    cycleStartedAt: cycleStartedAt.toISOString(),
    eligibleAt: eligibleAt.toISOString(),
    cycleOpen: input.now.getTime() >= eligibleAt.getTime(),
  });
}

export function assertUniversalPayoutEligible(
  facts: UniversalPayoutFacts,
): UniversalPayoutEligibility {
  if (facts.fundedAccountStatus !== "ACTIVE") {
    throw payoutError("PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE", "Funded account must be ACTIVE");
  }
  if (facts.fundedMode !== "UNIVERSAL") {
    throw payoutError("PAYOUT_MODE_INVALID", "This policy applies only to Universal accounts");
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
  const availability = universalPayoutAvailability(facts);
  if (!availability.cycleOpen) {
    throw payoutError("PAYOUT_CYCLE_NOT_OPEN", "The rolling seven-day payout cycle is not open");
  }
  const requested = decimalFromString(money(facts.requestedAmount));
  const eligible = decimalFromString(availability.eligibleGrossAmount);
  const minimum = decimalFromString(availability.minimumGrossAmount);
  if (requested.lessThan(minimum) || eligible.lessThan(minimum)) {
    throw payoutError(
      "PAYOUT_MINIMUM_NOT_MET",
      `Minimum gross payout is ${availability.minimumGrossAmount} USD`,
    );
  }
  if (requested.greaterThan(eligible)) {
    throw payoutError("PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE", "Requested payout exceeds eligible profit");
  }
  const splitTraderPct = universalTraderSplit(facts.paidPayoutCount);
  const traderNet = requested.mul(decimalFromString(splitTraderPct)).div(100).toDecimalPlaces(8);
  const firmShare = requested.minus(traderNet);
  return Object.freeze({
    requestedGrossAmount: requested.toFixed(8),
    eligibleGrossAmount: eligible.toFixed(8),
    minimumGrossAmount: availability.minimumGrossAmount,
    traderNetAmount: traderNet.toDecimalPlaces(8).toFixed(8),
    firmShare: firmShare.toDecimalPlaces(8).toFixed(8),
    splitTraderPct,
    splitFirmPct: decimalFromString("100").minus(splitTraderPct).toFixed(8),
    paidPayoutCountBefore: facts.paidPayoutCount,
    payoutNumber: facts.paidPayoutCount + 1,
    cycleStartedAt: availability.cycleStartedAt,
    eligibleAt: availability.eligibleAt,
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

export const ROLLING_PAYOUT_BALANCE_PERCENT = "102.00000000";
export const ROLLING_FULL_SETTLEMENT_COUNT = 5;
export const ROLLING_PAYOUT_POLICY = "UNIVERSAL_ROLLING_DAILY";
export const ROLLING_REQUEST_POLICY_VERSION = "payout-rolling/request/v1";
export const ROLLING_APPROVAL_POLICY_VERSION = "payout-rolling/approval/v1";
export type RollingSettlementMode = "FULL" | "PARTIAL";
export interface RollingPayoutFacts {
  fundedAccountStatus: string;
  fundedMode: string;
  kycStatus: string;
  balance: string;
  originalFundedSize: string;
  requestedAmount: string;
  openPositionCount: number;
  undrainableOrderCount: number;
  hasActivePayoutForFundedAccount: boolean;
  passwordReentryVerified: boolean;
  paidPayoutCount: number;
}
export interface RollingPayoutEligibility {
  requestedGrossAmount: string;
  eligibleGrossAmount: string;
  minimumGrossAmount: string;
  balanceThreshold: string;
  traderNetAmount: string;
  firmShare: string;
  splitTraderPct: string;
  splitFirmPct: string;
  paidPayoutCountBefore: number;
  payoutNumber: number;
  settlementMode: RollingSettlementMode;
  remainingBalance: string;
  originalPrincipal: string;
}
export function rollingPayoutAvailability(input: {
  balance: string;
  originalFundedSize: string;
  paidPayoutCount: number;
}) {
  const nextTraderSplitPct = universalTraderSplit(input.paidPayoutCount);
  const principal = decimalFromString(input.originalFundedSize);
  const minimumGrossAmount = universalMinimumGrossPayout(input.originalFundedSize);
  const balance = decimalFromString(money(input.balance));
  const profit = balance.minus(principal);
  const threshold = principal.times(ROLLING_PAYOUT_BALANCE_PERCENT).div(100);
  const requiresFullAmount = input.paidPayoutCount < ROLLING_FULL_SETTLEMENT_COUNT;
  return Object.freeze({
    balanceThreshold: threshold.toFixed(8),
    minimumGrossAmount,
    eligibleGrossAmount: profit.isPositive() ? profit.toFixed(8) : "0.00000000",
    balanceEligible: balance.greaterThanOrEqualTo(threshold) && profit.isPositive(),
    requiresFullAmount,
    settlementMode: requiresFullAmount ? ("FULL" as const) : ("PARTIAL" as const),
    nextTraderSplitPct,
  });
}
export function assertRollingPayoutEligible(f: RollingPayoutFacts): RollingPayoutEligibility {
  const guards: readonly [boolean, string][] = [
    [f.fundedAccountStatus !== "ACTIVE", "PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE"],
    [f.fundedMode !== "UNIVERSAL", "PAYOUT_MODE_INVALID"],
    [f.kycStatus !== "APPROVED", "PAYOUT_KYC_REQUIRED"],
    [f.openPositionCount !== 0, "PAYOUT_OPEN_POSITIONS"],
    [f.undrainableOrderCount !== 0, "PAYOUT_ORDERS_DRAINING"],
    [f.hasActivePayoutForFundedAccount, "PAYOUT_ACTIVE_EXISTS"],
    [!f.passwordReentryVerified, "PAYOUT_PASSWORD_REENTRY_REQUIRED"],
  ];
  for (const [blocked, code] of guards) if (blocked) throw payoutError(code, code);
  const available = rollingPayoutAvailability(f);
  if (!available.balanceEligible)
    throw payoutError(
      "PAYOUT_BALANCE_BELOW_ELIGIBILITY",
      "Balance is below rolling payout eligibility",
    );
  const requested = decimalFromString(money(f.requestedAmount));
  const eligible = decimalFromString(available.eligibleGrossAmount);
  if (available.requiresFullAmount && !requested.equals(eligible))
    throw payoutError(
      "PAYOUT_FULL_AMOUNT_REQUIRED",
      "The first five payouts require all eligible profit",
    );
  if (!available.requiresFullAmount && requested.lessThan(available.minimumGrossAmount))
    throw payoutError("PAYOUT_MINIMUM_NOT_MET", "The gross minimum is two percent of principal");
  if (requested.greaterThan(eligible))
    throw payoutError("PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE", "Requested amount exceeds eligible profit");
  const remaining = decimalFromString(f.balance).minus(requested);
  if (remaining.lessThan(f.originalFundedSize))
    throw payoutError("PAYOUT_PRINCIPAL_PROTECTED", "Original principal is protected");
  const net = requested.times(available.nextTraderSplitPct).div(100).toDecimalPlaces(8);
  return Object.freeze({
    requestedGrossAmount: requested.toFixed(8),
    eligibleGrossAmount: available.eligibleGrossAmount,
    minimumGrossAmount: available.minimumGrossAmount,
    balanceThreshold: available.balanceThreshold,
    traderNetAmount: net.toFixed(8),
    firmShare: requested.minus(net).toFixed(8),
    splitTraderPct: available.nextTraderSplitPct,
    splitFirmPct: decimalFromString("100").minus(available.nextTraderSplitPct).toFixed(8),
    paidPayoutCountBefore: f.paidPayoutCount,
    payoutNumber: f.paidPayoutCount + 1,
    settlementMode: requested.equals(eligible) ? "FULL" : "PARTIAL",
    remainingBalance: remaining.toFixed(8),
    originalPrincipal: money(f.originalFundedSize),
  });
}
