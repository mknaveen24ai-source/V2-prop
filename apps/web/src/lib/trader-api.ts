import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";

export interface TraderProfile {
  readonly firstName: string;
  readonly lastName: string | null;
  readonly countryCode: string | null;
}

export interface TraderAccountSummary {
  readonly tradingAccounts: number;
  readonly activeChallenges: number;
  readonly fundedAccounts: number;
  readonly openSupportTickets: number;
}

export interface CurrentTrader {
  readonly displayNumber: string;
  readonly email: string;
  readonly status: string;
  readonly profile: TraderProfile | null;
  readonly accountSummary: TraderAccountSummary;
}

export type ChallengeModel = "ONE_STEP" | "TWO_STEP" | "THREE_STEP";

export interface TraderChallengeSummary {
  readonly id: string;
  readonly model: ChallengeModel;
  readonly accountSize: string;
  readonly productVersion: number;
  readonly status: string;
  readonly currentPhase: number;
  readonly displayId: string | null;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly failedAt: string | null;
}

export interface ChallengeAttempt {
  readonly id: string;
  readonly attempt: number;
  readonly displayId: string;
  readonly status: string;
  readonly startedAt: string | null;
  readonly deadlineAt: string | null;
  readonly completedAt: string | null;
  readonly failedAt: string | null;
  readonly failureReason: string | null;
}

export interface ChallengePhase {
  readonly id: string;
  readonly challengeId: string;
  readonly phase: number;
  readonly status: string;
  readonly profitTargetPercent: string;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly currentAttempt: ChallengeAttempt | null;
}

export interface ChallengeProgress {
  readonly phaseId: string;
  readonly attemptId: string;
  readonly displayId: string;
  readonly status: string;
  readonly startedAt: string | null;
  readonly deadlineAt: string | null;
  readonly evaluationDurationUnlimited?: boolean;
  readonly target: Readonly<{
    requiredPercent: string;
    requiredNetProfit: string;
    currentNetProfit: string;
    currentEquity: string;
    targetEquity: string;
    reached: boolean;
  }>;
  readonly consistency: Readonly<{
    currentPercent: string | null;
    requiredMaximumPercent: string | null;
    compliant: boolean | null;
  }>;
  readonly qualification: Readonly<{
    tradingDays: number;
    minimumTradingDays: number;
    profitableDays: number;
    requiredProfitableDays: number;
    greenDays: number;
    requiredGreenDays: number;
    profitableWeeks: number;
    requiredProfitableWeeks: number;
    journeyTradingDays: number;
    journeyMinimumTradingDays: number;
    specialRuleType: string;
    precisionScore: number | null;
  }> | null;
  readonly scalping: Readonly<{
    currentPercent: string | null;
    requiredMaximumPercent: string;
    completionHold: boolean;
  }>;
  readonly dailyLoss: Readonly<{
    reference: string;
    floor: string;
    equity: string;
    remainingBuffer: string;
    brokerDay: string | null;
    source: string | null;
  }> | null;
  readonly maximumDrawdown: Readonly<{
    type: string | null;
    reference: string;
    floor: string;
    equity: string;
    remainingBuffer: string;
  }> | null;
  readonly warnings: number;
  readonly completion: Readonly<{
    targetReached: boolean;
    eligibleForAdminReview: boolean;
    holdReasons: readonly string[];
  }>;
}

export interface TraderChallengeDetail extends TraderChallengeSummary {
  readonly phases: readonly ChallengePhase[];
  readonly progressSummary: ChallengeProgress | null;
  readonly reviewStatus: Readonly<{
    status: string;
    requestedAt: string | null;
    decision: string | null;
    reviewedAt: string | null;
  }>;
  readonly resetAvailability: Readonly<{
    available: boolean;
    activeOrderStatus: string | null;
  }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned an invalid response.",
    validation: undefined,
  });
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalidResponse();
  return value;
}

function recordField(value: Record<string, unknown>, key: string): Record<string, unknown> {
  return record(value[key]);
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) throw invalidResponse();
  return field;
}

function nullableStringField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "string" || field.length === 0) throw invalidResponse();
  return field;
}

function numberField(value: Record<string, unknown>, key: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isFinite(field)) throw invalidResponse();
  return field;
}

function booleanField(value: Record<string, unknown>, key: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") throw invalidResponse();
  return field;
}

function nullableBooleanField(value: Record<string, unknown>, key: string): boolean | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "boolean") throw invalidResponse();
  return field;
}

function envelopeData(value: unknown): unknown {
  return record(value)["data"];
}

