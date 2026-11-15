import { Decimal } from "decimal.js";
import { symbolSpecification } from "../trading/symbol-specification.js";

export const COMPETITION_STATUSES = [
  "DRAFT",
  "REGISTRATION_OPEN",
  "WAITING_FOR_START",
  "ACTIVE",
  "ENDED",
  "FINALIZING",
  "COMPLETED",
  "CANCELLED",
] as const;

export const COMPETITION_PARTICIPANT_TYPES = ["REAL", "TEST", "DEMO", "SIMULATION"] as const;
export const COMPETITION_ENTRY_STATUSES = [
  "REGISTERED",
  "ACTIVE",
  "ENDED",
  "DISQUALIFIED",
  "WITHDRAWN",
] as const;
export const COMPETITION_START_MODES = ["FIXED_SCHEDULE", "PARTICIPANT_THRESHOLD"] as const;
export const COMPETITION_RANKING_METHODS = ["PROFIT_PERCENT", "NET_PNL"] as const;
export const COMPETITION_SCORE_BASES = ["EQUITY", "SETTLED_BALANCE"] as const;
export const COMPETITION_TIE_BREAKERS = [
  "LOWER_MAX_DRAWDOWN",
  "EARLIER_SCORE_REACHED",
  "EARLIER_REGISTRATION",
  "ENTRY_PUBLIC_ID",
] as const;
export const COMPETITION_REWARD_TYPES = ["CASH", "FREE_CHALLENGE", "CERTIFICATE", "BADGE"] as const;

export type CompetitionStatus = (typeof COMPETITION_STATUSES)[number];
export type CompetitionParticipantType = (typeof COMPETITION_PARTICIPANT_TYPES)[number];
export type CompetitionEntryStatus = (typeof COMPETITION_ENTRY_STATUSES)[number];
export type CompetitionStartMode = (typeof COMPETITION_START_MODES)[number];
export type CompetitionRankingMethod = (typeof COMPETITION_RANKING_METHODS)[number];
export type CompetitionScoreBasis = (typeof COMPETITION_SCORE_BASES)[number];
export type CompetitionTieBreaker = (typeof COMPETITION_TIE_BREAKERS)[number];
export type CompetitionRewardType = (typeof COMPETITION_REWARD_TYPES)[number];

export interface CompetitionRankingRule {
  readonly method: CompetitionRankingMethod;
  readonly version: 1;
  readonly liveBasis: CompetitionScoreBasis;
  readonly finalBasis: "SETTLED_BALANCE";
  readonly tieBreakers: readonly CompetitionTieBreaker[];
}

export interface CompetitionRiskRule {
  readonly maxDailyLossPercent: string | null;
  readonly maxDrawdownPercent: string | null;
  readonly dailyReference: "BROKER_DAY_START_BALANCE";
  readonly maximumDrawdownReference: "STARTING_BALANCE";
  readonly consequence: "DISQUALIFY";
}

export interface CompetitionRuleSnapshot {
  readonly schema: "PROP_VENTURAS_COMPETITION_RULES";
  readonly version: number;
  readonly startingBalance: string;
  readonly currency: "USD";
  readonly leverageByAssetClass: Readonly<Record<string, string>>;
  readonly allowedSymbols: readonly string[];
  readonly maxOpenPositions: number;
  readonly maxLotSize: string;
  readonly hedgingAllowed: boolean;
  readonly ranking: CompetitionRankingRule;
  readonly risk: CompetitionRiskRule;
  readonly endPolicy: Readonly<{
    positionHandling: "FORCE_CLOSE";
    stalePricePolicy: "HOLD_FINALIZATION";
  }>;
}

export interface CompetitionRankInput {
  readonly entryId: string;
  readonly publicEntryId: string;
  readonly participantType: CompetitionParticipantType;
  readonly status: CompetitionEntryStatus;
  readonly startingBalance: string;
  readonly balance: string;
  readonly equity: string;
  readonly maximumDrawdownPercent: string;
  readonly scoreReachedAt: Date | null;
  readonly registeredAt: Date;
}

export interface CompetitionRankedEntry {
  readonly entryId: string;
  readonly score: string;
  readonly netPnl: string;
  readonly profitPercent: string;
  readonly rank: number | null;
  readonly prizeRank: number | null;
  readonly prizeEligible: boolean;
}

export interface CompetitionRiskInput {
  readonly startingBalance: string;
  readonly brokerDayStartBalance: string;
  readonly equity: string;
  readonly rule: CompetitionRiskRule;
}

