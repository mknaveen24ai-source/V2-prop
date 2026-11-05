import type { JsonObject } from "@propfirm/contracts/api";
import { decimalFromString } from "@propfirm/shared/decimal";
import { CHALLENGE_TYPES, challengeError, type ChallengeType } from "./challenge-domain.js";

export interface ChallengeEligibilitySourceVersions extends JsonObject {
  readonly challenge: string;
  readonly attempt: string;
  readonly account: string;
  readonly profitAggregate: string;
  readonly scalpingAggregate: string;
  readonly drawdown: string;
}

export interface ChallengeEligibilitySnapshot extends JsonObject {
  readonly challengeId: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
  readonly publicAccountId: string;
  readonly challengeType: ChallengeType;
  readonly phaseNumber: number;
  readonly attemptNumber: number;
  readonly ruleSnapshotVersion: number;
  readonly purchasedRule: JsonObject | null;
  readonly startingBalance: string;
  readonly settledBalance: string;
  readonly equity: string;
  readonly totalNetProfit: string;
  readonly profitTargetPct: string;
  readonly requiredProfit: string;
  readonly brokerTradingDay: string;
  readonly highestProfitableDay: string;
  readonly consistencyPct: string;
  readonly scalpingRealizedNetProfit: string;
  readonly scalpingPct: string;
  readonly scalpingCompletionHold: boolean;
  readonly dailyReference: string;
  readonly dailyFloor: string;
  readonly highestBalance: string;
  readonly trailingFloor: string;
  readonly newsWarningCount: string;
  readonly newsViolationCount: string;
  readonly terminalBreachExists: boolean;
  readonly openPositionCount: string;
  readonly pendingOrderCount: string;
  readonly startedAt: string;
  readonly deadlineAt: string | null;
  readonly qualifyingExecutionAt: string;
  readonly evaluatedAt: string;
  readonly sourceVersions: ChallengeEligibilitySourceVersions;
  /** Phase 6 (T09): present only for a lifecycle-mapped, qualified attempt. */
  readonly qualification?: ChallengeEligibilityQualification;
}

export interface ChallengeEligibilityQualification extends JsonObject {
  readonly id: string;
  readonly status: string;
  readonly snapshotSha256: string;
}

export interface ChallengeEligibilitySnapshotInput {
  readonly qualification?: Readonly<{ id: string; status: string; snapshotSha256: string }>;
  readonly purchasedRule?: Readonly<{
    ruleVersionId: string;
    ruleVersion: number;
    durationDays: number | null;
  }>;
  readonly challengeId: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
  readonly publicAccountId: string;
  readonly challengeType: string;
  readonly phaseNumber: number;
  readonly attemptNumber: number;
  readonly ruleSnapshotVersion: number;
  readonly startingBalance: string;
  readonly settledBalance: string;
  readonly equity: string;
  readonly totalNetProfit: string;
  readonly profitTargetPct: string;
  readonly requiredProfit: string;
  readonly brokerTradingDay: string | null;
  readonly highestProfitableDay: string;
  readonly consistencyPct: string | null;
  readonly scalpingRealizedNetProfit: string;
  readonly scalpingPct: string | null;
  readonly scalpingCompletionHold: boolean;
  readonly dailyReference: string | null;
  readonly dailyFloor: string | null;
  readonly highestBalance: string | null;
  readonly trailingFloor: string | null;
  readonly newsWarningCount: string;
  readonly newsViolationCount: string;
  readonly terminalBreachExists: boolean;
  readonly openPositionCount: string;
  readonly pendingOrderCount: string;
  readonly startedAt: Date;
  readonly deadlineAt: Date | null;
  readonly qualifyingExecutionAt: Date | null;
  readonly evaluatedAt: Date;
  readonly sourceVersions: {
    readonly challenge: bigint;
    readonly attempt: bigint;
    readonly account: bigint;
    readonly profitAggregate: bigint;
    readonly scalpingAggregate: bigint;
    readonly drawdown: bigint | null;
  };
}

function incomplete(message: string): never {
  throw challengeError("CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE", message);
}

function requiredText(value: string | null, field: string): string {
  if (value === null || value.trim().length === 0) incomplete(`${field} is required`);
  return value;
}

function money(value: string | null, field: string): string {
  const required = requiredText(value, field);
  try {
    decimalFromString(required);
  } catch {
    incomplete(`${field} must be a canonical decimal`);
  }
  return required;
}

function count(value: string, field: string): string {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) incomplete(`${field} must be a non-negative integer`);
  return value;
}

function positiveInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 1) incomplete(`${field} must be a positive integer`);
  return value;
}

function isoTimestamp(value: Date | null, field: string): string {
  if (value === null || !Number.isFinite(value.getTime())) incomplete(`${field} is required`);
  return value.toISOString();
}

function sourceVersion(value: bigint | null, field: string): string {
  if (value === null || value < 0n) incomplete(`${field} source version is required`);
  return value.toString();
}

