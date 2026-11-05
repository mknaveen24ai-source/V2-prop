import { decimalFromString } from "../decimal/index.js";

export * from "./rolling-prices.js";

export const PROP_VENTURAS_ACCOUNT_SIZES = [
  "10000.00000000",
  "25000.00000000",
  "50000.00000000",
  "100000.00000000",
  "200000.00000000",
] as const;
export const PROP_VENTURAS_PRICES = {
  "10000.00000000": "9.00000000",
  "25000.00000000": "19.00000000",
  "50000.00000000": "29.00000000",
  "100000.00000000": "49.00000000",
  "200000.00000000": "99.00000000",
} as const;
export function weeklyProduct(accountSize: string, modelId = "PROP_VENTURAS_ONE_STEP") {
  const parsed = decimalFromString(accountSize);
  const size = parsed.toFixed(8);
  if (!parsed.equals(size)) throw new Error("WEEKLY_PRODUCT_NOT_SALEABLE");
  if (
    modelId !== "PROP_VENTURAS_ONE_STEP" ||
    !PROP_VENTURAS_ACCOUNT_SIZES.includes(size as PropVenturasAccountSize)
  ) {
    throw new Error("WEEKLY_PRODUCT_NOT_SALEABLE");
  }
  const weeklyFee = PROP_VENTURAS_PRICES[size as PropVenturasAccountSize];
  return Object.freeze({
    accountSize: size,
    weeklyFee,
    unlockFee: decimalFromString(weeklyFee).times(3).toFixed(8),
  });
}
/**
 * How an evaluation account's daily reference is captured at 00:00 UTC. The mode is stored in the
 * account's rule snapshot (`dailyReferenceMode`) and read by the Engine boundary and the database
 * evidence trigger. Both modes are end-of-day captures; any other value is the legacy intraday ratchet.
 *
 * - `EOD_CLOSED_BALANCE`: reference = closed balance (rule versions 1-3, history keeps this basis).
 * - `EOD_EQUITY`: reference = round-half-up-8dp(verified equity at 00:00 UTC) (spec D1 to D3,
 *   rule version 4 and later; existing accounts keep their snapshot until adoption, D16).
 */
export const DAILY_REFERENCE_MODES = Object.freeze({
  CLOSED_BALANCE: "EOD_CLOSED_BALANCE",
  EQUITY: "EOD_EQUITY",
} as const);
export type DailyReferenceMode = (typeof DAILY_REFERENCE_MODES)[keyof typeof DAILY_REFERENCE_MODES];
/** First published rule version whose sales use the verified end-of-day equity reference. */
export const EQUITY_REFERENCE_FIRST_RULE_VERSION = 4;
export function isEndOfDayDailyReferenceMode(
  mode: string | null | undefined,
): mode is DailyReferenceMode {
  return mode === DAILY_REFERENCE_MODES.CLOSED_BALANCE || mode === DAILY_REFERENCE_MODES.EQUITY;
}
export function dailyReferenceModeForRuleVersion(ruleVersion: number): DailyReferenceMode {
  if (!Number.isSafeInteger(ruleVersion) || ruleVersion < 1) {
    throw new RangeError("Rule version must be a positive integer");
  }
  return ruleVersion >= EQUITY_REFERENCE_FIRST_RULE_VERSION
    ? DAILY_REFERENCE_MODES.EQUITY
    : DAILY_REFERENCE_MODES.CLOSED_BALANCE;
}

export const PROP_VENTURAS_MODEL_IDS = [
  "PROP_VENTURAS_ONE_STEP",
  "PROP_VENTURAS_TWO_STEP",
] as const;
export type PropVenturasModelId = (typeof PROP_VENTURAS_MODEL_IDS)[number];
export type PropVenturasAccountSize = (typeof PROP_VENTURAS_ACCOUNT_SIZES)[number];

export type PropVenturasChallengeType = "ONE_STEP" | "TWO_STEP";
export type PropVenturasSpecialRule = "NONE";

export interface PropVenturasPhaseRule {
  readonly phaseNumber: number;
  readonly profitTargetPercent: string;
  readonly minimumTradingDays: number;
  readonly requiredProfitableDays: number;
  readonly requiredGreenDays: number;
  readonly qualifyingDayPercent: string | null;
  readonly requiredProfitableWeeks: number;
  readonly qualifyingWeekPercent: string | null;
}

export interface PropVenturasEvaluationPermissions {
  readonly eaBotsAllowed: true;
  readonly scalpingAllowed: true;
  readonly swingAllowed: true;
  readonly overnightAllowed: true;
  readonly weekendAllowed: true;
  readonly copyTradingAllowed: true;
  readonly maximumOpenPositions: null;
}

export interface PropVenturasModelRule {
  readonly modelId: PropVenturasModelId;
  readonly modelNumber: number;
  readonly modelName: string;
  readonly challengeType: PropVenturasChallengeType;
  readonly ruleVersion: 4;
  readonly dailyReferenceMode: typeof DAILY_REFERENCE_MODES.EQUITY;
  readonly dailyLossPercent: string;
  readonly overallLossPercent: string;
  readonly consistencyPercent: string | null;
  readonly durationDays: number | null;
  readonly journeyMinimumTradingDays: number;
  readonly specialRule: PropVenturasSpecialRule;
  readonly permissions: PropVenturasEvaluationPermissions;
  readonly news: {
    readonly enabled: false;
    readonly provider: "FOREX_FACTORY";
    readonly impact: "HIGH";
    readonly windowMinutes: 3;
    readonly strikeLimit: 2;
  };
  readonly phases: readonly PropVenturasPhaseRule[];
}