export interface CompetitionRiskDecision {
  readonly breached: boolean;
  readonly breachCode: "DAILY_LOSS" | "MAXIMUM_DRAWDOWN" | null;
  readonly dailyLossPercent: string;
  readonly maximumDrawdownPercent: string;
}

export class CompetitionDomainError extends Error {
  override readonly name = "CompetitionDomainError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const TRANSITIONS: Readonly<Record<CompetitionStatus, readonly CompetitionStatus[]>> =
  Object.freeze({
    DRAFT: ["REGISTRATION_OPEN", "CANCELLED"],
    REGISTRATION_OPEN: ["WAITING_FOR_START", "ACTIVE", "CANCELLED"],
    WAITING_FOR_START: ["ACTIVE", "CANCELLED"],
    ACTIVE: ["ENDED", "CANCELLED"],
    ENDED: ["FINALIZING"],
    FINALIZING: ["COMPLETED"],
    COMPLETED: [],
    CANCELLED: [],
  });

function exact(value: string, field: string): Decimal {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) {
    throw new CompetitionDomainError(
      "INVALID_DECIMAL",
      `${field} must be a canonical decimal string`,
    );
  }
  const parsed = new Decimal(value);
  if (!parsed.isFinite()) {
    throw new CompetitionDomainError("INVALID_DECIMAL", `${field} must be finite`);
  }
  return parsed;
}

function normalized(value: Decimal): string {
  const result = value.toFixed();
  return result === "-0" ? "0" : result;
}

/** Exact integer value of `value * 10^scale`; `scale` must be at least its decimal places. */
function scaledInteger(value: Decimal, scale: number): bigint {
  return BigInt(value.toFixed(scale).replace(".", ""));
}

/**
 * Exact inclusive breach test for `max(0, (reference - equity) / reference * 100) >= threshold`.
 * decimal.js rounds every division and multiplication result to its configured precision, so the
 * decision is made with integers instead: all three values are scaled by 10^s (s = the largest
 * number of decimal places among them), and for reference > 0 the inequality
 * (R - E) * 100 >= T * R is equivalent to (r - e) * 100 * 10^s >= t * r. BigInt has no precision
 * limit, so no digit is ever dropped. `reference` must be positive.
 */
function lossReachesThreshold(reference: Decimal, equity: Decimal, threshold: Decimal): boolean {
  if (threshold.lte(0)) return true;
  const scale = Math.max(
    reference.decimalPlaces(),
    equity.decimalPlaces(),
    threshold.decimalPlaces(),
  );
  const r = scaledInteger(reference, scale);
  const e = scaledInteger(equity, scale);
  const t = scaledInteger(threshold, scale);
  return (r - e) * 100n * 10n ** BigInt(scale) >= t * r;
}

function requirePercent(value: string | null, field: string): void {
  if (value === null) return;
  const parsed = exact(value, field);
  if (parsed.lte(0) || parsed.gt(100)) {
    throw new CompetitionDomainError(
      "INVALID_RISK_RULE",
      `${field} must be greater than 0 and at most 100`,
    );
  }
}

export function assertCompetitionTransition(from: CompetitionStatus, to: CompetitionStatus): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw new CompetitionDomainError(
      "INVALID_COMPETITION_TRANSITION",
      `Competition cannot transition from ${from} to ${to}`,
    );
  }
}

export function competitionConfigurationLocked(status: CompetitionStatus): boolean {
  return ["ACTIVE", "ENDED", "FINALIZING", "COMPLETED", "CANCELLED"].includes(status);
}