function challengeModel(value: Record<string, unknown>): ChallengeModel {
  const model = stringField(value, "model");
  if (model !== "ONE_STEP" && model !== "TWO_STEP" && model !== "THREE_STEP") {
    throw invalidResponse();
  }
  return model;
}

function parseChallengeSummary(value: unknown): TraderChallengeSummary {
  const item = record(value);
  return Object.freeze({
    id: stringField(item, "id"),
    model: challengeModel(item),
    accountSize: stringField(item, "accountSize"),
    productVersion: numberField(item, "productVersion"),
    status: stringField(item, "status"),
    currentPhase: numberField(item, "currentPhase"),
    displayId: nullableStringField(item, "displayId"),
    createdAt: stringField(item, "createdAt"),
    completedAt: nullableStringField(item, "completedAt"),
    failedAt: nullableStringField(item, "failedAt"),
  });
}

function parseAttempt(value: unknown): ChallengeAttempt {
  const attempt = record(value);
  return Object.freeze({
    id: stringField(attempt, "id"),
    attempt: numberField(attempt, "attempt"),
    displayId: stringField(attempt, "displayId"),
    status: stringField(attempt, "status"),
    startedAt: nullableStringField(attempt, "startedAt"),
    deadlineAt: nullableStringField(attempt, "deadlineAt"),
    completedAt: nullableStringField(attempt, "completedAt"),
    failedAt: nullableStringField(attempt, "failedAt"),
    failureReason: nullableStringField(attempt, "failureReason"),
  });
}

function parsePhase(value: unknown): ChallengePhase {
  const phase = record(value);
  const currentAttempt = phase["currentAttempt"];
  return Object.freeze({
    id: stringField(phase, "id"),
    challengeId: stringField(phase, "challengeId"),
    phase: numberField(phase, "phase"),
    status: stringField(phase, "status"),
    profitTargetPercent: stringField(phase, "profitTargetPercent"),
    createdAt: stringField(phase, "createdAt"),
    completedAt: nullableStringField(phase, "completedAt"),
    currentAttempt: currentAttempt === null ? null : parseAttempt(currentAttempt),
  });
}

function parseDailyLoss(value: unknown): ChallengeProgress["dailyLoss"] {
  if (value === null) return null;
  const item = record(value);
  return Object.freeze({
    reference: stringField(item, "reference"),
    floor: stringField(item, "floor"),
    equity: stringField(item, "equity"),
    remainingBuffer: stringField(item, "remainingBuffer"),
    brokerDay: nullableStringField(item, "brokerDay"),
    source: nullableStringField(item, "source"),
  });
}

function parseMaximumDrawdown(value: unknown): ChallengeProgress["maximumDrawdown"] {
  if (value === null) return null;
  const item = record(value);
  return Object.freeze({
    type: nullableStringField(item, "type"),
    reference: stringField(item, "reference"),
    floor: stringField(item, "floor"),
    equity: stringField(item, "equity"),
    remainingBuffer: stringField(item, "remainingBuffer"),
  });
}