const PERMISSIONS: PropVenturasEvaluationPermissions = Object.freeze({
  eaBotsAllowed: true,
  scalpingAllowed: true,
  swingAllowed: true,
  overnightAllowed: true,
  weekendAllowed: true,
  copyTradingAllowed: true,
  maximumOpenPositions: null,
});

const NEWS = Object.freeze({
  enabled: false as const,
  provider: "FOREX_FACTORY" as const,
  impact: "HIGH" as const,
  windowMinutes: 3 as const,
  strikeLimit: 2 as const,
});

interface PhaseInput {
  readonly target: string;
  readonly minimumDays?: number;
  readonly profitableDays?: number;
  readonly greenDays?: number;
  readonly qualifyingDayPercent?: string;
  readonly profitableWeeks?: number;
  readonly qualifyingWeekPercent?: string;
}

function phase(phaseNumber: number, input: PhaseInput): PropVenturasPhaseRule {
  return Object.freeze({
    phaseNumber,
    profitTargetPercent: input.target,
    minimumTradingDays: input.minimumDays ?? 0,
    requiredProfitableDays: input.profitableDays ?? 0,
    requiredGreenDays: input.greenDays ?? 0,
    qualifyingDayPercent: input.qualifyingDayPercent ?? null,
    requiredProfitableWeeks: input.profitableWeeks ?? 0,
    qualifyingWeekPercent: input.qualifyingWeekPercent ?? null,
  });
}

interface ModelInput {
  readonly id: PropVenturasModelId;
  readonly number: number;
  readonly name: string;
  readonly type: PropVenturasChallengeType;
  readonly daily: string;
  readonly overall: string;
  readonly consistency: string | null;
  readonly duration: number | null;
  readonly phases: readonly PhaseInput[];
  readonly journeyDays?: number;
  readonly special?: PropVenturasSpecialRule;
}

function model(input: ModelInput): PropVenturasModelRule {
  return Object.freeze({
    modelId: input.id,
    modelNumber: input.number,
    modelName: input.name,
    challengeType: input.type,
    ruleVersion: 4 as const,
    dailyReferenceMode: DAILY_REFERENCE_MODES.EQUITY,
    dailyLossPercent: input.daily,
    overallLossPercent: input.overall,
    consistencyPercent: input.consistency,
    durationDays: input.duration,
    journeyMinimumTradingDays: input.journeyDays ?? 0,
    specialRule: input.special ?? "NONE",
    permissions: PERMISSIONS,
    news: NEWS,
    phases: Object.freeze(input.phases.map((value, index) => phase(index + 1, value))),
  });
}

/** Current policy (spec 4.4): One-Step 12%; Two-Step 6% then 6%; all with 35% consistency, 2%/4% limits. */
export const PROP_VENTURAS_MODELS: readonly PropVenturasModelRule[] = Object.freeze([
  model({
    id: "PROP_VENTURAS_ONE_STEP",
    number: 25,
    name: "Prop Venturas One-Step",
    type: "ONE_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "35.00000000",
    duration: null,
    phases: [{ target: "12.00000000" }],
  }),
  model({
    id: "PROP_VENTURAS_TWO_STEP",
    number: 26,
    name: "Prop Venturas Two-Step",
    type: "TWO_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "35.00000000",
    duration: null,
    phases: [{ target: "6.00000000" }, { target: "6.00000000" }],
  }),
]);

export const PROP_VENTURAS_MODEL_BY_ID: ReadonlyMap<PropVenturasModelId, PropVenturasModelRule> =
  new Map(PROP_VENTURAS_MODELS.map((value) => [value.modelId, value]));

function positivePercent(value: string, field: string): void {
  const decimal = decimalFromString(value);
  if (!decimal.isPositive() || decimal.greaterThan(100)) {
    throw new RangeError(`${field} must be greater than zero and at most 100`);
  }
}

export function validatePropVenturasCatalogue(
  models: readonly PropVenturasModelRule[] = PROP_VENTURAS_MODELS,
): void {
  if (models.length !== 2) throw new RangeError("Prop Venturas offers two challenge models");
  const expected = [
    { id: "PROP_VENTURAS_ONE_STEP", type: "ONE_STEP", targets: ["12.00000000"] },
    { id: "PROP_VENTURAS_TWO_STEP", type: "TWO_STEP", targets: ["6.00000000", "6.00000000"] },
  ] as const;
  expected.forEach((rule, index) => {
    const value = models[index];
    if (
      value === undefined ||
      value.modelId !== rule.id ||
      value.challengeType !== rule.type ||
      value.ruleVersion !== 4 ||
      value.dailyReferenceMode !== DAILY_REFERENCE_MODES.EQUITY ||
      value.phases.length !== rule.targets.length ||
      value.phases.some(
        (item, phaseIndex) =>
          item.phaseNumber !== phaseIndex + 1 ||
          item.profitTargetPercent !== rule.targets[phaseIndex],
      ) ||
      value.dailyLossPercent !== "2.00000000" ||
      value.overallLossPercent !== "4.00000000" ||
      value.consistencyPercent !== "35.00000000" ||
      value.durationDays !== null
    ) {
      throw new RangeError(`${rule.type} business rules are invalid`);
    }
    positivePercent(value.dailyLossPercent, "dailyLossPercent");
  });
}

export function propVenturasPrice(accountSize: PropVenturasAccountSize): string {
  return PROP_VENTURAS_PRICES[accountSize];
}

validatePropVenturasCatalogue();