export function assertCompetitionRuleSnapshot(
  value: CompetitionRuleSnapshot,
): CompetitionRuleSnapshot {
  if (
    value.schema !== "PROP_VENTURAS_COMPETITION_RULES" ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1
  ) {
    throw new CompetitionDomainError(
      "INVALID_RULE_SNAPSHOT",
      "Competition rule schema or version is invalid",
    );
  }
  if (value.currency !== "USD" || exact(value.startingBalance, "startingBalance").lte(0)) {
    throw new CompetitionDomainError(
      "INVALID_RULE_SNAPSHOT",
      "Starting balance must be positive USD",
    );
  }
  if (
    value.allowedSymbols.length === 0 ||
    new Set(value.allowedSymbols).size !== value.allowedSymbols.length
  ) {
    throw new CompetitionDomainError(
      "INVALID_RULE_SNAPSHOT",
      "Allowed symbols must be non-empty and unique",
    );
  }
  try {
    for (const symbol of value.allowedSymbols) symbolSpecification(symbol);
  } catch {
    throw new CompetitionDomainError(
      "INVALID_RULE_SNAPSHOT",
      "Allowed symbols must be enabled canonical launch symbols",
    );
  }
  if (!Number.isSafeInteger(value.maxOpenPositions) || value.maxOpenPositions < 1) {
    throw new CompetitionDomainError(
      "INVALID_RULE_SNAPSHOT",
      "Maximum open positions must be a positive integer",
    );
  }
  if (exact(value.maxLotSize, "maxLotSize").lte(0)) {
    throw new CompetitionDomainError("INVALID_RULE_SNAPSHOT", "Maximum lot size must be positive");
  }
  const leverages = Object.entries(value.leverageByAssetClass);
  const assetClasses = new Set(["FOREX", "METAL", "INDEX"]);
  if (
    leverages.length !== assetClasses.size ||
    leverages.some(
      ([assetClass, leverage]) =>
        !assetClasses.has(assetClass) || exact(leverage, "leverage").lte(0),
    ) ||
    [...assetClasses].some((assetClass) => value.leverageByAssetClass[assetClass] === undefined)
  ) {
    throw new CompetitionDomainError(
      "INVALID_RULE_SNAPSHOT",
      "Forex, Metal, and Index leverage must each be configured with a positive value",
    );
  }
  if (!COMPETITION_RANKING_METHODS.includes(value.ranking.method)) {
    throw new CompetitionDomainError(
      "UNSUPPORTED_RANKING_METHOD",
      "Ranking method is not implemented",
    );
  }
  if (value.ranking.version !== 1 || value.ranking.finalBasis !== "SETTLED_BALANCE") {
    throw new CompetitionDomainError(
      "INVALID_RANKING_RULE",
      "Ranking version or final basis is invalid",
    );
  }
  if (
    value.ranking.tieBreakers.length === 0 ||
    value.ranking.tieBreakers.at(-1) !== "ENTRY_PUBLIC_ID" ||
    new Set(value.ranking.tieBreakers).size !== value.ranking.tieBreakers.length
  ) {
    throw new CompetitionDomainError(
      "INVALID_TIE_BREAKERS",
      "Tie-breakers must be unique and terminate with ENTRY_PUBLIC_ID",
    );
  }
  requirePercent(value.risk.maxDailyLossPercent, "maxDailyLossPercent");
  requirePercent(value.risk.maxDrawdownPercent, "maxDrawdownPercent");
  if (
    value.risk.dailyReference !== "BROKER_DAY_START_BALANCE" ||
    value.risk.maximumDrawdownReference !== "STARTING_BALANCE" ||
    value.risk.consequence !== "DISQUALIFY"
  ) {
    throw new CompetitionDomainError("INVALID_RISK_RULE", "Competition breaches must disqualify");
  }
  if (
    value.endPolicy.positionHandling !== "FORCE_CLOSE" ||
    value.endPolicy.stalePricePolicy !== "HOLD_FINALIZATION"
  ) {
    throw new CompetitionDomainError("INVALID_END_POLICY", "Competition end policy is unsupported");
  }
  return value;
}

function scoreFor(
  input: CompetitionRankInput,
  rule: CompetitionRankingRule,
  final: boolean,
): Readonly<{ score: Decimal; netPnl: Decimal; profitPercent: Decimal }> {
  const starting = exact(input.startingBalance, "startingBalance");
  if (starting.lte(0))
    throw new CompetitionDomainError("INVALID_RANK_INPUT", "Starting balance must be positive");
  const basis =
    final || rule.liveBasis === "SETTLED_BALANCE"
      ? exact(input.balance, "balance")
      : exact(input.equity, "equity");
  const netPnl = basis.minus(starting);
  const profitPercent = netPnl.div(starting).mul(100);
  return Object.freeze({
    score: rule.method === "PROFIT_PERCENT" ? profitPercent : netPnl,
    netPnl,
    profitPercent,
  });
}