export function buildChallengeEligibilitySnapshot(
  input: ChallengeEligibilitySnapshotInput,
): ChallengeEligibilitySnapshot {
  if (!CHALLENGE_TYPES.includes(input.challengeType as ChallengeType)) {
    incomplete("challengeType is invalid");
  }
  const brokerTradingDay = requiredText(input.brokerTradingDay, "brokerTradingDay");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(brokerTradingDay)) {
    incomplete("brokerTradingDay must be a canonical date");
  }
  const sourceVersions: ChallengeEligibilitySourceVersions = Object.freeze({
    challenge: sourceVersion(input.sourceVersions.challenge, "challenge"),
    attempt: sourceVersion(input.sourceVersions.attempt, "attempt"),
    account: sourceVersion(input.sourceVersions.account, "account"),
    profitAggregate: sourceVersion(input.sourceVersions.profitAggregate, "profitAggregate"),
    scalpingAggregate: sourceVersion(input.sourceVersions.scalpingAggregate, "scalpingAggregate"),
    drawdown: sourceVersion(input.sourceVersions.drawdown, "drawdown"),
  });
  const purchased = input.purchasedRule;
  if (
    purchased !== undefined &&
    purchased.durationDays !== null &&
    (!Number.isSafeInteger(purchased.durationDays) || purchased.durationDays <= 0)
  ) {
    incomplete("purchased duration must be null or a positive integer");
  }

  return Object.freeze({
    challengeId: requiredText(input.challengeId, "challengeId"),
    phaseId: requiredText(input.phaseId, "phaseId"),
    attemptId: requiredText(input.attemptId, "attemptId"),
    tradingAccountId: requiredText(input.tradingAccountId, "tradingAccountId"),
    publicAccountId: requiredText(input.publicAccountId, "publicAccountId"),
    challengeType: input.challengeType as ChallengeType,
    phaseNumber: positiveInteger(input.phaseNumber, "phaseNumber"),
    attemptNumber: positiveInteger(input.attemptNumber, "attemptNumber"),
    ruleSnapshotVersion: positiveInteger(input.ruleSnapshotVersion, "ruleSnapshotVersion"),
    purchasedRule:
      purchased === undefined
        ? null
        : Object.freeze({
            ruleVersionId: requiredText(purchased.ruleVersionId, "purchasedRule.ruleVersionId"),
            ruleVersion: positiveInteger(purchased.ruleVersion, "purchasedRule.ruleVersion"),
            durationDays: purchased.durationDays,
          }),
    startingBalance: money(input.startingBalance, "startingBalance"),
    settledBalance: money(input.settledBalance, "settledBalance"),
    equity: money(input.equity, "equity"),
    totalNetProfit: money(input.totalNetProfit, "totalNetProfit"),
    profitTargetPct: money(input.profitTargetPct, "profitTargetPct"),
    requiredProfit: money(input.requiredProfit, "requiredProfit"),
    brokerTradingDay,
    highestProfitableDay: money(input.highestProfitableDay, "highestProfitableDay"),
    consistencyPct: money(input.consistencyPct, "consistencyPct"),
    scalpingRealizedNetProfit: money(input.scalpingRealizedNetProfit, "scalpingRealizedNetProfit"),
    scalpingPct: money(input.scalpingPct, "scalpingPct"),
    scalpingCompletionHold: input.scalpingCompletionHold,
    dailyReference: money(input.dailyReference, "dailyReference"),
    dailyFloor: money(input.dailyFloor, "dailyFloor"),
    highestBalance: money(input.highestBalance, "highestBalance"),
    trailingFloor: money(input.trailingFloor, "trailingFloor"),
    newsWarningCount: count(input.newsWarningCount, "newsWarningCount"),
    newsViolationCount: count(input.newsViolationCount, "newsViolationCount"),
    terminalBreachExists: input.terminalBreachExists,
    openPositionCount: count(input.openPositionCount, "openPositionCount"),
    pendingOrderCount: count(input.pendingOrderCount, "pendingOrderCount"),
    startedAt: isoTimestamp(input.startedAt, "startedAt"),
    deadlineAt: input.deadlineAt === null ? null : isoTimestamp(input.deadlineAt, "deadlineAt"),
    qualifyingExecutionAt: isoTimestamp(input.qualifyingExecutionAt, "qualifyingExecutionAt"),
    evaluatedAt: isoTimestamp(input.evaluatedAt, "evaluatedAt"),
    sourceVersions,
    ...(input.qualification === undefined
      ? {}
      : {
          qualification: Object.freeze({
            id: requiredText(input.qualification.id, "qualification.id"),
            status: requiredText(input.qualification.status, "qualification.status"),
            snapshotSha256: requiredText(
              input.qualification.snapshotSha256,
              "qualification.snapshotSha256",
            ),
          }),
        }),
  });
}