function parseProgress(value: unknown): ChallengeProgress {
  const progress = record(value);
  const target = recordField(progress, "target");
  const consistency = recordField(progress, "consistency");
  const qualification =
    progress["qualification"] === null || progress["qualification"] === undefined
      ? null
      : record(progress["qualification"]);
  const scalping = recordField(progress, "scalping");
  const completion = recordField(progress, "completion");
  const holdReasons = completion["holdReasons"];
  if (!Array.isArray(holdReasons)) throw invalidResponse();

  return Object.freeze({
    phaseId: stringField(progress, "phaseId"),
    attemptId: stringField(progress, "attemptId"),
    displayId: stringField(progress, "displayId"),
    status: stringField(progress, "status"),
    startedAt: nullableStringField(progress, "startedAt"),
    deadlineAt: nullableStringField(progress, "deadlineAt"),
    ...("evaluationDurationUnlimited" in progress
      ? {
          evaluationDurationUnlimited: booleanField(progress, "evaluationDurationUnlimited"),
        }
      : {}),
    target: Object.freeze({
      requiredPercent: stringField(target, "requiredPercent"),
      requiredNetProfit: stringField(target, "requiredNetProfit"),
      currentNetProfit: stringField(target, "currentNetProfit"),
      currentEquity: stringField(target, "currentEquity"),
      targetEquity: stringField(target, "targetEquity"),
      reached: booleanField(target, "reached"),
    }),
    consistency: Object.freeze({
      currentPercent: nullableStringField(consistency, "currentPercent"),
      requiredMaximumPercent: nullableStringField(consistency, "requiredMaximumPercent"),
      compliant: nullableBooleanField(consistency, "compliant"),
    }),
    qualification:
      qualification === null
        ? null
        : Object.freeze({
            tradingDays: numberField(qualification, "tradingDays"),
            minimumTradingDays: numberField(qualification, "minimumTradingDays"),
            profitableDays: numberField(qualification, "profitableDays"),
            requiredProfitableDays: numberField(qualification, "requiredProfitableDays"),
            greenDays: numberField(qualification, "greenDays"),
            requiredGreenDays: numberField(qualification, "requiredGreenDays"),
            profitableWeeks: numberField(qualification, "profitableWeeks"),
            requiredProfitableWeeks: numberField(qualification, "requiredProfitableWeeks"),
            journeyTradingDays: numberField(qualification, "journeyTradingDays"),
            journeyMinimumTradingDays: numberField(qualification, "journeyMinimumTradingDays"),
            specialRuleType: stringField(qualification, "specialRuleType"),
            precisionScore:
              qualification["precisionScore"] === null
                ? null
                : numberField(recordField(qualification, "precisionScore"), "total"),
          }),
    scalping: Object.freeze({
      currentPercent: nullableStringField(scalping, "currentPercent"),
      requiredMaximumPercent: stringField(scalping, "requiredMaximumPercent"),
      completionHold: booleanField(scalping, "completionHold"),
    }),
    dailyLoss: parseDailyLoss(progress["dailyLoss"]),
    maximumDrawdown: parseMaximumDrawdown(progress["maximumDrawdown"]),
    warnings: numberField(progress, "warnings"),
    completion: Object.freeze({
      targetReached: booleanField(completion, "targetReached"),
      eligibleForAdminReview: booleanField(completion, "eligibleForAdminReview"),
      holdReasons: Object.freeze(
        holdReasons.map((reason) => {
          if (typeof reason !== "string" || reason.length === 0) throw invalidResponse();
          return reason;
        }),
      ),
    }),
  });
}

function parseCurrentTrader(value: unknown): CurrentTrader {
  const trader = record(value);
  const summary = recordField(trader, "accountSummary");
  const rawProfile = trader["profile"];
  const profile =
    rawProfile === null
      ? null
      : (() => {
          const item = record(rawProfile);
          return Object.freeze({
            firstName: stringField(item, "firstName"),
            lastName: nullableStringField(item, "lastName"),
            countryCode: nullableStringField(item, "countryCode"),
          });
        })();

  return Object.freeze({
    displayNumber: stringField(trader, "displayNumber"),
    email: stringField(trader, "email"),
    status: stringField(trader, "status"),
    profile,
    accountSummary: Object.freeze({
      tradingAccounts: numberField(summary, "tradingAccounts"),
      activeChallenges: numberField(summary, "activeChallenges"),
      fundedAccounts: numberField(summary, "fundedAccounts"),
      openSupportTickets: numberField(summary, "openSupportTickets"),
    }),
  });
}

function parseChallengeDetail(value: unknown): TraderChallengeDetail {
  const detail = record(value);
  const base = parseChallengeSummary(detail);
  const phases = detail["phases"];
  const rawProgress = detail["progressSummary"];
  const reviewStatus = recordField(detail, "reviewStatus");
  const resetAvailability = recordField(detail, "resetAvailability");
  if (!Array.isArray(phases)) throw invalidResponse();

  return Object.freeze({
    ...base,
    phases: Object.freeze(phases.map(parsePhase)),
    progressSummary: rawProgress === null ? null : parseProgress(rawProgress),
    reviewStatus: Object.freeze({
      status: stringField(reviewStatus, "status"),
      requestedAt: nullableStringField(reviewStatus, "requestedAt"),
      decision: nullableStringField(reviewStatus, "decision"),
      reviewedAt: nullableStringField(reviewStatus, "reviewedAt"),
    }),
    resetAvailability: Object.freeze({
      available: booleanField(resetAvailability, "available"),
      activeOrderStatus: nullableStringField(resetAvailability, "activeOrderStatus"),
    }),
  });
}

export async function getCurrentTrader(
  client: ApiClient = createPublicApiClient(),
): Promise<CurrentTrader> {
  return parseCurrentTrader(envelopeData(await client.request<unknown>("/api/v1/me")));
}

export async function listTraderChallenges(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly TraderChallengeSummary[]> {
  const data = envelopeData(await client.request<unknown>("/api/v1/challenges"));
  if (!Array.isArray(data)) throw invalidResponse();
  return Object.freeze(data.map(parseChallengeSummary));
}

export async function getTraderChallenge(
  challengeId: string,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderChallengeDetail> {
  const response = await client.request<unknown>(
    `/api/v1/challenges/${encodeURIComponent(challengeId)}`,
  );
  return parseChallengeDetail(envelopeData(response));
}