function tieCompare(
  left: CompetitionRankInput,
  right: CompetitionRankInput,
  tieBreakers: readonly CompetitionTieBreaker[],
): number {
  for (const tieBreaker of tieBreakers) {
    if (tieBreaker === "LOWER_MAX_DRAWDOWN") {
      const compared = exact(left.maximumDrawdownPercent, "maximumDrawdownPercent").cmp(
        exact(right.maximumDrawdownPercent, "maximumDrawdownPercent"),
      );
      if (compared !== 0) return compared;
    } else if (tieBreaker === "EARLIER_SCORE_REACHED") {
      const leftTime = left.scoreReachedAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const rightTime = right.scoreReachedAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      if (leftTime !== rightTime) return leftTime - rightTime;
    } else if (tieBreaker === "EARLIER_REGISTRATION") {
      const compared = left.registeredAt.getTime() - right.registeredAt.getTime();
      if (compared !== 0) return compared;
    } else {
      const compared = left.publicEntryId.localeCompare(right.publicEntryId, "en");
      if (compared !== 0) return compared;
    }
  }
  return 0;
}

/**
 * Produces the official deterministic ordering. `rank` includes only visible inputs supplied by
 * the caller; `prizeRank` always excludes non-real and disqualified entries.
 */
export function rankCompetitionEntries(
  inputs: readonly CompetitionRankInput[],
  rule: CompetitionRankingRule,
  options: Readonly<{ final: boolean; includeNonReal: boolean }>,
): readonly CompetitionRankedEntry[] {
  const candidates = inputs.filter(
    (input) => options.includeNonReal || input.participantType === "REAL",
  );
  const scored = candidates.map((input) => ({
    input,
    values: scoreFor(input, rule, options.final),
  }));
  scored.sort((left, right) => {
    const primary = right.values.score.cmp(left.values.score);
    return primary === 0 ? tieCompare(left.input, right.input, rule.tieBreakers) : primary;
  });
  let prizeRank = 0;
  return Object.freeze(
    scored.map(({ input, values }, index) => {
      const eligible =
        input.participantType === "REAL" &&
        input.status !== "DISQUALIFIED" &&
        input.status !== "WITHDRAWN";
      if (eligible) prizeRank += 1;
      return Object.freeze({
        entryId: input.entryId,
        score: normalized(values.score),
        netPnl: normalized(values.netPnl),
        profitPercent: normalized(values.profitPercent),
        rank: index + 1,
        prizeRank: eligible ? prizeRank : null,
        prizeEligible: eligible,
      });
    }),
  );
}

export function evaluateCompetitionRisk(input: CompetitionRiskInput): CompetitionRiskDecision {
  const starting = exact(input.startingBalance, "startingBalance");
  const dayStart = exact(input.brokerDayStartBalance, "brokerDayStartBalance");
  const equity = exact(input.equity, "equity");
  if (starting.lte(0) || dayStart.lte(0)) {
    throw new CompetitionDomainError(
      "INVALID_RISK_INPUT",
      "Risk reference balances must be positive",
    );
  }
  const dailyLossPercent = Decimal.max(0, dayStart.minus(equity).div(dayStart).mul(100));
  const maximumDrawdownPercent = Decimal.max(0, starting.minus(equity).div(starting).mul(100));
  const dailyThreshold =
    input.rule.maxDailyLossPercent === null
      ? null
      : exact(input.rule.maxDailyLossPercent, "maxDailyLossPercent");
  const maximumThreshold =
    input.rule.maxDrawdownPercent === null
      ? null
      : exact(input.rule.maxDrawdownPercent, "maxDrawdownPercent");
  // The percentages above are reported figures only; the breach decision is exact.
  const breachCode =
    dailyThreshold !== null && lossReachesThreshold(dayStart, equity, dailyThreshold)
      ? "DAILY_LOSS"
      : maximumThreshold !== null && lossReachesThreshold(starting, equity, maximumThreshold)
        ? "MAXIMUM_DRAWDOWN"
        : null;
  return Object.freeze({
    breached: breachCode !== null,
    breachCode,
    dailyLossPercent: normalized(dailyLossPercent),
    maximumDrawdownPercent: normalized(maximumDrawdownPercent),
  });
}

export function isRealPrizeEligible(
  input: Readonly<{
    competitionStatus: CompetitionStatus;
    participantType: CompetitionParticipantType;
    entryStatus: CompetitionEntryStatus;
    finalRankValidated: boolean;
    kycStatus: string | null;
    rewardType: CompetitionRewardType;
  }>,
): boolean {
  if (
    input.competitionStatus !== "COMPLETED" ||
    !input.finalRankValidated ||
    input.participantType !== "REAL" ||
    input.entryStatus === "DISQUALIFIED" ||
    input.entryStatus === "WITHDRAWN"
  ) {
    return false;
  }
  return input.rewardType !== "CASH" || input.kycStatus === "APPROVED";
}
